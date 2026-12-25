import {
  createDefaultFieldProvenance,
  type CanonicalTelemetryFrame,
  type CollisionEvent,
  type CourseSpec,
  type MissionGrade,
  type MissionScoreDimension,
  type MissionScorecard,
  type MissionSpec,
  type PenaltyRecord,
  type ScorecardDimensionKey,
  type TelemetryDataset,
  type VesselProfile,
} from "@/contracts";
import { computeVoyageAnalytics } from "../analytics";
import { clamp, round1 } from "../math";
import { COLLISION_DEDUP_WINDOW_SEC, INCOMPLETE_MAX_SCORE, PENALTY_POINTS } from "./missions";
import { createMissionRuntime, stepMissionRuntime, type MissionRuntimeState } from "./runtime";

function gradeForScore(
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
    labelKey: ScorecardDimensionKey;
    weightPct: number;
    score: number;
  }[] = [
    {
      id: "course-completion",
      labelKey: "courseCompletion",
      weightPct: 35,
      score: completionScore,
    },
    {
      id: "polar-efficiency",
      labelKey: "polarEfficiency",
      weightPct: 25,
      score: polarScore,
    },
    {
      id: "vmg-tactics",
      labelKey: "vmgTactics",
      weightPct: 15,
      score: vmgTacticsScore,
    },
    {
      id: "safety-trim",
      labelKey: "safetyTrim",
      weightPct: 15,
      score: safetyScore,
    },
    {
      id: "maneuver-quality",
      labelKey: "maneuverQuality",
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
