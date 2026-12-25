import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  createDefaultFieldProvenance,
  type CanonicalTelemetryFrame,
  type CoachingCue,
  type CollisionEvent,
  type CourseSpec,
  type MissionGrade,
  type MissionId,
  type MissionObjectiveProgress,
  type MissionScoreDimension,
  type MissionScorecard,
  type MissionSpec,
  type PenaltyKind,
  type PenaltyRecord,
  type TelemetryDataset,
  type Vec2,
  type VesselProfile,
} from "@/contracts";
import {
  GYBE_MIN_ABS_TWA_RAD,
  MANEUVER_COOLDOWN_SEC,
  MANEUVER_HYSTERESIS_RAD,
  MANEUVER_MIN_SOG_MPS,
  TACK_MAX_ABS_TWA_RAD,
  computePointPolarMetrics,
  computeVoyageAnalytics,
} from "./analytics";
import {
  createMarkRoundingTracker,
  didCrossGate,
  distanceToCourseBoundaryM,
  getCoursePreset,
  stepMarkRounding,
  type MarkRoundingTracker,
} from "./course";

export const MISSION_IDS: readonly MissionId[] = [
  "tack-drill",
  "gybe-trim",
  "windward-leeward",
  "heavy-weather",
  "harbor-approach",
] as const;

export const PENALTY_POINTS: Readonly<Record<PenaltyKind, number>> = {
  buoy: 10,
  dock: 20,
  breakwater: 20,
  boundary: 15,
  "irons-stall": 5,
};

export const IRONS_STALL_THRESHOLD_SEC = 8;
export const INCOMPLETE_MAX_SCORE = 59.9;
const COLLISION_DEDUP_WINDOW_SEC = 2.5;
const IRONS_MAX_SOG_MPS = 0.7;

