import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  DEFAULT_CONTROL_INPUTS,
  copyTelemetryFrame,
  createEmptyForceBreakdown,
  createNeutralTelemetryFrame,
  type ComparisonTrackConfig,
  type CurrentParams,
  type PlaybackState,
  type ReefLevel,
  type TelemetryDataset,
  type VesselProfile,
} from "@/contracts";
import {
  computeForceBreakdownInto,
  createWaveFieldSampler,
  getVesselProfile,
  trySampleDatasetAtTime,
} from "@/domain";
import { forceChannel, multiVesselChannel, telemetryChannel, useAppStore } from "@/store";
import { resolveEffectiveSeaState } from "../ocean/waveUniforms";
import {
  clearMultiVesselStepper,
  createMultiVesselStepperState,
  stepMultiVesselTracks,
} from "./multiVesselStepper";

/** Ahead of OrbitControls (-1) and every pose consumer (0). Negative keeps auto-rendering on. */
const DRIVER_PRIORITY = -2;
export const MAX_STEP_SEC = 0.1;
/** Forward seeks exceeding this gap reset the sailed trail to avoid straight chords across the sea. */
export const TRAIL_RESET_JUMP_SEC = 2;

export interface ReplayClockState {
  localTimeSec: number;
  lastStoreTimeSec: number;
  lastSeekGeneration: number;
  /** Null forces a resync with the store clock on the next step. */
  lastDataset: TelemetryDataset | null;
  /** Whether the last step produced a frame worth publishing. */
  shouldPublish: boolean;
  /** Whether the sailed trail should be cleared before publishing this frame. */
  shouldResetTrail: boolean;
  /** Tracks whether the end frame was already published while `loop === false`. */
  atNonLoopEnd: boolean;
}

export function createReplayClockState(): ReplayClockState {
  return {
    localTimeSec: 0,
    lastStoreTimeSec: 0,
    lastSeekGeneration: 0,
    lastDataset: null,
    shouldPublish: false,
    shouldResetTrail: false,
    atNonLoopEnd: false,
  };
}

/** Advances the replay clock in place, without allocating. */
export function stepReplayClock(
  clock: ReplayClockState,
  dataset: TelemetryDataset,
  playback: PlaybackState,
  deltaSec: number,
): void {
  const { timeSec, durationSec, isPlaying, speed, loop, seekGeneration } = playback;
  const datasetChanged = dataset !== clock.lastDataset;
  const seekRequested =
    seekGeneration !== clock.lastSeekGeneration || timeSec !== clock.lastStoreTimeSec;

  if (datasetChanged || seekRequested) {
    const clampedTarget = Math.max(0, Math.min(timeSec, durationSec));
    const jumpSec = clampedTarget - clock.localTimeSec;
    clock.shouldResetTrail = datasetChanged || jumpSec < 0 || jumpSec > TRAIL_RESET_JUMP_SEC;
    clock.lastDataset = dataset;
    clock.lastStoreTimeSec = timeSec;
    clock.lastSeekGeneration = seekGeneration;
    clock.localTimeSec = clampedTarget;
    clock.atNonLoopEnd = !loop && clampedTarget >= durationSec;
    clock.shouldPublish = true;
    return;
  }

  clock.shouldResetTrail = false;

  // Publishing an unchanged frame would flush the trail out of the history buffer.
  if (!isPlaying) {
    clock.shouldPublish = false;
    return;
  }

  if (!loop && clock.atNonLoopEnd) {
    clock.shouldPublish = false;
    return;
  }

  if (durationSec <= 0) {
    clock.localTimeSec = 0;
    clock.atNonLoopEnd = !loop;
    clock.shouldPublish = true;
    return;
  }

  const next = clock.localTimeSec + Math.min(Math.max(deltaSec, 0), MAX_STEP_SEC) * speed;
  if (next >= durationSec) {
    if (loop) {
      clock.localTimeSec = ((next % durationSec) + durationSec) % durationSec;
      clock.shouldResetTrail = true;
      clock.atNonLoopEnd = false;
      clock.shouldPublish = true;
    } else {
      clock.localTimeSec = durationSec;
      clock.atNonLoopEnd = true;
      clock.shouldPublish = true;
    }
    return;
  }

  clock.localTimeSec = next;
  clock.atNonLoopEnd = false;
  clock.shouldPublish = true;
}

