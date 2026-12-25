import { normalizeLocale, type ReportLocalizer } from "@/contracts";
import {
  SHARED_DIMENSION_LABELS,
  SHARED_MINUTE_LABELS,
  SHARED_MISSION_TITLES,
  SHARED_OBJECTIVE_LABELS,
  SHARED_PENALTY_LABELS,
  SHARED_REPORT_STRINGS,
  SHARED_UNIT_LABELS,
  resolveCollisionTargetLabel,
  resolveCourseName,
  resolveCourseNameById,
  resolveDatasetDisplayName,
  resolveGradeLabel,
  resolveMarkLabel,
  resolveVesselName,
} from "./sharedLabels";

/** Builds a concrete `ReportLocalizer` for `exportScorecardHtml` backed by UI shared labels. */
export function createReportLocalizer(locale?: string | null): ReportLocalizer {
  const loc = normalizeLocale(locale);
  const strings = SHARED_REPORT_STRINGS[loc];
  const units = SHARED_UNIT_LABELS[loc];
  const dims = SHARED_DIMENSION_LABELS[loc];
  const objs = SHARED_OBJECTIVE_LABELS[loc];
  const spacedUnit = loc === "zh-CN";
  const minuteUnit = SHARED_MINUTE_LABELS[loc];

  return {
    locale: loc,
    strings,
    units,
    resolveVesselName: (vesselId) => resolveVesselName(vesselId, loc),
    resolveMissionTitle: (missionId) => SHARED_MISSION_TITLES[loc][missionId] ?? missionId,
    resolveCourseName: (course) => resolveCourseName(course, loc),
    resolveCourseNameById: (courseId, fallback) => resolveCourseNameById(courseId, loc, fallback),
    resolveDatasetDisplayName: (meta) => resolveDatasetDisplayName(meta, loc),
    resolveGradeLabel: (grade) => resolveGradeLabel(grade, loc),
    resolveDimensionLabel: (key) => dims[key],
    resolveObjectiveLabel: (key) => objs[key],
    resolvePenaltyLabel: (kind) => SHARED_PENALTY_LABELS[loc][kind] ?? kind,
    resolveCollisionTargetLabel: (kind, targetId, course) =>
      resolveCollisionTargetLabel(kind, targetId, course, loc),
    resolveMarkLabel: (mark) => resolveMarkLabel(mark, loc),
    formatSeconds: (sec, fractionDigits = 1) => {
      const unit = units.seconds;
      if (!Number.isFinite(sec) || sec <= 0) {
        return spacedUnit ? `0 ${unit}` : `0${unit}`;
      }
      const formatted = sec.toFixed(fractionDigits);
      return spacedUnit ? `${formatted} ${unit}` : `${formatted}${unit}`;
    },
    formatDuration: (sec) => {
      const unit = units.seconds;
      if (!Number.isFinite(sec) || sec <= 0) {
        return spacedUnit ? `0 ${unit}` : `0${unit}`;
      }
      const total = Math.round(sec);
      const mins = Math.floor(total / 60);
      const rem = total % 60;
      if (mins === 0) {
        return spacedUnit ? `${rem} ${unit}` : `${rem}${unit}`;
      }
      const remPadded = String(rem).padStart(2, "0");
      return spacedUnit
        ? `${mins} ${minuteUnit} ${remPadded} ${unit}`
        : `${mins}${minuteUnit} ${remPadded}${unit}`;
    },
  };
}
