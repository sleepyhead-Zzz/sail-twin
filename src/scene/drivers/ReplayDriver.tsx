import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  createNeutralTelemetryFrame,
  type PlaybackState,
  type TelemetryDataset,
} from "@/contracts";
import { trySampleDatasetAtTime } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";

/** Ahead of OrbitControls (-1) and every pose consumer (0). Negative keeps auto-rendering on. */
const DRIVER_PRIORITY = -2;
export const MAX_STEP_SEC = 0.1;

export interface ReplayClockState {
  localTimeSec: number;
  lastStoreTimeSec: number;
  /** Null forces a resync with the store clock on the next step. */
  lastDataset: TelemetryDataset | null;
  /** Whether the last step produced a frame worth publishing. */
  shouldPublish: boolean;
}

export function createReplayClockState(): ReplayClockState {
  return { localTimeSec: 0, lastStoreTimeSec: 0, lastDataset: null, shouldPublish: false };
}

/** Advances the looping replay clock in place, without allocating. */
export function stepReplayClock(
  clock: ReplayClockState,
  dataset: TelemetryDataset,
  playback: PlaybackState,
  deltaSec: number,
): void {
  const { timeSec, durationSec, isPlaying, speed } = playback;
  if (dataset !== clock.lastDataset || timeSec !== clock.lastStoreTimeSec) {
    clock.lastDataset = dataset;
    clock.lastStoreTimeSec = timeSec;
    clock.localTimeSec = Math.max(0, Math.min(timeSec, durationSec));
    clock.shouldPublish = true;
    return;
  }

  // Publishing an unchanged frame would flush the trail out of the history buffer.
  clock.shouldPublish = isPlaying;
  if (!isPlaying) return;
  if (durationSec <= 0) {
    clock.localTimeSec = 0;
    return;
  }
  const next = clock.localTimeSec + Math.min(Math.max(deltaSec, 0), MAX_STEP_SEC) * speed;
  clock.localTimeSec =
    next >= durationSec ? ((next % durationSec) + durationSec) % durationSec : next;
}

/** Loops the active dataset into the telemetry channel. The store is read, never written. */
export function ReplayDriver() {
  const scratchFrameRef = useRef(createNeutralTelemetryFrame());
  const clockRef = useRef(createReplayClockState());

  useFrame((_, delta) => {
    const clock = clockRef.current;
    const { mode, activeDataset, playback } = useAppStore.getState();
    if (mode !== "replay" || activeDataset === null) {
      clock.lastDataset = null;
      return;
    }

    // The previous history belongs to another voyage.
    if (activeDataset !== clock.lastDataset) telemetryChannel.reset();
    stepReplayClock(clock, activeDataset, playback, delta);
    if (!clock.shouldPublish) return;

    if (trySampleDatasetAtTime(activeDataset, clock.localTimeSec, scratchFrameRef.current)) {
      telemetryChannel.publishFrame(scratchFrameRef.current);
    }
  }, DRIVER_PRIORITY);

  return null;
}
