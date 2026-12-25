import {
  normalizeLocale,
  type AppLocale,
  type BuiltInCourseId,
  type BuiltInDatasetKey,
  type BuiltInMarkId,
  type BuiltInObstacleId,
  type CourseMarkSpec,
  type CoursePresetId,
  type CourseSpec,
  type HarborObstacleSpec,
  type MissionGrade,
  type PenaltyKind,
  type TelemetryDatasetMeta,
  type VesselProfileId,
} from "@/contracts";
import { SHARED_LABELS_EN, type SharedLocaleBundle } from "./sharedLabelsEn";
import { SHARED_LABELS_ZH } from "./sharedLabelsZh";

function byLocale<K extends keyof SharedLocaleBundle>(
  key: K,
): Readonly<Record<AppLocale, SharedLocaleBundle[K]>> {
  return { en: SHARED_LABELS_EN[key], "zh-CN": SHARED_LABELS_ZH[key] };
}

export const SHARED_VESSEL_LABELS = byLocale("vessels");
export const SHARED_COURSE_PRESET_NAMES = byLocale("coursePresetNames");
export const SHARED_COURSE_NAMES = byLocale("courseNames");
export const SHARED_MARK_LABELS = byLocale("markLabels");
export const SHARED_OBSTACLE_LABELS = byLocale("obstacleLabels");
export const SHARED_DATASET_LABELS = byLocale("datasetLabels");
export const SHARED_AUTO_NAME_PREFIXES = byLocale("autoNamePrefixes");
export const SHARED_MISSION_TITLES = byLocale("missionTitles");
export const SHARED_MISSION_DESCS = byLocale("missionDescs");
export const SHARED_MISSION_DIFFICULTY = byLocale("missionDifficulty");
export const SHARED_OBJECTIVE_LABELS = byLocale("objectiveLabels");
export const SHARED_DIMENSION_LABELS = byLocale("dimensionLabels");
export const SHARED_PENALTY_LABELS = byLocale("penaltyLabels");
export const SHARED_COLLISION_KIND_LABELS = byLocale("collisionKindLabels");
export const SHARED_GRADE_LABELS = byLocale("gradeLabels");
export const SHARED_MINUTE_LABELS = byLocale("minuteLabel");
export const SHARED_UNIT_LABELS = byLocale("units");
export const SHARED_REPORT_STRINGS = byLocale("reportStrings");

const BUILTIN_COURSE_DEFAULT_NAMES: Readonly<Record<BuiltInCourseId, string>> = {
  "open-water-default": "Open Water Course",
  "course-windward-leeward": "Windward-Leeward Course",
  "course-triangle-regatta": "Olympic Triangle Regatta",
  "course-nearshore-harbor": "Nearshore Training Harbor",
};

function isBuiltInCourseId(id: string): id is BuiltInCourseId {
  return Object.prototype.hasOwnProperty.call(SHARED_COURSE_NAMES.en, id);
}

function isCoursePresetId(id: string): id is CoursePresetId {
  return Object.prototype.hasOwnProperty.call(SHARED_COURSE_PRESET_NAMES.en, id);
}

function isBuiltInMarkId(id: string): id is BuiltInMarkId {
  return Object.prototype.hasOwnProperty.call(SHARED_MARK_LABELS.en, id);
}

function isBuiltInObstacleId(id: string): id is BuiltInObstacleId {
  return Object.prototype.hasOwnProperty.call(SHARED_OBSTACLE_LABELS.en, id);
}

function isBuiltInDatasetKey(id: string): id is BuiltInDatasetKey {
  return Object.prototype.hasOwnProperty.call(SHARED_DATASET_LABELS.en, id);
}

export function resolveVesselName(id: VesselProfileId, locale?: string): string {
  return SHARED_VESSEL_LABELS[normalizeLocale(locale)][id];
}

export function resolveCourseNameById(
  courseId: string,
  locale?: string,
  fallback?: string,
): string {
  const loc = normalizeLocale(locale);
  if (isBuiltInCourseId(courseId)) return SHARED_COURSE_NAMES[loc][courseId];
  if (isCoursePresetId(courseId)) return SHARED_COURSE_PRESET_NAMES[loc][courseId];
  return fallback ?? courseId;
}

