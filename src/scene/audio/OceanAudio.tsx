import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type {
  AppMode,
  AudioStatus,
  PlaybackState,
  TelemetryDataset,
  WeatherPresetId,
} from "@/contracts";
import { collisionChannel, telemetryChannel, useAppStore } from "@/store";
import { resolveEffectiveSeaState } from "../ocean/waveUniforms";
import { computeOceanAudioMix, createSilentOceanAudioMix } from "./ambientMix";
import {
  createAudioGraph,
  disposeAudioGraph,
  ignoreRejectedAudioOp,
  stopActiveOneShots,
  type OceanAudioGraph,
} from "./audioGraph";
import {
  triggerCollisionThud,
  triggerMarkChime,
  triggerRaceAirhorn,
  triggerSailSnap,
  triggerWinchClick,
} from "./sfxSynthesizer";
import { createEmptySfxTriggerOutput, createSfxTrackerState, stepSfxTriggers } from "./sfxTriggers";

const RAMP_TIME_SEC = 0.08;
const SUSPEND_DELAY_MS = 320;
const REPLAY_END_EPSILON_SEC = 1e-3;

/** Maps store toggle + Web Audio capability/state into canonical `AudioStatus`. */
export function resolveAudioStatus(
  audioEnabled: boolean,
  supported: boolean,
  contextState: AudioContextState | null,
  resumeBlocked = false,
): AudioStatus {
  if (!audioEnabled) return "muted";
  if (!supported) return "unsupported";
  if (resumeBlocked) return "blocked";
  if (contextState === "running") return "active";
  return "blocked";
}

/**
 * Determines whether the ocean soundscape should actively emit sound.
 * Silences replay automatically when paused, empty, or halted at the end of a non-loop track.
 */
export function isOceanAudioActive(
  audioEnabled: boolean,
  mode: AppMode,
  playback: Pick<PlaybackState, "isPlaying" | "loop" | "durationSec">,
  activeDataset: Pick<TelemetryDataset, "meta"> | null,
  liveTimestampSec: number,
): boolean {
  if (!audioEnabled) return false;
  if (mode === "simulation" || mode === "training" || mode === "live") return true;
  if (!playback.isPlaying) return false;
  const durationSec = activeDataset?.meta.durationSec ?? playback.durationSec;
  if (
    !playback.loop &&
    (durationSec <= 0 || liveTimestampSec >= durationSec - REPLAY_END_EPSILON_SEC)
  ) {
    return false;
  }
  return true;
}

function createAudioScratch() {
  return {
    mix: createSilentOceanAudioMix(),
    mixOpts: { volume: 0.75, weatherPreset: "golden" as WeatherPresetId },
    sfxTracker: createSfxTrackerState(),
    sfxOut: createEmptySfxTriggerOutput(),
    sfxInput: {
      mode: "",
      simResetVersion: 0,
      courseId: "",
      marks: [] as readonly { readonly anchorX: number; readonly anchorZ: number }[],
      seekGeneration: 0,
      missionStatus: "",
      autoTrim: true,
      mainSailAngleRad: 0,
      jibSailAngleRad: 0,
      frameX: 0,
      frameZ: 0,
      frameTimestampSec: 0,
      apparentWindAngleRad: 0,
      apparentWindSpeedMps: 0,
      deltaSec: 0,
    },
  };
}

