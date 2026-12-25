import {
  buildRecordedDataset,
  createCoachReferenceTrack,
  getDefaultVoyageRepository,
  type ResilientVoyageRepository,
} from "@/adapters";
import {
  DEFAULT_AUTOPILOT_STATE,
  DEFAULT_CONTROL_INPUTS,
  DEFAULT_CURRENT_PARAMS,
  DEFAULT_WIND_VARIATION,
  type CollisionEvent,
  type CourseSpec,
  type MissionId,
  type MissionScorecard,
} from "@/contracts";
import {
  createMissionRuntime,
  evaluateMissionRun,
  getCoursePreset,
  getMissionSpec,
  getVesselProfile,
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
import {
  ensureRecordingAutoStopSync,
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

    // Cleanly disconnect any active Live stream before entering Training physics.
    if (useAppStore.getState().mode === "live") {
      switchMode("replay");
    }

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
      scorecardModalOpen: false,
      trainingPanelOpen: false,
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
    const state = useAppStore.getState();
    const activeMissionId = runtime?.spec.id ?? state.activeMissionId;
    if (!activeMissionId) return null;

    const spec = runtime?.spec ?? getMissionSpec(activeMissionId);
    const course = runtime?.course ?? state.activeCourse;
    const vessel = getVesselProfile(spec.vesselProfileId);

    // Drain any final unread collisions before scoring.
    collisionChannel.drain((ev) => {
      capturedCollisions.push({ ...ev });
    });

    const frames = recordingBuffer.stop();
    state.setRecording(false);

    missionRunCounter++;
    const nowMs = Date.now();
    let linkedDatasetId: string | undefined;
    if (frames.length > 0) {
      const stamp = new Date(nowMs).toISOString().slice(11, 19);
      const missionDataset = buildRecordedDataset(frames, {
        id: `mission-${spec.id}-${nowMs}-${missionRunCounter}`,
        name: `${spec.id} ${stamp}`,
        originGeo: state.builtinDataset?.meta.originGeo ?? null,
      });
      state.upsertPersistedDataset(missionDataset);
      linkedDatasetId = missionDataset.meta.id;
      await persistVoyage(missionDataset, repoFactory());
    }

    const scorecard = evaluateMissionRun(spec, frames, capturedCollisions, runtime, vessel, {
      id: `scorecard-${spec.id}-${nowMs}-${missionRunCounter}`,
      completedAtMs: nowMs,
      course,
      ...(linkedDatasetId !== undefined ? { datasetId: linkedDatasetId } : {}),
    });

    state.setActiveScorecard(scorecard);
    state.addScorecardHistory(scorecard);
    state.setMissionStatus(scorecard.completionStatus);
    state.setScorecardModalOpen(true);
    await persistScorecard(scorecard, repoFactory());
    notify();
    return scorecard;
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
    useAppStore.getState().setAnalyticsDrawerOpen(true);
    useAppStore.getState().setTacticalChartOpen(true);
    if (seekTimeSec > 0) {
      useAppStore.getState().seekPlayback(seekTimeSec);
      useAppStore.getState().setPlayback({ isPlaying: false });
    }
    return true;
  }

  function leaveTraining(): void {
    runtime = null;
    capturedCollisions = [];
    lastTimestampSec = null;
    activeCourseOverride = undefined;
    const ownedGhostId = activeCoachGhostId;
    activeCoachGhostId = null;
    multiVesselChannel.clearAll();
    useAppStore.setState((state) => {
      const clearGhost =
        (ownedGhostId !== null && state.ghostDatasetId === ownedGhostId) ||
        Boolean(state.ghostDatasetId?.startsWith("coach-"));
      return {
        activeMissionId: null,
        missionStatus: "idle",
        ...(clearGhost ? { ghostDatasetId: null } : {}),
      };
    });
    notify();
  }

  function reset(): void {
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