export const MISSION_SPECS: Readonly<Record<MissionId, MissionSpec>> = {
  "tack-drill": {
    id: "tack-drill",
    difficulty: "beginner",
    coursePresetId: "windward-leeward",
    vesselProfileId: "trainer-7m",
    wind: { trueWindSpeedMps: 7.5, trueWindDirRad: 0 },
    seaState: { waveHeightM: 1.05, wavePeriodSec: 5.4, waveDirRad: 0 },
    startPose: {
      x: 0,
      y: 0,
      z: 30,
      headingRad: 315 * DEG_TO_RAD,
      pitchRad: 0,
      rollRad: -0.14,
      vx: -2.0,
      vy: 0,
      vz: -2.0,
    },
    targetDurationSec: 75,
    targetPolarPct: 75,
    maxSafeHeelRad: 34 * DEG_TO_RAD,
    objectives: [
      { id: "tacks", labelKey: "training.obj.completeTacks", required: true },
      { id: "upwind-pace", labelKey: "training.obj.maintainPace", required: false },
    ],
    requiredMarkIds: [],
    requiresStartGate: false,
    requiresFinishGate: false,
    requiredTackCount: 2,
    requiredGybeCount: 0,
    requiredHoldDurationSec: 0,
  },
  "gybe-trim": {
    id: "gybe-trim",
    difficulty: "intermediate",
    coursePresetId: "windward-leeward",
    vesselProfileId: "racer-11m",
    wind: { trueWindSpeedMps: 9.0, trueWindDirRad: 0 },
    seaState: { waveHeightM: 1.45, wavePeriodSec: 6.0, waveDirRad: 0 },
    startPose: {
      x: 0,
      y: 0,
      z: -95,
      headingRad: 145 * DEG_TO_RAD,
      pitchRad: 0,
      rollRad: 0.12,
      vx: 2.0,
      vy: 0,
      vz: 2.8,
    },
    targetDurationSec: 80,
    targetPolarPct: 78,
    maxSafeHeelRad: 35 * DEG_TO_RAD,
    objectives: [
      { id: "gybes", labelKey: "training.obj.completeGybes", required: true },
      { id: "downwind-pace", labelKey: "training.obj.maintainPace", required: false },
    ],
    requiredMarkIds: [],
    requiresStartGate: false,
    requiresFinishGate: false,
    requiredTackCount: 0,
    requiredGybeCount: 2,
    requiredHoldDurationSec: 0,
  },
  "windward-leeward": {
    id: "windward-leeward",
    difficulty: "intermediate",
    coursePresetId: "windward-leeward",
    vesselProfileId: "racer-11m",
    wind: { trueWindSpeedMps: 8.5, trueWindDirRad: 0 },
    seaState: { waveHeightM: 1.35, wavePeriodSec: 5.8, waveDirRad: 0 },
    startPose: {
      x: 0,
      y: 0,
      z: 52,
      headingRad: 320 * DEG_TO_RAD,
      pitchRad: 0,
      rollRad: -0.15,
      vx: -1.8,
      vy: 0,
      vz: -2.2,
    },
    targetDurationSec: 180,
    targetPolarPct: 80,
    maxSafeHeelRad: 35 * DEG_TO_RAD,
    objectives: [
      { id: "start-gate", labelKey: "training.obj.crossStartGate", required: true },
      { id: "mark-wl-windward", labelKey: "training.obj.roundWindward", required: true },
      { id: "mark-wl-leeward", labelKey: "training.obj.roundLeeward", required: true },
      { id: "finish-gate", labelKey: "training.obj.crossFinishGate", required: true },
    ],
    requiredMarkIds: ["wl-windward", "wl-leeward"],
    requiresStartGate: true,
    requiresFinishGate: true,
    requiredTackCount: 0,
    requiredGybeCount: 0,
    requiredHoldDurationSec: 0,
  },
  "heavy-weather": {
    id: "heavy-weather",
    difficulty: "advanced",
    coursePresetId: "triangle-regatta",
    vesselProfileId: "cruiser-13m",
    wind: { trueWindSpeedMps: 16.5, trueWindDirRad: 45 * DEG_TO_RAD },
    seaState: { waveHeightM: 2.9, wavePeriodSec: 7.4, waveDirRad: 45 * DEG_TO_RAD },
    startPose: {
      x: 0,
      y: 0,
      z: 75,
      headingRad: 0,
      pitchRad: 0,
      rollRad: -0.22,
      vx: 0,
      vy: 0,
      vz: -3.2,
    },
    targetDurationSec: 90,
    targetPolarPct: 72,
    maxSafeHeelRad: 38 * DEG_TO_RAD,
    objectives: [
      { id: "start-gate", labelKey: "training.obj.crossStartGate", required: true },
      { id: "hold-duration", labelKey: "training.obj.heavyWeatherControl", required: true },
    ],
    requiredMarkIds: [],
    requiresStartGate: true,
    requiresFinishGate: false,
    requiredTackCount: 0,
    requiredGybeCount: 0,
    requiredHoldDurationSec: 90,
  },
  "harbor-approach": {
    id: "harbor-approach",
    difficulty: "advanced",
    coursePresetId: "nearshore-harbor",
    vesselProfileId: "racer-11m",
    wind: { trueWindSpeedMps: 7.0, trueWindDirRad: 270 * DEG_TO_RAD },
    seaState: { waveHeightM: 0.9, wavePeriodSec: 5.0, waveDirRad: 270 * DEG_TO_RAD },
    startPose: {
      x: 0,
      y: 0,
      z: -95,
      headingRad: Math.PI,
      pitchRad: 0,
      rollRad: 0.1,
      vx: 0,
      vy: 0,
      vz: 2.6,
    },
    targetDurationSec: 120,
    targetPolarPct: 70,
    maxSafeHeelRad: 30 * DEG_TO_RAD,
    objectives: [
      { id: "start-gate", labelKey: "training.obj.enterHarborChannel", required: true },
      { id: "mark-harbor-basin-mark", labelKey: "training.obj.roundBasinMark", required: true },
      { id: "finish-gate", labelKey: "training.obj.approachBerthGate", required: true },
    ],
    requiredMarkIds: ["harbor-basin-mark"],
    requiresStartGate: true,
    requiresFinishGate: true,
    requiredTackCount: 0,
    requiredGybeCount: 0,
    requiredHoldDurationSec: 0,
  },
};

export function getMissionSpec(id: MissionId): MissionSpec {
  return MISSION_SPECS[id];
}

