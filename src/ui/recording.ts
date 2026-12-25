import {
  getDatasetSeaState,
  type AppMode,
  type DatasetSeaState,
  type SailboatPoseSnapshot,
  type TelemetryDataset,
  type WindParams,
} from "@/contracts";
import { buildRecordedDataset, createTelemetryExporter } from "@/adapters";
import { deriveSeaStateFromWind } from "@/domain";
import { collisionChannel, recordingBuffer, telemetryChannel, useAppStore } from "@/store";

let autoStopUnsubscribe: (() => void) | null = null;

function shouldFinalizeCapacityAutoStop(): boolean {
  const state = useAppStore.getState();
  return (
    recordingBuffer.isCapacityReached() &&
    recordingBuffer.getCount() > 0 &&
    (state.isRecording || state.recordedDataset === null)
  );
}

function handleRecordingAutoStop(): void {
  if (!shouldFinalizeCapacityAutoStop()) return;
  finishRecording();
}

/** Finalizes a capacity-stopped buffer if it has not been saved into the store yet. */
export function syncRecordingAutoStop(): void {
  if (shouldFinalizeCapacityAutoStop()) finishRecording();
}

/** Keeps Zustand's `isRecording` and `recordedDataset` synced when the buffer hits its frame cap. */
export function ensureRecordingAutoStopSync(): () => void {
  if (autoStopUnsubscribe === null) {
    autoStopUnsubscribe = recordingBuffer.onAutoStop(handleRecordingAutoStop);
  }
  return () => {
    autoStopUnsubscribe?.();
    autoStopUnsubscribe = null;
  };
}

/** Tags a dataset and its metadata with a snapshot of the sea state it was generated/parsed against. */
export function attachDatasetSeaState(
  dataset: TelemetryDataset,
  fallbackSeaState: DatasetSeaState,
): TelemetryDataset {
  const source = getDatasetSeaState(dataset) ?? fallbackSeaState;
  const seaState: DatasetSeaState = {
    waveHeightM: source.waveHeightM,
    wavePeriodSec: source.wavePeriodSec,
    waveDirRad: source.waveDirRad,
  };
  return {
    ...dataset,
    seaState,
    meta: { ...dataset.meta, seaState },
  };
}

export function startRecording(): void {
  ensureRecordingAutoStopSync();
  const { setRecordedDataset, setRecording } = useAppStore.getState();
  recordingBuffer.start();
  setRecordedDataset(null);
  setRecording(true);
}

/** Ends the take and keeps it as the store's recorded dataset, which replay mode loads first. */
export function finishRecording(): void {
  const { activeDataset, setRecordedDataset, setRecording } = useAppStore.getState();
  const frames = recordingBuffer.stop();
  setRecording(false);
  if (frames.length === 0) return;
  setRecordedDataset(
    buildRecordedDataset(frames, { originGeo: activeDataset?.meta.originGeo ?? null }),
  );
}

/** A reset rewinds the simulation clock, so a running take has to end first. */
export function resetSimulation(): void {
  const { isRecording, requestSimReset } = useAppStore.getState();
  if (isRecording || recordingBuffer.isRecording()) finishRecording();
  collisionChannel.reset();
  requestSimReset();
}

/**
 * Transitions into simulation/training atomically, deriving coupled sea state in the UI layer
 * so `src/store` stays free of `src/domain` imports and wind-wave handoff never drifts.
 */
export function enterSimulationWithCoupledSeaState(
  targetMode: "simulation" | "training" = "simulation",
): void {
  const state = useAppStore.getState();
  if (telemetryChannel.size === 0) {
    state.enterSimulation({
      mode: targetMode,
      handoffPose: null,
      ...(state.windWaveCoupled ? { seaState: deriveSeaStateFromWind(state.wind) } : {}),
    });
    return;
  }
  const live = telemetryChannel.getLiveFrame();
  const handoffPose: SailboatPoseSnapshot = {
    x: live.x,
    y: live.y,
    z: live.z,
    headingRad: live.headingRad,
    pitchRad: live.pitchRad,
    rollRad: live.rollRad,
    vx: live.vx,
    vy: live.vy,
    vz: live.vz,
    rudderAngleRad: live.rudderAngleRad,
    mainSailAngleRad: live.mainSailAngleRad,
    jibSailAngleRad: live.jibSailAngleRad,
  };
  const wind: WindParams = {
    trueWindSpeedMps: live.trueWindSpeedMps,
    trueWindDirRad: live.trueWindDirRad,
  };
  const seaState = state.windWaveCoupled ? deriveSeaStateFromWind(wind) : state.seaState;
  state.enterSimulation({
    mode: targetMode,
    handoffPose,
    wind,
    seaState,
  });
}

export function switchMode(mode: AppMode): void {
  const state = useAppStore.getState();
  // Re-entering replay would reload the dataset and rewind the clock.
  if (mode === state.mode) return;
  if (state.isRecording) finishRecording();
  if (mode === "simulation" || mode === "training") {
    enterSimulationWithCoupledSeaState(mode);
    return;
  }
  state.setMode(mode);
}

export function replayRecording(dataset: TelemetryDataset): boolean {
  const firstFrame = dataset.frames[0];
  if (!firstFrame) return false;
  const { setActiveDataset, setMode, setPlayback } = useAppStore.getState();
  // setMode and setActiveDataset both rewind and pause, so playback has to start last.
  setMode("replay");
  setActiveDataset(dataset);
  telemetryChannel.publishFrame(firstFrame);
  setPlayback({ isPlaying: dataset.meta.durationSec > 0, timeSec: 0, speed: 1 });
  return true;
}

/** Switches replay to a registered track (built-in, recorded, or imported) safely. */
export function selectTrackDataset(id: string): boolean {
  const state = useAppStore.getState();
  const target = state.datasetRegistry.find((entry) => entry.meta.id === id);
  const firstFrame = target?.frames[0];
  if (!target || !firstFrame) return false;
  if (state.isRecording) finishRecording();
  if (useAppStore.getState().mode !== "replay") {
    useAppStore.getState().setMode("replay");
  }
  if (!useAppStore.getState().selectDataset(id)) return false;
  telemetryChannel.publishFrame(firstFrame);
  useAppStore.getState().setPlayback({
    isPlaying: target.meta.durationSec > 0,
    timeSec: 0,
    speed: 1,
  });
  return true;
}

/** A running take is saved first, as on any other way out of the simulation. */
export function loadImported(dataset: TelemetryDataset): boolean {
  if (dataset.frames.length === 0) return false;
  switchMode("replay");
  return replayRecording(dataset);
}

export function downloadRecording(dataset: TelemetryDataset): void {
  if (dataset.frames.length === 0) return;
  const json = createTelemetryExporter().exportJson(dataset);
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  // Colons are not allowed in Windows file names.
  link.download = `vela-sim-recording-${new Date().toISOString().replaceAll(":", "-")}.json`;
  link.click();
  URL.revokeObjectURL(url);
}
