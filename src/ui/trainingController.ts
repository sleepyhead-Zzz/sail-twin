import {
  buildRecordedDataset,
  createCoachReferenceTrack,
  getDefaultVoyageRepository,
  type ResilientVoyageRepository,
} from "@/adapters";
import {
  DEFAULT_AUTOPILOT_STATE,
  DEFAULT_CONTROL_INPUTS,
  DEFAULT_COURSE_SPEC,
  DEFAULT_CURRENT_PARAMS,
  DEFAULT_WIND_VARIATION,
  type CollisionEvent,
  type CourseSpec,
  type DatasetAutoName,
  type MissionId,
  type MissionScorecard,
  type TelemetryDataset,
} from "@/contracts";
import {
  createMissionRuntime,
  evaluateMissionRun,
  getCoursePreset,
  getMissionSpec,
  getVesselProfile,
  resolveCourseById,
  stepMissionRuntime,
  type MissionRuntimeState,
} from "@/domain";
import {
  collisionChannel,
  multiVesselChannel,
  recordingBuffer,
  telemetryChannel,
  useAppStore,
} from "@/store";
import { getActiveLocale } from "./i18n";
import { resolveDatasetDisplayName } from "./i18n/sharedLabels";
import {
  ensureRecordingAutoStopSync,
  finishRecording,
  registerBeforeLeaveTraining,
  selectTrackDataset,
  switchMode,
} from "./recording";
import { persistScorecard, persistVoyage } from "./voyageLibrary";

export interface StartMissionOptions {
  readonly useCoachGhost?: boolean;
  readonly courseOverride?: CourseSpec;
}

export interface TrainingController {
  startMission(missionId: MissionId, options?: StartMissionOptions): MissionRuntimeState;
  tickMission(): MissionRuntimeState | null;
  finishMission(): Promise<MissionScorecard | null>;
  restartMission(): MissionRuntimeState | null;
  leaveTraining(): void;
  getRuntime(): MissionRuntimeState | null;
  isFinishing(): boolean;
  hasFinishedRun(): boolean;
  getUseCoachGhost(): boolean;
  setUseCoachGhost(enabled: boolean): void;
  inspectScorecardInReplay(scorecard: MissionScorecard, seekTimeSec?: number): boolean;
  subscribe(listener: () => void): () => void;
  reset(): void;
}

let missionRunCounter = 0;

/**
 * Coordinates the 12Hz Training Mission state machine with Rapier physics, `collisionChannel`,
 * Coach Ghost Boat reference tracks, `recordingBuffer`, and IndexedDB scorecard persistence.
 */