export interface MissionRuntimeState {
  readonly spec: MissionSpec;
  readonly course: CourseSpec;
  readonly elapsedSec: number;
  readonly distanceM: number;
  readonly sampleCount: number;
  readonly prevPos: Vec2 | null;
  readonly startGateCrossed: boolean;
  readonly finishGateCrossed: boolean;
  readonly roundedMarkIds: readonly string[];
  readonly markTrackers: Readonly<Record<string, MarkRoundingTracker>>;
  readonly tackCount: number;
  readonly gybeCount: number;
  readonly stableTackSide: -1 | 0 | 1;
  readonly lastTwaRad: number;
  readonly lastManeuverTimeSec: number;
  readonly ironsStallSec: number;
  readonly totalIronsSec: number;
  readonly excessHeelSec: number;
  readonly maxAbsRollRad: number;
  readonly polarSum: number;
  readonly validPolarCount: number;
  readonly penalties: readonly PenaltyRecord[];
  readonly lastPenaltyTimes: Readonly<Record<string, number>>;
  readonly objectives: readonly MissionObjectiveProgress[];
  readonly progressRatio: number;
  readonly completed: boolean;
  readonly coachingCues: readonly CoachingCue[];
}

function buildObjectives(
  spec: MissionSpec,
  startGateCrossed: boolean,
  finishGateCrossed: boolean,
  roundedMarkIds: readonly string[],
  tackCount: number,
  gybeCount: number,
  elapsedSec: number,
  meanPolarPct: number | null,
): readonly MissionObjectiveProgress[] {
  return spec.objectives.map((obj) => {
    if (obj.id === "start-gate") {
      return { ...obj, completed: startGateCrossed };
    }
    if (obj.id === "finish-gate") {
      return { ...obj, completed: finishGateCrossed };
    }
    if (obj.id.startsWith("mark-")) {
      const markId = obj.id.slice("mark-".length);
      return { ...obj, completed: roundedMarkIds.includes(markId) };
    }
    if (obj.id === "tacks") {
      return {
        ...obj,
        completed: tackCount >= spec.requiredTackCount,
        currentValue: tackCount,
        targetValue: spec.requiredTackCount,
      };
    }
    if (obj.id === "gybes") {
      return {
        ...obj,
        completed: gybeCount >= spec.requiredGybeCount,
        currentValue: gybeCount,
        targetValue: spec.requiredGybeCount,
      };
    }
    if (obj.id === "hold-duration") {
      return {
        ...obj,
        completed: elapsedSec >= spec.requiredHoldDurationSec,
        currentValue: Math.min(spec.requiredHoldDurationSec, Math.floor(elapsedSec)),
        targetValue: spec.requiredHoldDurationSec,
      };
    }
    return {
      ...obj,
      completed: meanPolarPct !== null && meanPolarPct >= spec.targetPolarPct,
      ...(meanPolarPct !== null ? { currentValue: Math.round(meanPolarPct) } : {}),
      targetValue: spec.targetPolarPct,
    };
  });
}

function resolveCourseForMission(spec: MissionSpec, overrideCourse?: CourseSpec): CourseSpec {
  if (overrideCourse) return overrideCourse;
  return spec.coursePresetId === "custom"
    ? getCoursePreset("windward-leeward")
    : getCoursePreset(spec.coursePresetId);
}

export function createMissionRuntime(
  spec: MissionSpec,
  overrideCourse?: CourseSpec,
): MissionRuntimeState {
  const course = resolveCourseForMission(spec, overrideCourse);
  const markTrackers: Record<string, MarkRoundingTracker> = {};
  for (const markId of spec.requiredMarkIds) {
    markTrackers[markId] = createMarkRoundingTracker();
  }
  const objectives = buildObjectives(spec, false, false, [], 0, 0, 0, null);
  return {
    spec,
    course,
    elapsedSec: 0,
    distanceM: 0,
    sampleCount: 0,
    prevPos: null,
    startGateCrossed: !spec.requiresStartGate,
    finishGateCrossed: !spec.requiresFinishGate,
    roundedMarkIds: [],
    markTrackers,
    tackCount: 0,
    gybeCount: 0,
    stableTackSide: 0,
    lastTwaRad: 0,
    lastManeuverTimeSec: -Infinity,
    ironsStallSec: 0,
    totalIronsSec: 0,
    excessHeelSec: 0,
    maxAbsRollRad: 0,
    polarSum: 0,
    validPolarCount: 0,
    penalties: [],
    lastPenaltyTimes: {},
    objectives,
    progressRatio: 0,
    completed: false,
    coachingCues: [],
  };
}