/** Loops or plays the active dataset into the telemetry channel. The store is read, never written. */
export function ReplayDriver() {
  const scratchFrameRef = useRef(createNeutralTelemetryFrame());
  const clockRef = useRef(createReplayClockState());
  const fleetStepperRef = useRef(createMultiVesselStepperState());
  const forceScratchRef = useRef({
    waves: createWaveFieldSampler(),
    breakdown: createEmptyForceBreakdown(),
    hull: Object.assign(createNeutralTelemetryFrame(), {
      angularVelocityWorld: { x: 0, y: 0, z: 0 },
    }),
    wind: { trueWindSpeedMps: 0, trueWindDirRad: 0 },
    sheets: { ...DEFAULT_CONTROL_INPUTS, autoTrim: false },
    hydroOptions: {
      vessel: getVesselProfile("racer-11m") as VesselProfile,
      current: { speedMps: 0, setDirRad: 0 } as CurrentParams,
      reefLevel: 0 as ReefLevel,
    },
    wasEnabled: false,
  });
  const fleetCacheRef = useRef<{
    tracks: readonly ComparisonTrackConfig[] | null;
    ghostId: string | null;
    registry: readonly TelemetryDataset[] | null;
    timeSec: number;
  }>({
    tracks: null,
    ghostId: null,
    registry: null,
    timeSec: Number.NaN,
  });

  useFrame((_, delta) => {
    const clock = clockRef.current;
    const fleetStepper = fleetStepperRef.current;
    const fleetCache = fleetCacheRef.current;
    const forceScratch = forceScratchRef.current;
    const {
      mode,
      activeDataset,
      playback,
      datasetRegistry,
      comparisonTracks,
      ghostDatasetId,
      layers,
      seaState,
      vesselProfileId,
      current,
      reefLevel,
    } = useAppStore.getState();
    if (mode !== "replay" || activeDataset === null) {
      if (clock.lastDataset !== null) {
        clock.lastDataset = null;
        fleetCache.timeSec = Number.NaN;
        if (forceScratch.wasEnabled) {
          forceScratch.wasEnabled = false;
          forceChannel.clear();
        }
        if (mode !== "simulation" && mode !== "training") {
          clearMultiVesselStepper(fleetStepper, multiVesselChannel);
        }
      }
      return;
    }

    stepReplayClock(clock, activeDataset, playback, delta);
    if (clock.shouldResetTrail) telemetryChannel.reset();
    if (clock.shouldPublish) {
      if (trySampleDatasetAtTime(activeDataset, clock.localTimeSec, scratchFrameRef.current)) {
        telemetryChannel.publishFrame(scratchFrameRef.current);
      }
    }

    if (layers.forceVectors) {
      if (clock.shouldPublish || !forceScratch.wasEnabled) {
        const live = telemetryChannel.getLiveFrame();
        copyTelemetryFrame(forceScratch.hull, live);
        forceScratch.wind.trueWindSpeedMps = live.trueWindSpeedMps;
        forceScratch.wind.trueWindDirRad = live.trueWindDirRad;
        forceScratch.sheets.mainSailAngleRad = live.mainSailAngleRad;
        forceScratch.sheets.jibSailAngleRad = live.jibSailAngleRad;
        forceScratch.sheets.rudderAngleRad = live.rudderAngleRad;
        forceScratch.hydroOptions.vessel = getVesselProfile(vesselProfileId);
        forceScratch.hydroOptions.current = current;
        forceScratch.hydroOptions.reefLevel = reefLevel;
        const effectiveSeaState = resolveEffectiveSeaState(mode, seaState, activeDataset);
        computeForceBreakdownInto(
          forceScratch.breakdown,
          forceScratch.hull,
          forceScratch.wind,
          effectiveSeaState,
          forceScratch.sheets,
          forceScratch.waves,
          forceScratch.hydroOptions,
        );
        forceChannel.publishSnapshot(forceScratch.breakdown);
        forceScratch.wasEnabled = true;
      }
    } else if (forceScratch.wasEnabled) {
      forceScratch.wasEnabled = false;
      forceChannel.clear();
    }

    const fleetDirty =
      clock.shouldPublish ||
      fleetCache.tracks !== comparisonTracks ||
      fleetCache.ghostId !== ghostDatasetId ||
      fleetCache.registry !== datasetRegistry ||
      fleetCache.timeSec !== clock.localTimeSec;

    if (fleetDirty) {
      fleetCache.tracks = comparisonTracks;
      fleetCache.ghostId = ghostDatasetId;
      fleetCache.registry = datasetRegistry;
      fleetCache.timeSec = clock.localTimeSec;
      const primaryStartSec = activeDataset.frames[0]?.timestampSec ?? 0;
      stepMultiVesselTracks(
        fleetStepper,
        multiVesselChannel,
        datasetRegistry,
        comparisonTracks,
        ghostDatasetId,
        activeDataset.meta.id,
        clock.localTimeSec,
        primaryStartSec,
        "timestamp",
      );
    }
  }, DRIVER_PRIORITY);

  return null;
}
