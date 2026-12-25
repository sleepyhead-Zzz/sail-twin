import {
  RAD_TO_DEG,
  type MissionScorecard,
  type ReportLocalizer,
  type SpeedUnit,
  type TelemetryDataset,
} from "@/contracts";
import type { VoyageAnalytics } from "@/domain";
import {
  formatCompletedAtUtc,
  formatSpeed,
  gradeAccentColor,
  type ExportScorecardHtmlOptions,
  type ScorecardExportPayload,
} from "./formatters";
import { renderScorecardDocument } from "./htmlTemplate";
import { renderPolarSvg, renderTrackSvg } from "./svgPlots";

export {
  escapeHtml,
  type ExportScorecardHtmlOptions,
  type ScorecardExportPayload,
} from "./formatters";

/**
 * Generates a completely self-contained, offline, printable HTML5 assessment report with inline
 * CSS (`@media print` A4 rules), inline SVG 2D track & polar envelope plots, KPI cards,
 * dimension breakdown bars, and maneuver/penalty tables. Contains zero external URLs or scripts.
 */
export function exportScorecardHtml(
  scorecard: MissionScorecard,
  dataset: TelemetryDataset | null,
  analytics: VoyageAnalytics | null,
  localizer: ReportLocalizer,
  options: ExportScorecardHtmlOptions = {},
): string {
  const speedUnit: SpeedUnit = options.speedUnit ?? "knots";
  const s = localizer.strings;

  const vesselName = localizer.resolveVesselName(scorecard.vesselProfileId);
  const missionTitle = options.missionTitle ?? localizer.resolveMissionTitle(scorecard.missionId);
  const courseName = options.course
    ? localizer.resolveCourseName(options.course)
    : localizer.resolveCourseNameById(scorecard.courseId);
  const trackName = dataset ? localizer.resolveDatasetDisplayName(dataset.meta) : "—";
  const completedAtText = formatCompletedAtUtc(scorecard.completedAtMs, localizer.locale);
  const accent = gradeAccentColor(scorecard.grade);
  const gradeLabel = localizer.resolveGradeLabel(scorecard.grade);
  const statusLabel = scorecard.completionStatus === "completed" ? s.completed : s.incomplete;

  const meanSog =
    analytics?.summary.empty === false
      ? formatSpeed(analytics.summary.meanSogMps, speedUnit, localizer)
      : "—";
  const maxSog =
    analytics?.summary.empty === false
      ? formatSpeed(analytics.summary.maxSogMps, speedUnit, localizer)
      : "—";
  const meanPolar =
    scorecard.meanPolarEfficiencyPct !== null
      ? `${scorecard.meanPolarEfficiencyPct.toFixed(1)}%`
      : "—";
  const polarCoverage = `${(scorecard.validPolarRatio * 100).toFixed(0)}%`;
  const maxHeel = `${(scorecard.maxAbsRollRad * RAD_TO_DEG).toFixed(1)}°`;
  const maneuversCount = analytics
    ? `${analytics.summary.tackCount} / ${analytics.summary.gybeCount}`
    : "0 / 0";

  const trackSvg = renderTrackSvg(dataset, analytics, options.course, localizer);
  const polarSvg = renderPolarSvg(scorecard, analytics, localizer, speedUnit);

  return renderScorecardDocument({
    localizer,
    scorecard,
    missionTitle,
    vesselName,
    courseName,
    trackName,
    completedAtText,
    accent,
    gradeLabel,
    statusLabel,
    meanSog,
    maxSog,
    meanPolar,
    polarCoverage,
    maxHeel,
    maneuversCount,
    trackSvg,
    polarSvg,
    analytics,
    course: options.course,
    speedUnit,
  });
}

/** Exports a `MissionScorecard` as a versioned JSON document with finite-number validation. */
export function exportScorecardJson(scorecard: MissionScorecard): string {
  const payload: ScorecardExportPayload = {
    schemaVersion: 1,
    exportedAt: new Date(scorecard.completedAtMs).toISOString(),
    scorecard,
  };
  return JSON.stringify(
    payload,
    (key, value: unknown) => {
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new Error(`Nonfinite scorecard value at ${key}`);
      }
      return value;
    },
    2,
  );
}