function buildCoachingCues(
  spec: MissionSpec,
  course: CourseSpec,
  frame: CanonicalTelemetryFrame,
  vessel: VesselProfile,
  twaRad: number,
  optimalUpwindTwaRad: number,
  startGateCrossed: boolean,
  roundedMarkIds: readonly string[],
  finishGateCrossed: boolean,
  completed: boolean,
): readonly CoachingCue[] {
  if (completed) {
    return [{ id: "mission-complete", severity: "info", code: "mission-complete" }];
  }

  const cues: CoachingCue[] = [];
  const absTwa = Math.abs(twaRad);
  const absRoll = Math.abs(frame.rollRad);

  if (absTwa < vessel.noGoRad && frame.sogMps < IRONS_MAX_SOG_MPS) {
    cues.push({ id: "in-irons", severity: "alert", code: "in-irons" });
  }

  if (absRoll > spec.maxSafeHeelRad) {
    cues.push({
      id: "excessive-heel",
      severity: "alert",
      code: "excessive-heel",
      value: Math.round(absRoll * RAD_TO_DEG),
    });
    if (frame.trueWindSpeedMps >= 12) {
      cues.push({ id: "consider-reefing", severity: "warn", code: "consider-reefing" });
    }
  }

  const boundaryMargin = distanceToCourseBoundaryM({ x: frame.x, z: frame.z }, course);
  if (boundaryMargin !== null && boundaryMargin < 30) {
    cues.push({
      id: "boundary-warning",
      severity: boundaryMargin < 0 ? "alert" : "warn",
      code: "boundary-warning",
      value: Math.round(Math.max(0, boundaryMargin)),
    });
  }

  if (spec.id === "harbor-approach" && frame.z > 5 && frame.sogMps > 3.0) {
    cues.push({
      id: "harbor-slow-approach",
      severity: "warn",
      code: "harbor-slow-approach",
      value: Number(frame.sogMps.toFixed(1)),
    });
  }

  // Primary navigation guidance cue.
  if (spec.requiresStartGate && !startGateCrossed) {
    cues.push({ id: "nav-start", severity: "info", code: "approach-start-gate" });
  } else if (roundedMarkIds.length < spec.requiredMarkIds.length) {
    cues.push({ id: "nav-mark", severity: "info", code: "round-next-mark" });
  } else if (spec.requiresFinishGate && !finishGateCrossed) {
    cues.push({ id: "nav-finish", severity: "info", code: "head-to-finish" });
  } else if (spec.requiredTackCount > 0) {
    cues.push({ id: "nav-tack", severity: "info", code: "prepare-tack" });
  } else if (spec.requiredGybeCount > 0) {
    cues.push({ id: "nav-gybe", severity: "info", code: "prepare-gybe" });
  }

  // Upwind angle coaching when beating (TWA < 70° and outside irons).
  if (cues.length < 3 && absTwa >= vessel.noGoRad && absTwa < 70 * DEG_TO_RAD) {
    const devDeg = (absTwa - optimalUpwindTwaRad) * RAD_TO_DEG;
    if (devDeg < -6) {
      cues.push({
        id: "pinching",
        severity: "warn",
        code: "pinching-too-high",
        value: Math.round(Math.abs(devDeg)),
      });
    } else if (devDeg > 10) {
      cues.push({
        id: "sail-closer",
        severity: "info",
        code: "sail-closer-to-wind",
        value: Math.round(devDeg),
      });
    }
  }

  return cues.slice(0, 3);
}

/**
 * Pure real-time mission state transition invoked at 10-15 Hz during Training mode
 * or offline during deterministic scorecard replay.
 */
