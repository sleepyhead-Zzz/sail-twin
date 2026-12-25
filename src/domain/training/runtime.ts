import {
  DEG_TO_RAD,
  type CanonicalTelemetryFrame,
  type CoachingCue,
  type CollisionEvent,
  type CourseSpec,
  type MissionObjectiveProgress,
  type MissionSpec,
  type PenaltyKind,
  type PenaltyRecord,
  type Vec2,
  type VesselProfile,
} from "@/contracts";
import {
  computePointPolarMetrics,
  createLiveManeuverDetectorState,
  stepLiveManeuverDetector,
  type LiveManeuverDetectorState,
} from "../analytics";
import {
  createMarkRoundingTracker,
  didCrossGate,
  distanceToCourseBoundaryM,
  getCoursePreset,
  stepMarkRounding,
  type MarkRoundingTracker,
} from "../course";
import {
  COLLISION_DEDUP_WINDOW_SEC,
  IRONS_MAX_SOG_MPS,
  IRONS_STALL_THRESHOLD_SEC,
  PENALTY_POINTS,
} from "./missions";

const UPWIND_COACH_MAX_TWA_RAD = 70 * DEG_TO_RAD;
const PINCHING_THRESHOLD_RAD = -6 * DEG_TO_RAD;
const SAIL_CLOSER_THRESHOLD_RAD = 10 * DEG_TO_RAD;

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
  readonly maneuverDetector: LiveManeuverDetectorState;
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
    maneuverDetector: createLiveManeuverDetectorState(),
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
      angleRad: absRoll,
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
      distanceM: Math.max(0, boundaryMargin),
    });
  }

  if (spec.id === "harbor-approach" && frame.z > 5 && frame.sogMps > 3.0) {
    cues.push({
      id: "harbor-slow-approach",
      severity: "warn",
      code: "harbor-slow-approach",
      speedMps: frame.sogMps,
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
  if (cues.length < 3 && absTwa >= vessel.noGoRad && absTwa < UPWIND_COACH_MAX_TWA_RAD) {
    const devRad = absTwa - optimalUpwindTwaRad;
    if (devRad < PINCHING_THRESHOLD_RAD) {
      cues.push({
        id: "pinching",
        severity: "warn",
        code: "pinching-too-high",
        angleRad: Math.abs(devRad),
      });
    } else if (devRad > SAIL_CLOSER_THRESHOLD_RAD) {
      cues.push({
        id: "sail-closer",
        severity: "info",
        code: "sail-closer-to-wind",
        angleRad: devRad,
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
  const safeDt = dtSec > 0 ? Math.min(dtSec, 1) : 0;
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

  // Live Tack / Gybe hysteresis detection via shared analytics maneuver detector.
  const maneuverStep = stepLiveManeuverDetector(
    runtime.maneuverDetector,
    polar.twaRad,
    frame.sogMps,
    frame.timestampSec,
  );
  const tackCount = runtime.tackCount + (maneuverStep.maneuver === "tack" ? 1 : 0);
  const gybeCount = runtime.gybeCount + (maneuverStep.maneuver === "gybe" ? 1 : 0);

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

  const absTwa = Math.abs(polar.twaRad);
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
    maneuverDetector: maneuverStep.state,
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
