import type { CourseMarkSpec, CourseSpec } from "./course";
import type { SpeedUnit, VesselProfileId } from "./simulation";
import type { TelemetryDatasetMeta } from "./telemetry";
import type { MissionGrade, MissionId, PenaltyKind } from "./training";

export type AppLocale = "zh-CN" | "en";

export function normalizeLocale(locale?: string | null): AppLocale {
  return locale?.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export type BuiltInCourseId =
  | "open-water-default"
  | "course-windward-leeward"
  | "course-triangle-regatta"
  | "course-nearshore-harbor";

export type BuiltInMarkId =
  | "mark-windward"
  | "mark-wing"
  | "wl-start-port"
  | "wl-start-stbd"
  | "wl-windward"
  | "wl-leeward"
  | "tri-start-port"
  | "tri-start-stbd"
  | "tri-windward"
  | "tri-wing"
  | "tri-leeward"
  | "harbor-outer-mark"
  | "harbor-channel-port"
  | "harbor-channel-stbd"
  | "harbor-basin-mark";

export type BuiltInObstacleId =
  | "bw-west"
  | "bw-east"
  | "bw-west-arm"
  | "bw-east-arm"
  | "dock-main"
  | "dock-finger-west"
  | "dock-finger-east"
  | "post-entrance-port"
  | "post-entrance-stbd";

export type BuiltInDatasetKey =
  | "builtin"
  | "demo-rival-2027"
  | "coach-tack-drill"
  | "coach-gybe-trim"
  | "coach-windward-leeward"
  | "coach-heavy-weather"
  | "coach-harbor-approach";

export type MissionObjectiveKey =
  | "completeTacks"
  | "completeGybes"
  | "maintainPace"
  | "crossStartGate"
  | "roundWindward"
  | "roundLeeward"
  | "crossFinishGate"
  | "heavyWeatherControl"
  | "enterHarborChannel"
  | "roundBasinMark"
  | "approachBerthGate";

export type ScorecardDimensionKey =
  | "courseCompletion"
  | "polarEfficiency"
  | "vmgTactics"
  | "safetyTrim"
  | "maneuverQuality";

export interface SharedAutoNamePrefixes {
  readonly recorded: string;
  readonly live: string;
}

export interface SharedUnitLabels {
  readonly speed: Readonly<Record<SpeedUnit, string>>;
  readonly distanceNm: string;
  readonly distanceM: string;
  readonly seconds: string;
  readonly frames: string;
  readonly magSuffix: string;
  readonly cardinals: {
    readonly N: string;
    readonly E: string;
    readonly S: string;
    readonly W: string;
  };
  readonly colon: string;
}

export interface SharedReportStrings {
  readonly titlePrefix: string;
  readonly subtitle: string;
  readonly completed: string;
  readonly incomplete: string;
  readonly baseScore: string;
  readonly penaltiesDeducted: string;
  readonly vessel: string;
  readonly course: string;
  readonly track: string;
  readonly completedAt: string;
  readonly kpiSection: string;
  readonly duration: string;
  readonly distance: string;
  readonly meanSog: string;
  readonly maxSog: string;
  readonly meanPolar: string;
  readonly polarCoverage: string;
  readonly maxHeel: string;
  readonly maneuversCount: string;
  readonly dimensionsSection: string;
  readonly objectivesSection: string;
  readonly trackSection: string;
  readonly polarSection: string;
  readonly maneuversSection: string;
  readonly penaltiesSection: string;
  readonly noTrackData: string;
  readonly noPolarData: string;
  readonly noManeuvers: string;
  readonly noPenalties: string;
  readonly colTime: string;
  readonly colKind: string;
  readonly colTransition: string;
  readonly colPreSpeed: string;
  readonly colMinSpeed: string;
  readonly colLoss: string;
  readonly colRecovery: string;
  readonly colTarget: string;
  readonly colPoints: string;
  readonly tack: string;
  readonly gybe: string;
  readonly port: string;
  readonly starboard: string;
  readonly pending: string;
  readonly pass: string;
  readonly miss: string;
  readonly required: string;
  readonly optional: string;
  readonly footerNote: string;
  readonly boundaryTargetTemplate: string;
  readonly noGoTargetLabel: string;
  readonly twsLabel: string;
}

/** Pure localization port injected from `src/ui/i18n/` into `src/adapters/reportExporter.ts`. */
export interface ReportLocalizer {
  readonly locale: AppLocale;
  readonly strings: SharedReportStrings;
  readonly units: SharedUnitLabels;
  resolveVesselName(vesselId: VesselProfileId): string;
  resolveMissionTitle(missionId: MissionId): string;
  resolveCourseName(course: Pick<CourseSpec, "id" | "name">): string;
  resolveCourseNameById(courseId: string, fallback?: string): string;
  resolveDatasetDisplayName(
    meta: Pick<TelemetryDatasetMeta, "id" | "name" | "source" | "autoName">,
  ): string;
  resolveGradeLabel(grade: MissionGrade): string;
  resolveDimensionLabel(key: ScorecardDimensionKey | string): string;
  resolveObjectiveLabel(key: MissionObjectiveKey | string): string;
  resolvePenaltyLabel(kind: PenaltyKind): string;
  resolveCollisionTargetLabel(
    kind: PenaltyKind,
    targetId: string,
    course?: Pick<CourseSpec, "id" | "name" | "marks" | "obstacles"> | null,
  ): string;
  resolveMarkLabel(mark: Pick<CourseMarkSpec, "id" | "label">): string;
  formatSeconds(sec: number, fractionDigits?: number): string;
  formatDuration(sec: number): string;
}