export function resolveCourseName(
  course: Pick<CourseSpec, "id" | "name">,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);
  if (isBuiltInCourseId(course.id)) {
    if (
      !course.name ||
      course.name === BUILTIN_COURSE_DEFAULT_NAMES[course.id] ||
      course.name === SHARED_COURSE_NAMES.en[course.id] ||
      course.name === SHARED_COURSE_NAMES["zh-CN"][course.id]
    ) {
      return SHARED_COURSE_NAMES[loc][course.id];
    }
    return course.name;
  }
  return course.name || course.id;
}

export function resolveMarkLabel(
  mark: Pick<CourseMarkSpec, "id" | "label">,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);
  if (isBuiltInMarkId(mark.id)) {
    if (
      !mark.label ||
      mark.label === SHARED_MARK_LABELS.en[mark.id] ||
      mark.label === SHARED_MARK_LABELS["zh-CN"][mark.id]
    ) {
      return SHARED_MARK_LABELS[loc][mark.id];
    }
    return mark.label;
  }
  return mark.label || mark.id;
}

export function resolveObstacleLabel(
  obstacle: Pick<HarborObstacleSpec, "id" | "label">,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);
  if (isBuiltInObstacleId(obstacle.id)) {
    if (
      !obstacle.label ||
      obstacle.label === SHARED_OBSTACLE_LABELS.en[obstacle.id] ||
      obstacle.label === SHARED_OBSTACLE_LABELS["zh-CN"][obstacle.id]
    ) {
      return SHARED_OBSTACLE_LABELS[loc][obstacle.id];
    }
    return obstacle.label;
  }
  return obstacle.label || obstacle.id;
}

export function resolveCollisionTargetLabel(
  kind: PenaltyKind,
  targetId: string,
  course: Pick<CourseSpec, "id" | "name" | "marks" | "obstacles"> | null | undefined,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);

  if (kind === "irons-stall" || targetId === "irons") {
    return SHARED_REPORT_STRINGS[loc].noGoTargetLabel;
  }

  if (kind === "boundary") {
    let courseName: string;
    if (course && (!targetId || course.id === targetId)) {
      courseName = resolveCourseName(course, loc);
    } else if (isBuiltInCourseId(targetId)) {
      courseName = SHARED_COURSE_NAMES[loc][targetId];
    } else if (isCoursePresetId(targetId)) {
      courseName = SHARED_COURSE_PRESET_NAMES[loc][targetId];
    } else if (course) {
      courseName = resolveCourseName(course, loc);
    } else if (targetId) {
      courseName = targetId;
    } else {
      courseName = SHARED_REPORT_STRINGS[loc].course;
    }
    return SHARED_REPORT_STRINGS[loc].boundaryTargetTemplate.replace(
      "{{course}}",
      () => courseName,
    );
  }

  if (kind === "buoy") {
    const mark = course?.marks.find((m) => m.id === targetId);
    if (mark) return resolveMarkLabel(mark, loc);
    if (isBuiltInMarkId(targetId)) return SHARED_MARK_LABELS[loc][targetId];
    return targetId;
  }

  const obstacle = course?.obstacles.find((o) => o.id === targetId);
  if (obstacle) return resolveObstacleLabel(obstacle, loc);
  if (isBuiltInObstacleId(targetId)) return SHARED_OBSTACLE_LABELS[loc][targetId];
  return targetId;
}

export function resolveDatasetDisplayName(
  meta: Pick<TelemetryDatasetMeta, "id" | "name" | "source" | "autoName">,
  locale?: string,
): string {
  const loc = normalizeLocale(locale);

  if (meta.source === "builtin") {
    if (meta.id.startsWith("builtin")) {
      return SHARED_DATASET_LABELS[loc].builtin;
    }
    if (meta.id.startsWith("demo-rival-")) {
      return SHARED_DATASET_LABELS[loc]["demo-rival-2027"];
    }
    if (isBuiltInDatasetKey(meta.id)) {
      return SHARED_DATASET_LABELS[loc][meta.id];
    }
  }

  if (meta.autoName) {
    switch (meta.autoName.kind) {
      case "recorded":
        return `${SHARED_AUTO_NAME_PREFIXES[loc].recorded} ${meta.autoName.stamp}`;
      case "live":
        return `${SHARED_AUTO_NAME_PREFIXES[loc].live} ${meta.autoName.stamp}`;
      case "mission":
        return `${SHARED_MISSION_TITLES[loc][meta.autoName.missionId]} ${meta.autoName.stamp}`;
    }
  }

  return meta.name;
}

export function resolveGradeLabel(grade: MissionGrade, locale?: string): string {
  return SHARED_GRADE_LABELS[normalizeLocale(locale)][grade];
}