export function createTrainingController(
  repoFactory: () => ResilientVoyageRepository = getDefaultVoyageRepository,
): TrainingController {
  let runtime: MissionRuntimeState | null = null;
  let capturedCollisions: CollisionEvent[] = [];
  let lastTimestampSec: number | null = null;
  let useCoachGhost = true;
  let activeCoachGhostId: string | null = null;
  let activeCourseOverride: CourseSpec | undefined;
  let runToken = 0;
  let finishing = false;
  let finishedRunToken = -1;
  const listeners = new Set<() => void>();

  function notify(): void {
    for (const listener of listeners) listener();
  }

  function startMission(
    missionId: MissionId,
    options: StartMissionOptions = {},
  ): MissionRuntimeState {
    if (options.useCoachGhost !== undefined) {
      useCoachGhost = options.useCoachGhost;
    }
    activeCourseOverride = options.courseOverride;

    const prevState = useAppStore.getState();
    // Cleanly disconnect any active Live stream, or finalize an active Simulation recording take,
    // before clearing `recordingBuffer` for the training mission.
    if (prevState.mode === "live") {
      switchMode("replay");
    } else if (
      prevState.mode === "simulation" &&
      (prevState.isRecording || recordingBuffer.isRecording())
    ) {
      finishRecording();
    }

    runToken++;
    finishing = false;
    finishedRunToken = -1;

    const spec = getMissionSpec(missionId);
    const course =
      options.courseOverride ??
      (spec.coursePresetId === "custom"
        ? getCoursePreset("windward-leeward")
        : getCoursePreset(spec.coursePresetId));

    let ghostId: string | null = null;
    if (useCoachGhost) {
      const coachTrack = createCoachReferenceTrack(missionId);
      useAppStore.getState().upsertPersistedDataset(coachTrack);
      ghostId = coachTrack.meta.id;
    }
    activeCoachGhostId = ghostId;

    telemetryChannel.reset();
    collisionChannel.reset();
    multiVesselChannel.clearAll();
    recordingBuffer.clear();

    // Atomic store reset + handoffPose so PhysicsWorld re-synchronizes at spec.startPose immediately.
    useAppStore.setState((state) => ({
      mode: "training",
      playback: { ...state.playback, isPlaying: false },
      activeCourse: course,
      vesselProfileId: spec.vesselProfileId,
      wind: spec.wind,
      windVariation: DEFAULT_WIND_VARIATION,
      current: DEFAULT_CURRENT_PARAMS,
      seaState: spec.seaState,
      windWaveCoupled: false,
      reefLevel: 0,
      autopilot: DEFAULT_AUTOPILOT_STATE,
      controls: DEFAULT_CONTROL_INPUTS,
      handoffPose: {
        ...spec.startPose,
        angularVelocityWorld: { x: 0, y: 0, z: 0 },
      },
      comparisonTracks: [],
      ghostDatasetId: ghostId,
      activeMissionId: missionId,
      missionStatus: "running",
      activeScorecard: null,
      settingsModalOpen: false,
      shortcutHelpOpen: false,
      courseEditorOpen: false,
      scorecardModalOpen: false,
      trainingPanelOpen: false,
      trainingHudCollapsed: false,
      voyageLibraryOpen: false,
      analyticsDrawerOpen: false,
      layers: { ...state.layers, courseOverlay: true, laylines: true },
      simResetVersion: state.simResetVersion + 1,
    }));

    ensureRecordingAutoStopSync();
    recordingBuffer.start();
    useAppStore.getState().setRecording(true);

    runtime = createMissionRuntime(spec, course);
    capturedCollisions = [];
    lastTimestampSec = null;
    notify();
    return runtime;
  }

  function tickMission(): MissionRuntimeState | null {
    const state = useAppStore.getState();
    if (runtime === null || state.mode !== "training") return runtime;
    if (state.missionStatus !== "running" && state.missionStatus !== "completed") return runtime;

    const newCollisions: CollisionEvent[] = [];
    collisionChannel.drain((ev) => {
      const copy: CollisionEvent = { ...ev };
      newCollisions.push(copy);
      capturedCollisions.push(copy);
    });

    if (telemetryChannel.size === 0 && newCollisions.length === 0) {
      return runtime;
    }

    const frame = telemetryChannel.getLiveFrame();
    if (
      lastTimestampSec !== null &&
      frame.timestampSec === lastTimestampSec &&
      newCollisions.length === 0
    ) {
      return runtime;
    }
    const dtSec =
      lastTimestampSec === null
        ? 0
        : frame.timestampSec >= lastTimestampSec
          ? frame.timestampSec - lastTimestampSec
          : 0;
    lastTimestampSec = frame.timestampSec;

    const vessel = getVesselProfile(runtime.spec.vesselProfileId);
    runtime = stepMissionRuntime(runtime, frame, newCollisions, vessel, dtSec);
    if (runtime.completed && state.missionStatus === "running") {
      state.setMissionStatus("completed");
    }
    notify();
    return runtime;
  }

  async function finishMission(): Promise<MissionScorecard | null> {
    if (finishing) return null;
    const state = useAppStore.getState();
    const activeMissionId = runtime?.spec.id ?? state.activeMissionId;
    if (!activeMissionId || state.mode !== "training") return null;
    if (finishedRunToken === runToken) return null;

    const token = runToken;
    finishing = true;
    finishedRunToken = token;
    notify();

    try {
      const spec = runtime?.spec ?? getMissionSpec(activeMissionId);
      const course = runtime?.course ?? state.activeCourse;
      const vessel = getVesselProfile(spec.vesselProfileId);
      const runSnapshot = runtime;

      // Drain any final unread collisions before scoring.
      collisionChannel.drain((ev) => {
        capturedCollisions.push({ ...ev });
      });

      const frames = recordingBuffer.stop();
      useAppStore.getState().setRecording(false);

      missionRunCounter++;
      const nowMs = Date.now();
      let linkedDatasetId: string | undefined;
      if (frames.length > 0) {
        const id = `mission-${spec.id}-${nowMs}-${missionRunCounter}`;
        const stamp = new Date(nowMs).toISOString().slice(11, 19);
        const autoName: DatasetAutoName = { kind: "mission", missionId: spec.id, stamp };
        const name = resolveDatasetDisplayName(
          { id, name: "", source: "recorded", autoName },
          getActiveLocale(),
        );
        const base = buildRecordedDataset(frames, {
          id,
          name,
          originGeo: state.builtinDataset?.meta.originGeo ?? null,
          courseId: course.id,
        });
        const missionDataset: TelemetryDataset = {
          ...base,
          meta: { ...base.meta, autoName },
        };
        useAppStore.getState().upsertPersistedDataset(missionDataset);
        linkedDatasetId = missionDataset.meta.id;
        await persistVoyage(missionDataset, repoFactory());
      }

      const scorecard = evaluateMissionRun(spec, frames, capturedCollisions, runSnapshot, vessel, {
        id: `scorecard-${spec.id}-${nowMs}-${missionRunCounter}`,
        completedAtMs: nowMs,
        course,
        ...(linkedDatasetId !== undefined ? { datasetId: linkedDatasetId } : {}),
      });

      await persistScorecard(scorecard, repoFactory());

      const latest = useAppStore.getState();
      latest.addScorecardHistory(scorecard);
      // Only update live Training status or open ScorecardModal if the user is still on this run.
      if (token === runToken && latest.mode === "training") {
        if (latest.presentationMode) {
          latest.setPresentationMode(false);
        }
        latest.closeAllModals();
        latest.setActiveScorecard(scorecard);
        latest.setMissionStatus(scorecard.completionStatus);
        latest.setScorecardModalOpen(true);
      }
      return scorecard;
    } finally {
      if (token === runToken) {
        finishing = false;
      }
      notify();
    }
  }

  function restartMission(): MissionRuntimeState | null {
    const missionId = runtime?.spec.id ?? useAppStore.getState().activeMissionId;
    if (!missionId) return null;
    return startMission(missionId, {
      useCoachGhost,
      ...(activeCourseOverride !== undefined ? { courseOverride: activeCourseOverride } : {}),
    });
  }

  function inspectScorecardInReplay(scorecard: MissionScorecard, seekTimeSec = 0): boolean {
    const store = useAppStore.getState();
    store.setScorecardModalOpen(false);
    if (!scorecard.datasetId) return false;
    const ok = selectTrackDataset(scorecard.datasetId);
    if (!ok) return false;
    // Voyages saved before `meta.courseId` existed still have their course on the scorecard.
    const { activeCourse, activeDataset, customCourses, setActiveCourse } = useAppStore.getState();
    const course = resolveCourseById(scorecard.courseId, customCourses);
    if (course && course.id !== activeCourse.id) setActiveCourse(course);
    if (course && activeDataset && activeDataset.meta.courseId === undefined) {
      const tagged: TelemetryDataset = {
        ...activeDataset,
        meta: { ...activeDataset.meta, courseId: course.id },
      };
      const { id } = tagged.meta;
      // `recordedDataset` is dropped when the next take starts, so an inspected voyage must not
      // become it.
      useAppStore.setState((current) => ({
        datasetRegistry: current.datasetRegistry.map((entry) =>
          entry.meta.id === id ? tagged : entry,
        ),
        activeDataset: current.activeDatasetId === id ? tagged : current.activeDataset,
        activeDatasetMeta: current.activeDatasetId === id ? tagged.meta : current.activeDatasetMeta,
        recordedDataset: current.recordedDataset?.meta.id === id ? tagged : current.recordedDataset,
      }));
    }
    useAppStore.getState().setAnalyticsDrawerOpen(true);
    useAppStore.getState().setTacticalChartOpen(true);
    if (seekTimeSec > 0) {
      useAppStore.getState().seekPlayback(seekTimeSec);
      useAppStore.getState().setPlayback({ isPlaying: false });
    }
    return true;
  }

  function leaveTraining(): void {
    runToken++;
    finishing = false;
    finishedRunToken = -1;
    runtime = null;
    capturedCollisions = [];
    lastTimestampSec = null;
    activeCourseOverride = undefined;
    const ownedGhostId = activeCoachGhostId;
    activeCoachGhostId = null;
    recordingBuffer.stop();
    recordingBuffer.clear();
    multiVesselChannel.clearAll();
    useAppStore.setState((state) => {
      const clearGhost =
        (ownedGhostId !== null && state.ghostDatasetId === ownedGhostId) ||
        Boolean(state.ghostDatasetId?.startsWith("coach-"));
      return {
        isRecording: false,
        activeMissionId: null,
        missionStatus: "idle",
        activeCourse: DEFAULT_COURSE_SPEC,
        ...(clearGhost ? { ghostDatasetId: null } : {}),
      };
    });
    notify();
  }

  function reset(): void {
    runToken++;
    finishing = false;
    finishedRunToken = -1;
    runtime = null;
    capturedCollisions = [];
    lastTimestampSec = null;
    activeCoachGhostId = null;
    activeCourseOverride = undefined;
    notify();
  }

  return {
    startMission,
    tickMission,
    finishMission,
    restartMission,
    leaveTraining,
    getRuntime: () => runtime,
    isFinishing: () => finishing,
    hasFinishedRun: () => finishedRunToken === runToken,
    getUseCoachGhost: () => useCoachGhost,
    setUseCoachGhost(enabled: boolean) {
      useCoachGhost = enabled;
      notify();
    },
    inspectScorecardInReplay,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset,
  };
}

export const trainingController = createTrainingController();

registerBeforeLeaveTraining(() => {
  trainingController.leaveTraining();
});