/** Procedural Web Audio ocean soundscape driven by the 60fps telemetry & collision channels. */
export function OceanAudio() {
  const audioEnabled = useAppStore((state) => state.audioEnabled);
  const graphRef = useRef<OceanAudioGraph | null>(null);
  const lastCollisionRevRef = useRef(collisionChannel.version);
  const suspendTimerRef = useRef<number | null>(null);
  const scratchRef = useRef<ReturnType<typeof createAudioScratch> | null>(null);

  useEffect(() => {
    if (suspendTimerRef.current !== null) {
      window.clearTimeout(suspendTimerRef.current);
      suspendTimerRef.current = null;
    }

    const syncStatus = (status: AudioStatus) => {
      if (useAppStore.getState().audioStatus !== status) {
        useAppStore.getState().setAudioStatus(status);
      }
    };

    if (!audioEnabled) {
      syncStatus("muted");
      const graph = graphRef.current;
      if (!graph || graph.context.state !== "running") return;
      graph.masterGain.gain.setTargetAtTime(0, graph.context.currentTime, RAMP_TIME_SEC);
      graph.sfxGain.gain.setTargetAtTime(0, graph.context.currentTime, RAMP_TIME_SEC * 0.5);
      suspendTimerRef.current = window.setTimeout(() => {
        suspendTimerRef.current = null;
        if (
          graphRef.current === graph &&
          !useAppStore.getState().audioEnabled &&
          graph.context.state === "running"
        ) {
          stopActiveOneShots(graph);
          ignoreRejectedAudioOp(graph.context.suspend());
        }
      }, SUSPEND_DELAY_MS);
      return;
    }

    if (!graphRef.current) graphRef.current = createAudioGraph();
    const graph = graphRef.current;
    if (!graph) {
      syncStatus("unsupported");
      return;
    }

    const onStateChange = () => {
      const enabled = useAppStore.getState().audioEnabled;
      syncStatus(resolveAudioStatus(enabled, true, graph.context.state, false));
    };
    graph.context.addEventListener("statechange", onStateChange);

    syncStatus(resolveAudioStatus(true, true, graph.context.state, false));
    if (graph.context.state === "suspended") {
      void graph.context.resume().then(
        () => {
          if (graphRef.current !== graph) return;
          if (!useAppStore.getState().audioEnabled) {
            if (graph.context.state === "running") {
              graph.masterGain.gain.setTargetAtTime(0, graph.context.currentTime, RAMP_TIME_SEC);
              ignoreRejectedAudioOp(graph.context.suspend());
            }
            syncStatus("muted");
            return;
          }
          syncStatus(resolveAudioStatus(true, true, graph.context.state, false));
        },
        () => {
          if (graphRef.current === graph && useAppStore.getState().audioEnabled) {
            syncStatus("blocked");
          }
        },
      );
    }

    return () => {
      graph.context.removeEventListener("statechange", onStateChange);
    };
  }, [audioEnabled]);

  useEffect(() => {
    return () => {
      if (suspendTimerRef.current !== null) {
        window.clearTimeout(suspendTimerRef.current);
        suspendTimerRef.current = null;
      }
      if (graphRef.current) {
        disposeAudioGraph(graphRef.current);
        graphRef.current = null;
      }
    };
  }, []);

  useFrame((_, delta) => {
    const scratch = (scratchRef.current ??= createAudioScratch());
    const graph = graphRef.current;
    const state = useAppStore.getState();
    const live = telemetryChannel.getLiveFrame();

    // Advance collision & SFX state machine even while muted so unmuting never replays stale triggers.
    const collRev = collisionChannel.version;
    const hasNewCollision = collRev !== lastCollisionRevRef.current;
    lastCollisionRevRef.current = collRev;

    const sfxIn = scratch.sfxInput;
    sfxIn.mode = state.mode;
    sfxIn.simResetVersion = state.simResetVersion;
    sfxIn.courseId = state.activeCourse.id;
    sfxIn.marks = state.activeCourse.marks;
    sfxIn.seekGeneration = state.playback.seekGeneration;
    sfxIn.missionStatus = state.missionStatus;
    sfxIn.autoTrim = state.controls.autoTrim;
    sfxIn.mainSailAngleRad = state.controls.mainSailAngleRad;
    sfxIn.jibSailAngleRad = state.controls.jibSailAngleRad;
    sfxIn.frameX = live.x;
    sfxIn.frameZ = live.z;
    sfxIn.frameTimestampSec = live.timestampSec;
    sfxIn.apparentWindAngleRad = live.apparentWindAngleRad;
    sfxIn.apparentWindSpeedMps = live.apparentWindSpeedMps;
    sfxIn.deltaSec = delta;

    const triggers = stepSfxTriggers(scratch.sfxTracker, sfxIn, scratch.sfxOut);

    if (!graph || graph.context.state !== "running") return;

    const active = isOceanAudioActive(
      state.audioEnabled,
      state.mode,
      state.playback,
      state.activeDataset,
      live.timestampSec,
    );

    scratch.mixOpts.volume = state.audioVolume;
    scratch.mixOpts.weatherPreset = state.weatherPreset;

    const mix = computeOceanAudioMix(
      live,
      resolveEffectiveSeaState(state.mode, state.seaState, state.activeDataset),
      active,
      scratch.mix,
      scratch.mixOpts,
    );
    const now = graph.context.currentTime;
    graph.masterGain.gain.setTargetAtTime(mix.masterGain, now, RAMP_TIME_SEC);
    graph.sfxGain.gain.setTargetAtTime(
      active && state.audioVolume > 0 ? 1 : 0,
      now,
      RAMP_TIME_SEC * 0.5,
    );
    graph.windGain.gain.setTargetAtTime(mix.windGain, now, RAMP_TIME_SEC);
    graph.windFilter.frequency.setTargetAtTime(mix.windFreqHz, now, RAMP_TIME_SEC);
    graph.swellGain.gain.setTargetAtTime(mix.swellGain, now, RAMP_TIME_SEC);
    graph.swellFilter.frequency.setTargetAtTime(mix.swellFreqHz, now, RAMP_TIME_SEC);
    graph.wakeGain.gain.setTargetAtTime(mix.wakeGain, now, RAMP_TIME_SEC);
    graph.wakeFilter.frequency.setTargetAtTime(mix.wakeFreqHz, now, RAMP_TIME_SEC);
    graph.luffGain.gain.setTargetAtTime(mix.luffGain, now, RAMP_TIME_SEC);
    graph.luffFilter.frequency.setTargetAtTime(mix.luffFreqHz, now, RAMP_TIME_SEC);
    graph.luffLfo.frequency.setTargetAtTime(mix.luffRateHz, now, RAMP_TIME_SEC);
    graph.rainGain.gain.setTargetAtTime(mix.rainGain, now, RAMP_TIME_SEC);
    graph.rainFilter.frequency.setTargetAtTime(mix.rainFreqHz, now, RAMP_TIME_SEC);

    if (active && state.audioVolume > 0) {
      if (triggers.airhorn) triggerRaceAirhorn(graph, state.audioVolume);
      if (triggers.winchDeltaRad > 0) {
        triggerWinchClick(graph, triggers.winchDeltaRad, state.audioVolume);
      }
      if (triggers.sailSnapAwsMps > 0) {
        triggerSailSnap(graph, triggers.sailSnapAwsMps, state.audioVolume);
      }
      if (triggers.markChime) triggerMarkChime(graph, state.audioVolume);
      if (hasNewCollision) {
        const latest = collisionChannel.getLatest();
        if (latest) {
          triggerCollisionThud(graph, latest.kind, latest.impactSpeedMps, state.audioVolume);
        }
      }
    }
  });

  return null;
}