export function stepMissionRuntime(
  runtime: MissionRuntimeState,
  frame: CanonicalTelemetryFrame,
  newCollisions: readonly CollisionEvent[],
  vessel: VesselProfile,
  dtSec: number,
): MissionRuntimeState {
  const safeDt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 1) : 0;
  const { spec, course } = runtime;
  const currPos: Vec2 = { x: frame.x, z: frame.z };
  const prevPos = runtime.prevPos;

  const stepDist = prevPos ? Math.hypot(currPos.x - prevPos.x, currPos.z - prevPos.z) : 0;
  const elapsedSec = runtime.elapsedSec + safeDt;
  const distanceM = runtime.distanceM + stepDist;
  const sampleCount = runtime.sampleCount + 1;

  const polar = computePointPolarMetrics(frame, vessel);
  const polarSum =
    polar.polarEfficiencyPct !== null
      ? runtime.polarSum + polar.polarEfficiencyPct
      : runtime.polarSum;
  const validPolarCount =
    polar.polarEfficiencyPct !== null ? runtime.validPolarCount + 1 : runtime.validPolarCount;

  const absRoll = Math.abs(frame.rollRad);
  const maxAbsRollRad = Math.max(runtime.maxAbsRollRad, absRoll);
  const excessHeelSec =
    absRoll > spec.maxSafeHeelRad ? runtime.excessHeelSec + safeDt : runtime.excessHeelSec;

  // Start gate check (expectedDirSign = +1: port pin left, starboard pin right).
  let startGateCrossed = runtime.startGateCrossed;
  if (!startGateCrossed && prevPos && course.startGate) {
    if (didCrossGate(prevPos, currPos, course.startGate, 1)) {
      startGateCrossed = true;
    }
  }

  // Sequential mark rounding check (only active after start gate is crossed).
  let roundedMarkIds = runtime.roundedMarkIds;
  let markTrackers = runtime.markTrackers;
  if (startGateCrossed && prevPos && roundedMarkIds.length < spec.requiredMarkIds.length) {
    const nextMarkId = spec.requiredMarkIds[roundedMarkIds.length]!;
    const markSpec = course.marks.find((m) => m.id === nextMarkId);
    const prevTracker = markTrackers[nextMarkId];
    if (markSpec && prevTracker) {
      const updated = stepMarkRounding(prevTracker, prevPos, currPos, markSpec);
      if (updated !== prevTracker) {
        markTrackers = { ...markTrackers, [nextMarkId]: updated };
      }
      if (updated.rounded) {
        roundedMarkIds = [...roundedMarkIds, nextMarkId];
      }
    }
  }

  // Finish gate check (armed once start gate & all required marks are rounded).
  let finishGateCrossed = runtime.finishGateCrossed;
  const allMarksDone = roundedMarkIds.length >= spec.requiredMarkIds.length;
  if (!finishGateCrossed && startGateCrossed && allMarksDone && prevPos && course.finishGate) {
    if (didCrossGate(prevPos, currPos, course.finishGate, 1)) {
      finishGateCrossed = true;
    }
  }

  // Live Tack / Gybe hysteresis detection.
  let stableTackSide = runtime.stableTackSide;
  let tackCount = runtime.tackCount;
  let gybeCount = runtime.gybeCount;
  let lastManeuverTimeSec = runtime.lastManeuverTimeSec;
  const absTwa = Math.abs(polar.twaRad);
  const currStableSide: -1 | 0 | 1 =
    absTwa < MANEUVER_HYSTERESIS_RAD || absTwa > Math.PI - MANEUVER_HYSTERESIS_RAD
      ? 0
      : polar.twaRad > 0
        ? 1
        : -1;

  if (currStableSide !== 0) {
    if (stableTackSide === 0) {
      stableTackSide = currStableSide;
    } else if (currStableSide !== stableTackSide) {
      const sumAbs = Math.abs(runtime.lastTwaRad) + absTwa;
      const cooledDown = frame.timestampSec - lastManeuverTimeSec >= MANEUVER_COOLDOWN_SEC;
      if (frame.sogMps > MANEUVER_MIN_SOG_MPS && cooledDown) {
        if (
          sumAbs <= Math.PI &&
          Math.min(Math.abs(runtime.lastTwaRad), absTwa) <= TACK_MAX_ABS_TWA_RAD
        ) {
          tackCount++;
          lastManeuverTimeSec = frame.timestampSec;
        } else if (
          sumAbs > Math.PI &&
          Math.max(Math.abs(runtime.lastTwaRad), absTwa) >= GYBE_MIN_ABS_TWA_RAD
        ) {
          gybeCount++;
          lastManeuverTimeSec = frame.timestampSec;
        }
      }
      stableTackSide = currStableSide;
    }
  }

  // Deduplicated collision penalties & irons-stall (> 8s) penalties.
  let penalties = runtime.penalties;
  let lastPenaltyTimes = runtime.lastPenaltyTimes;

  const appendPenalty = (kind: PenaltyKind, timestampSec: number, targetId?: string) => {
    const key = `${kind}:${targetId ?? ""}`;
    const lastTime = lastPenaltyTimes[key] ?? -Infinity;
    if (timestampSec - lastTime < COLLISION_DEDUP_WINDOW_SEC) return;
    lastPenaltyTimes = { ...lastPenaltyTimes, [key]: timestampSec };
    penalties = [
      ...penalties,
      {
        id: `pen-${penalties.length + 1}`,
        kind,
        points: PENALTY_POINTS[kind],
        timestampSec,
        ...(targetId !== undefined ? { targetId } : {}),
      },
    ];
  };

  for (let i = 0; i < newCollisions.length; i++) {
    const ev = newCollisions[i]!;
    appendPenalty(ev.kind, ev.timestampSec, ev.targetId);
  }

  const inIrons = absTwa < vessel.noGoRad && frame.sogMps < IRONS_MAX_SOG_MPS;
  let ironsStallSec = inIrons ? runtime.ironsStallSec + safeDt : 0;
  const totalIronsSec = inIrons ? runtime.totalIronsSec + safeDt : runtime.totalIronsSec;
  if (ironsStallSec > IRONS_STALL_THRESHOLD_SEC) {
    appendPenalty("irons-stall", frame.timestampSec, "irons");
    // Reset stall timer so another penalty only fires after another full > 8s stall.
    ironsStallSec = 0;
  }

  const meanPolarPct = validPolarCount > 0 ? polarSum / validPolarCount : null;
  const objectives = buildObjectives(
    spec,
    startGateCrossed,
    finishGateCrossed,
    roundedMarkIds,
    tackCount,
    gybeCount,
    elapsedSec,
    meanPolarPct,
  );
  const requiredObjectives = objectives.filter((o) => o.required);
  const completedRequiredCount = requiredObjectives.filter((o) => o.completed).length;
  const progressRatio =
    requiredObjectives.length > 0 ? completedRequiredCount / requiredObjectives.length : 1;
  const completed =
    requiredObjectives.length > 0 && completedRequiredCount === requiredObjectives.length;

  const coachingCues = buildCoachingCues(
    spec,
    course,
    frame,
    vessel,
    polar.twaRad,
    polar.optimalUpwindTwaRad,
    startGateCrossed,
    roundedMarkIds,
    finishGateCrossed,
    completed,
  );

  return {
    spec,
    course,
    elapsedSec,
    distanceM,
    sampleCount,
    prevPos: currPos,
    startGateCrossed,
    finishGateCrossed,
    roundedMarkIds,
    markTrackers,
    tackCount,
    gybeCount,
    stableTackSide,
    lastTwaRad: polar.twaRad,
    lastManeuverTimeSec,
    ironsStallSec,
    totalIronsSec,
    excessHeelSec,
    maxAbsRollRad,
    polarSum,
    validPolarCount,
    penalties,
    lastPenaltyTimes,
    objectives,
    progressRatio,
    completed,
    coachingCues,
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

export function gradeForScore(
  totalScore: number,
  completionStatus: "completed" | "incomplete",
): MissionGrade {
  if (completionStatus === "incomplete") return "Incomplete";
  if (totalScore >= 90) return "S";
  if (totalScore >= 80) return "A";
  if (totalScore >= 70) return "B";
  if (totalScore >= 60) return "C";
  return "D";
}

function replayRuntimeFromFrames(
  spec: MissionSpec,
  frames: readonly CanonicalTelemetryFrame[],
  collisions: readonly CollisionEvent[],
  vessel: VesselProfile,
  overrideCourse?: CourseSpec,
): MissionRuntimeState {
  let state = createMissionRuntime(spec, overrideCourse);
  const sortedCollisions = collisions.slice().sort((a, b) => a.timestampSec - b.timestampSec);
  let colCursor = 0;

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]!;
    const dt = i === 0 ? 0 : Math.max(0, f.timestampSec - frames[i - 1]!.timestampSec);
    const stepCols: CollisionEvent[] = [];
    while (colCursor < sortedCollisions.length) {
      const ev = sortedCollisions[colCursor]!;
      if (i === frames.length - 1 || ev.timestampSec <= f.timestampSec) {
        stepCols.push(ev);
        colCursor++;
      } else {
        break;
      }
    }
    state = stepMissionRuntime(state, f, stepCols, vessel, dt);
  }
  return state;
}

