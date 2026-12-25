import {
  DEFAULT_COURSE_SPEC,
  getDatasetSeaState,
  resolveDatasetDisplayName,
  type AppMode,
  type DatasetAutoName,
  type DatasetSeaState,
  type SailboatPoseSnapshot,
  type TelemetryDataset,
  type WindParams,
} from "@/contracts";
import { buildRecordedDataset, createTelemetryExporter } from "@/adapters";
import {
  deriveSeaStateFromWind,
  getVesselProfile,
  resolveCourseById,
  resolveDatasetCourseId,
  resolveSafeVesselPose,
} from "@/domain";
import { collisionChannel, recordingBuffer, telemetryChannel, useAppStore } from "@/store";
import { getActiveLocale } from "./i18n";
import { persistVoyage } from "./voyageLibrary";

let autoStopUnsubscribe: (() => void) | null = null;
let beforeLeaveLiveHandler: (() => void) | null = null;
let beforeLeaveTrainingHandler: (() => void) | null = null;
let datasetIdCounter = 0;

const GENERIC_DATASET_IDS = new Set([
  "imported-csv",
  "imported-json",
  "imported-nmea",
  "imported-gpx",
  "recorded",
]);

/** Registers cleanup invoked when switching out of Live mode without introducing circular imports. */
export function registerBeforeLeaveLive(handler: (() => void) | null): void {
  beforeLeaveLiveHandler = handler;
}

/** Registers cleanup invoked when switching out of Training mode without introducing circular imports. */
export function registerBeforeLeaveTraining(handler: (() => void) | null): void {
  beforeLeaveTrainingHandler = handler;
}

/** Assigns a unique `meta.id` when a dataset still carries a generic adapter default ID. */
export function assignUniqueDatasetId(dataset: TelemetryDataset): TelemetryDataset {
  if (!GENERIC_DATASET_IDS.has(dataset.meta.id)) return dataset;
  datasetIdCounter++;
  const uniqueId = `${dataset.meta.source}-${Date.now()}-${datasetIdCounter}`;
  return {
    ...dataset,
    meta: { ...dataset.meta, id: uniqueId },
  };
}

/** Returns to open water when the active course has solid obstacles, which need physics. */
export function clearObstacleCourse(): void {
  const { activeCourse, setActiveCourse } = useAppStore.getState();
  if (activeCourse.obstacles.length > 0) setActiveCourse(DEFAULT_COURSE_SPEC);
}

/** Activates the course the replayed voyage was sailed on, and never keeps a foreign harbor. */
function syncReplayCourse(): void {
  const { activeCourse, activeDatasetMeta, customCourses, setActiveCourse } =
    useAppStore.getState();
  const courseId = activeDatasetMeta && resolveDatasetCourseId(activeDatasetMeta);
  if (courseId === activeCourse.id) return;
  const course = courseId === null ? null : resolveCourseById(courseId, customCourses);
  if (course) setActiveCourse(course);
  else clearObstacleCourse();
}

/** Drops the track behind a teleport so no line is drawn to the new resting position. */
export function restartTrackAt(pose: SailboatPoseSnapshot): void {
  const frame = { ...telemetryChannel.getLiveFrame() };
  telemetryChannel.reset();
  telemetryChannel.publishFrame({ ...frame, ...pose, sogMps: 0, cogRad: 0 });
}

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
  const { activeCourse, activeDataset, setRecordedDataset, setRecording } = useAppStore.getState();
  const frames = recordingBuffer.stop();
  setRecording(false);
  if (frames.length === 0) return;
  datasetIdCounter++;
  const id = `recorded-${Date.now()}-${datasetIdCounter}`;
  const stamp = new Date().toISOString().slice(11, 19);
  const autoName: DatasetAutoName = { kind: "recorded", stamp };
  const name = resolveDatasetDisplayName(
    { id, name: "", source: "recorded", autoName },
    getActiveLocale(),
  );
  const base = buildRecordedDataset(frames, {
    id,
    name,
    originGeo: activeDataset?.meta.originGeo ?? null,
    courseId: activeCourse.id,
  });
  const recorded: TelemetryDataset = {
    ...base,
    meta: { ...base.meta, autoName },
  };
  setRecordedDataset(recorded);
  void persistVoyage(recorded);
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
  const livePose: SailboatPoseSnapshot = {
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
  const safe = resolveSafeVesselPose(
    livePose,
    state.activeCourse,
    getVesselProfile(state.vesselProfileId),
  );
  // A relocated pose is at rest but keeps the helm and sheet angles.
  const handoffPose = { ...livePose, ...safe.pose };
  if (safe.relocated) restartTrackAt(handoffPose);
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
  if (state.mode === "live") {
    // Disconnect live stream first so active live takes finalize via `stopLiveRecording()`.
    beforeLeaveLiveHandler?.();
  }
  if (state.mode === "training") {
    // Discard unfinished mission buffer before the simulation fallback so leaving Training
    // never saves a junk "Recorded simulation" voyage or clobbers preferredReplayDatasetId.
    beforeLeaveTrainingHandler?.();
  }
  if (useAppStore.getState().isRecording) finishRecording();
  const nextState = useAppStore.getState();
  if (mode !== "replay" && nextState.analyticsDrawerOpen) {
    nextState.setAnalyticsDrawerOpen(false);
  }
  if (mode !== "replay" && mode !== "live" && nextState.voyageLibraryOpen) {
    nextState.setVoyageLibraryOpen(false);
  }
  if (mode !== "training" && nextState.trainingPanelOpen) {
    nextState.setTrainingPanelOpen(false);
  }
  if (mode === "simulation" || mode === "training") {
    enterSimulationWithCoupledSeaState(mode);
    return;
  }
  useAppStore.getState().setMode(mode);
  if (mode === "live") clearObstacleCourse();
  else syncReplayCourse();
}

export function replayRecording(dataset: TelemetryDataset): boolean {
  const firstFrame = dataset.frames[0];
  if (!firstFrame) return false;
  const prevMode = useAppStore.getState().mode;
  if (prevMode === "live") {
    beforeLeaveLiveHandler?.();
  }
  if (prevMode === "training") {
    beforeLeaveTrainingHandler?.();
    if (useAppStore.getState().trainingPanelOpen) {
      useAppStore.getState().setTrainingPanelOpen(false);
    }
  }
  const { setActiveDataset, setMode, setPlayback } = useAppStore.getState();
  // setMode and setActiveDataset both rewind and pause, so playback has to start last.
  setMode("replay");
  setActiveDataset(dataset);
  syncReplayCourse();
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
  if (state.mode === "live") {
    beforeLeaveLiveHandler?.();
  }
  if (state.mode === "training") {
    beforeLeaveTrainingHandler?.();
    if (useAppStore.getState().trainingPanelOpen) {
      useAppStore.getState().setTrainingPanelOpen(false);
    }
  }
  if (useAppStore.getState().isRecording) finishRecording();
  if (useAppStore.getState().mode !== "replay") {
    useAppStore.getState().setMode("replay");
  }
  if (!useAppStore.getState().selectDataset(id)) return false;
  syncReplayCourse();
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
  const unique = assignUniqueDatasetId(dataset);
  switchMode("replay");
  const ok = replayRecording(unique);
  if (ok) void persistVoyage(unique);
  return ok;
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
