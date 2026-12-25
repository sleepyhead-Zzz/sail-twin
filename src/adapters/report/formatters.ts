import {
  METERS_PER_NM,
  MPS_TO_KMH,
  MPS_TO_KNOTS,
  type AppLocale,
  type CourseSpec,
  type MissionScorecard,
  type ReportLocalizer,
  type SpeedUnit,
} from "@/contracts";

export interface ExportScorecardHtmlOptions {
  readonly course?: CourseSpec | null;
  readonly missionTitle?: string;
  readonly speedUnit?: SpeedUnit;
}

export interface ScorecardExportPayload {
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly scorecard: MissionScorecard;
}

/** Escapes text for safe embedding inside HTML elements and quoted attributes. */
export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

export function formatDistance(meters: number, localizer: ReportLocalizer): string {
  const { units } = localizer;
  if (!Number.isFinite(meters) || meters <= 0) return `0 ${units.distanceM}`;
  const nm = meters / METERS_PER_NM;
  return meters >= 1000
    ? `${meters.toFixed(0)} ${units.distanceM} (${nm.toFixed(2)} ${units.distanceNm})`
    : `${meters.toFixed(1)} ${units.distanceM}`;
}

export function convertSpeed(mps: number, speedUnit: SpeedUnit): number {
  switch (speedUnit) {
    case "knots":
      return mps * MPS_TO_KNOTS;
    case "mps":
      return mps;
    case "kmh":
      return mps * MPS_TO_KMH;
  }
}

export function formatSpeed(mps: number, speedUnit: SpeedUnit, localizer: ReportLocalizer): string {
  if (!Number.isFinite(mps)) return "—";
  const unit = localizer.units.speed[speedUnit];
  return `${convertSpeed(mps, speedUnit).toFixed(1)} ${unit}`;
}

export function formatCompletedAtUtc(completedAtMs: number, locale: AppLocale): string {
  const formatted = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(completedAtMs));
  return `${formatted} UTC`;
}

export function gradeAccentColor(grade: MissionScorecard["grade"]): string {
  switch (grade) {
    case "S":
      return "#0ea5e9";
    case "A":
      return "#10b981";
    case "B":
      return "#22c55e";
    case "C":
      return "#f59e0b";
    case "D":
      return "#f97316";
    case "Incomplete":
      return "#ef4444";
  }
}