export interface EvaluateMissionOptions {
  readonly id?: string;
  readonly completedAtMs?: number;
  readonly datasetId?: string;
  readonly course?: CourseSpec;
}

/**
 * Deterministically scores a completed or aborted training mission run against §4 & §6.2 rules.
 * - Incomplete objectives or empty/single-frame runs (`frames.length < 2`) ALWAYS return
 *   `completionStatus: "incomplete"`, `grade: "Incomplete"`, and `totalScore <= 59.9`.
 */
export function evaluateMissionRun(
  spec: MissionSpec,
  frames: readonly CanonicalTelemetryFrame[],
  collisions: readonly CollisionEvent[],
  runtimeState: MissionRuntimeState | null,
  vessel: VesselProfile,
  options?: EvaluateMissionOptions,
): MissionScorecard {
  const resolvedRuntime =
    runtimeState ?? replayRuntimeFromFrames(spec, frames, collisions, vessel, options?.course);
  const course = options?.course ?? resolvedRuntime.course;

  const tempDataset: TelemetryDataset = {
    meta: {
      id: options?.datasetId ?? `mission-${spec.id}`,
      name: spec.id,
      source: "recorded",
      durationSec:
        frames.length >= 2
          ? Math.max(0, frames[frames.length - 1]!.timestampSec - frames[0]!.timestampSec)
          : 0,
      frameCount: frames.length,
      originGeo: null,
    },
    fieldProvenance: createDefaultFieldProvenance("measured"),
    frames,
  };
  const analytics = computeVoyageAnalytics(tempDataset, vessel);
  const { summary } = analytics;

  const hasEnoughFrames = frames.length >= 2;
  const requiredObjectives = resolvedRuntime.objectives.filter((o) => o.required);
  const allRequiredComplete =
    hasEnoughFrames &&
    requiredObjectives.length > 0 &&
    requiredObjectives.every((o) => o.completed);
  const completionStatus: "completed" | "incomplete" = allRequiredComplete
    ? "completed"
    : "incomplete";

  const completionScore = hasEnoughFrames ? resolvedRuntime.progressRatio * 100 : 0;
  const polarScore =
    hasEnoughFrames && summary.meanPolarEfficiencyPct !== null
      ? clamp((summary.meanPolarEfficiencyPct / spec.targetPolarPct) * 100, 0, 100)
      : 0;

  const durationSec = hasEnoughFrames ? summary.durationSec : 0;
  const pacingScore =
    hasEnoughFrames && durationSec > 0
      ? clamp(
          100 - Math.max(0, (durationSec - spec.targetDurationSec) / spec.targetDurationSec) * 60,
          30,
          100,
        )
      : 0;
  const vmgTacticsScore = hasEnoughFrames ? 0.55 * polarScore + 0.45 * pacingScore : 0;

  const denomSec = Math.max(1, resolvedRuntime.elapsedSec, durationSec);
  const excessHeelRatio = resolvedRuntime.excessHeelSec / denomSec;
  const ironsRatio = resolvedRuntime.totalIronsSec / denomSec;
  const safetyScore = hasEnoughFrames
    ? clamp(100 - excessHeelRatio * 80 - ironsRatio * 60, 0, 100)
    : 0;

  let maneuverScore: number;
  if (!hasEnoughFrames) {
    maneuverScore = 0;
  } else if (summary.meanManeuverLossPct !== null) {
    // 100 at <= 15% speed loss, scaling linearly down to 40 at >= 60% loss.
    maneuverScore = clamp(100 - Math.max(0, summary.meanManeuverLossPct - 15) * (60 / 45), 40, 100);
  } else if (spec.requiredTackCount > 0 || spec.requiredGybeCount > 0) {
    maneuverScore = completionScore;
  } else {
    maneuverScore = safetyScore;
  }

  const rawDimensions: readonly {
    id: string;
    labelKey: string;
    weightPct: number;
    score: number;
  }[] = [
    {
      id: "course-completion",
      labelKey: "scorecard.dim.courseCompletion",
      weightPct: 35,
      score: completionScore,
    },
    {
      id: "polar-efficiency",
      labelKey: "scorecard.dim.polarEfficiency",
      weightPct: 25,
      score: polarScore,
    },
    {
      id: "vmg-tactics",
      labelKey: "scorecard.dim.vmgTactics",
      weightPct: 15,
      score: vmgTacticsScore,
    },
    {
      id: "safety-trim",
      labelKey: "scorecard.dim.safetyTrim",
      weightPct: 15,
      score: safetyScore,
    },
    {
      id: "maneuver-quality",
      labelKey: "scorecard.dim.maneuverQuality",
      weightPct: 10,
      score: maneuverScore,
    },
  ];

  const dimensions: readonly MissionScoreDimension[] = rawDimensions.map((d) => ({
    id: d.id,
    labelKey: d.labelKey,
    weightPct: d.weightPct,
    score: round1(d.score),
    weightedPoints: round1((d.score * d.weightPct) / 100),
  }));

  const baseScore = round1(
    rawDimensions.reduce((sum, d) => sum + (d.score * d.weightPct) / 100, 0),
  );

  // Merge any extra collisions not already covered by runtimeState using the same 2.5s dedup window.
  let penalties: PenaltyRecord[] = [...resolvedRuntime.penalties];
  if (runtimeState !== null && collisions.length > 0) {
    const sortedCollisions = collisions.slice().sort((a, b) => a.timestampSec - b.timestampSec);
    for (const ev of sortedCollisions) {
      const isDuplicate = penalties.some(
        (existing) =>
          existing.kind === ev.kind &&
          (existing.targetId ?? "") === ev.targetId &&
          Math.abs(ev.timestampSec - existing.timestampSec) < COLLISION_DEDUP_WINDOW_SEC,
      );
      if (!isDuplicate) {
        penalties.push({
          id: `pen-${penalties.length + 1}`,
          kind: ev.kind,
          points: PENALTY_POINTS[ev.kind],
          timestampSec: ev.timestampSec,
          targetId: ev.targetId,
        });
      }
    }
  }

  const totalPenaltyPoints = penalties.reduce((sum, p) => sum + p.points, 0);
  const unclampedNet = hasEnoughFrames ? clamp(baseScore - totalPenaltyPoints, 0, 100) : 0;
  const totalScore = round1(
    completionStatus === "incomplete" ? Math.min(INCOMPLETE_MAX_SCORE, unclampedNet) : unclampedNet,
  );
  const grade = gradeForScore(totalScore, completionStatus);

  return {
    id: options?.id ?? `scorecard-${spec.id}-${options?.completedAtMs ?? 0}`,
    missionId: spec.id,
    vesselProfileId: vessel.id,
    courseId: course.id,
    completedAtMs: options?.completedAtMs ?? Date.now(),
    durationSec,
    distanceM: hasEnoughFrames ? summary.distanceM : 0,
    completionStatus,
    totalScore,
    grade,
    baseScore,
    totalPenaltyPoints,
    meanPolarEfficiencyPct: summary.meanPolarEfficiencyPct,
    validPolarRatio: summary.validPolarRatio,
    maxAbsRollRad: Math.max(summary.maxAbsRollRad, resolvedRuntime.maxAbsRollRad),
    dimensions,
    penalties,
    objectives: resolvedRuntime.objectives,
    ...(options?.datasetId !== undefined ? { datasetId: options.datasetId } : {}),
  };
}
