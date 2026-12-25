import type { CollisionKind, CoursePresetId } from "./course";
import type { MissionObjectiveKey, ScorecardDimensionKey } from "./i18n";
import type {
  SailboatPoseSnapshot,
  SeaStateParams,
  VesselProfileId,
  WindParams,
} from "./simulation";

export type MissionId =
  | "tack-drill"
  | "gybe-trim"
  | "windward-leeward"
  | "heavy-weather"
  | "harbor-approach";

export type MissionDifficulty = "beginner" | "intermediate" | "advanced";

export type CoachingCueSeverity = "info" | "warn" | "alert";

export type CoachingCueCode =
  | "sail-closer-to-wind"
  | "pinching-too-high"
  | "in-irons"
  | "trim-ease-sails"
  | "trim-sheet-in"
  | "excessive-heel"
  | "consider-reefing"
  | "prepare-tack"
  | "prepare-gybe"
  | "approach-start-gate"
  | "round-next-mark"
  | "head-to-finish"
  | "harbor-slow-approach"
  | "boundary-warning"
  | "mission-complete";

export interface CoachingCue {
  readonly id: string;
  readonly severity: CoachingCueSeverity;
  readonly code: CoachingCueCode;
  /** Optional SI angle readout in radians (e.g. heel angle or upwind angle deviation). */
  readonly angleRad?: number;
  /** Optional SI distance readout in metres (e.g. boundary margin). */
  readonly distanceM?: number;
  /** Optional SI speed readout in m/s (e.g. harbor approach speed). */
  readonly speedMps?: number;
}

export type PenaltyKind = CollisionKind | "irons-stall";

export interface PenaltyRecord {
  readonly id: string;
  readonly kind: PenaltyKind;
  readonly points: number;
  readonly timestampSec: number;
  readonly targetId?: string;
}

export type MissionRunStatus = "idle" | "running" | "completed" | "incomplete";
export type MissionGrade = "S" | "A" | "B" | "C" | "D" | "Incomplete";

export interface MissionObjectiveSpec {
  readonly id: string;
  readonly labelKey: MissionObjectiveKey;
  readonly required: boolean;
}

export interface MissionObjectiveProgress {
  readonly id: string;
  readonly labelKey: MissionObjectiveKey;
  readonly required: boolean;
  readonly completed: boolean;
  readonly currentValue?: number;
  readonly targetValue?: number;
}

export interface MissionScoreDimension {
  readonly id: string;
  readonly labelKey: ScorecardDimensionKey;
  readonly weightPct: number;
  /** Raw dimension score in [0, 100]. */
  readonly score: number;
  /** Weighted points contributed before penalties. */
  readonly weightedPoints: number;
}

export interface MissionSpec {
  readonly id: MissionId;
  readonly difficulty: MissionDifficulty;
  readonly coursePresetId: CoursePresetId;
  readonly vesselProfileId: VesselProfileId;
  readonly wind: WindParams;
  readonly seaState: SeaStateParams;
  readonly startPose: SailboatPoseSnapshot;
  readonly targetDurationSec: number;
  readonly targetPolarPct: number;
  readonly maxSafeHeelRad: number;
  readonly objectives: readonly MissionObjectiveSpec[];
  readonly requiredMarkIds: readonly string[];
  readonly requiresStartGate: boolean;
  readonly requiresFinishGate: boolean;
  readonly requiredTackCount: number;
  readonly requiredGybeCount: number;
  readonly requiredHoldDurationSec: number;
}

export interface MissionScorecard {
  readonly id: string;
  readonly missionId: MissionId;
  readonly vesselProfileId: VesselProfileId;
  readonly courseId: string;
  readonly completedAtMs: number;
  readonly durationSec: number;
  readonly distanceM: number;
  readonly completionStatus: "completed" | "incomplete";
  /** Clamped [0, 100] rounded to 1 decimal place (capped <= 59.9 when incomplete). */
  readonly totalScore: number;
  readonly grade: MissionGrade;
  readonly baseScore: number;
  readonly totalPenaltyPoints: number;
  readonly meanPolarEfficiencyPct: number | null;
  readonly validPolarRatio: number;
  readonly maxAbsRollRad: number;
  readonly dimensions: readonly MissionScoreDimension[];
  readonly penalties: readonly PenaltyRecord[];
  readonly objectives: readonly MissionObjectiveProgress[];
  /** Optional linked dataset ID in the Voyage Library for Replay debriefing. */
  readonly datasetId?: string;
}

export interface StoredScorecardRecord {
  readonly id: string;
  readonly missionId: MissionId;
  readonly completedAtMs: number;
  readonly totalScore: number;
  readonly grade: MissionGrade;
  readonly scorecard: MissionScorecard;
}
