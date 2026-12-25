import {
  TELEMETRY_FIELD_KEYS,
  isFiniteTelemetryFrame,
  type CourseSpec,
  type DatasetAutoName,
  type MissionScorecard,
  type StoredScorecardRecord,
  type TelemetryDataset,
  type VoyageRepository,
  type VoyageSummaryMeta,
} from "@/contracts";

export interface IndexedDbVoyageRepositoryOptions {
  readonly dbName?: string;
  /** Override IndexedDB factory for tests (pass `null` to force memory fallback). */
  readonly indexedDB?: IDBFactory | null;
  /** Clock override for deterministic `savedAtMs` / `updatedAtMs` timestamps in tests. */
  readonly now?: () => number;
  /** Optional hook invoked when IndexedDB fails and the repository falls back to memory. */
  readonly onFallback?: (error: Error) => void;
}

/** Async persistence port for training scorecards and user-defined custom courses. */
export interface TrainingPersistencePort {
  saveScorecard(scorecard: MissionScorecard): Promise<StoredScorecardRecord>;
  listScorecards(): Promise<readonly StoredScorecardRecord[]>;
  deleteScorecard(id: string): Promise<boolean>;
  saveCourse(course: CourseSpec): Promise<CourseSpec>;
  listCourses(): Promise<readonly CourseSpec[]>;
  deleteCourse(id: string): Promise<boolean>;
}

export interface ResilientVoyageRepository extends VoyageRepository, TrainingPersistencePort {
  /** True when backed by IndexedDB; false if degraded to in-memory storage. */
  isPersistent(): boolean;
  /** Most recent storage error that triggered fallback, or null if healthy. */
  getLastError(): string | null;
}

function cloneAutoName(autoName: DatasetAutoName | undefined): DatasetAutoName | undefined {
  return autoName ? { ...autoName } : undefined;
}

export function stripAutoName<T extends { readonly autoName?: DatasetAutoName }>(
  record: T,
): Omit<T, "autoName"> {
  const { autoName: _removed, ...rest } = record;
  void _removed;
  return rest;
}

export function cloneDataset(dataset: TelemetryDataset): TelemetryDataset {
  const originGeo = dataset.meta.originGeo ? { ...dataset.meta.originGeo } : null;
  const metaSeaState = dataset.meta.seaState ? { ...dataset.meta.seaState } : undefined;
  const autoName = cloneAutoName(dataset.meta.autoName);
  return {
    meta: {
      id: dataset.meta.id,
      name: dataset.meta.name,
      source: dataset.meta.source,
      durationSec: dataset.meta.durationSec,
      frameCount: dataset.frames.length,
      originGeo,
      ...(metaSeaState !== undefined && { seaState: metaSeaState }),
      ...(autoName !== undefined && { autoName }),
      ...(dataset.meta.courseId !== undefined && { courseId: dataset.meta.courseId }),
    },
    fieldProvenance: { ...dataset.fieldProvenance },
    frames: dataset.frames.map((frame) => ({ ...frame })),
  };
}

export function cloneScorecard(scorecard: MissionScorecard): MissionScorecard {
  return {
    ...scorecard,
    dimensions: scorecard.dimensions.map((d) => ({ ...d })),
    penalties: scorecard.penalties.map((p) => ({ ...p })),
    objectives: scorecard.objectives.map((o) => ({ ...o })),
  };
}

export function toStoredScorecard(scorecard: MissionScorecard): StoredScorecardRecord {
  const cloned = cloneScorecard(scorecard);
  return {
    id: cloned.id,
    missionId: cloned.missionId,
    completedAtMs: cloned.completedAtMs,
    totalScore: cloned.totalScore,
    grade: cloned.grade,
    scorecard: cloned,
  };
}

export function cloneStoredScorecard(record: StoredScorecardRecord): StoredScorecardRecord {
  return {
    id: record.id,
    missionId: record.missionId,
    completedAtMs: record.completedAtMs,
    totalScore: record.totalScore,
    grade: record.grade,
    scorecard: cloneScorecard(record.scorecard),
  };
}

export function cloneCourse(course: CourseSpec): CourseSpec {
  return {
    ...course,
    marks: course.marks.map((m) => ({ ...m })),
    obstacles: course.obstacles.map((o) => ({
      ...o,
      center: { ...o.center },
      halfExtents: { ...o.halfExtents },
    })),
    ...(course.startGate !== undefined && {
      startGate: {
        port: { ...course.startGate.port },
        starboard: { ...course.startGate.starboard },
      },
    }),
    ...(course.finishGate !== undefined && {
      finishGate: {
        port: { ...course.finishGate.port },
        starboard: { ...course.finishGate.starboard },
      },
    }),
    ...(course.boundary !== undefined && { boundary: { ...course.boundary } }),
    ...(course.spawnPose !== undefined && { spawnPose: { ...course.spawnPose } }),
  };
}

export function buildSummary(
  dataset: TelemetryDataset,
  nowMs: number,
  existingSavedAtMs?: number,
): VoyageSummaryMeta {
  const originGeo = dataset.meta.originGeo ? { ...dataset.meta.originGeo } : null;
  const seaState = dataset.meta.seaState ? { ...dataset.meta.seaState } : undefined;
  const autoName = cloneAutoName(dataset.meta.autoName);
  return {
    id: dataset.meta.id,
    name: dataset.meta.name,
    source: dataset.meta.source,
    durationSec: dataset.meta.durationSec,
    frameCount: dataset.frames.length,
    originGeo,
    ...(seaState !== undefined && { seaState }),
    ...(autoName !== undefined && { autoName }),
    ...(dataset.meta.courseId !== undefined && { courseId: dataset.meta.courseId }),
    savedAtMs: existingSavedAtMs ?? nowMs,
    updatedAtMs: nowMs,
  };
}

export function cloneSummary(summary: VoyageSummaryMeta): VoyageSummaryMeta {
  const base = stripAutoName(summary);
  const autoName = cloneAutoName(summary.autoName);
  return {
    ...base,
    originGeo: summary.originGeo ? { ...summary.originGeo } : null,
    ...(summary.seaState !== undefined && { seaState: { ...summary.seaState } }),
    ...(autoName !== undefined && { autoName }),
  };
}

export function isValidStoredDataset(value: unknown): value is TelemetryDataset {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const meta = record.meta as Record<string, unknown> | undefined;
  const provenance = record.fieldProvenance as Record<string, unknown> | undefined;
  const frames = record.frames;
  if (
    typeof meta !== "object" ||
    meta === null ||
    typeof meta.id !== "string" ||
    meta.id.trim() === "" ||
    typeof meta.name !== "string" ||
    typeof meta.durationSec !== "number" ||
    !Number.isFinite(meta.durationSec) ||
    !Array.isArray(frames) ||
    typeof provenance !== "object" ||
    provenance === null
  ) {
    return false;
  }
  if (
    !TELEMETRY_FIELD_KEYS.every(
      (key) => provenance[key] === "measured" || provenance[key] === "derived",
    )
  ) {
    return false;
  }
  return frames.every(
    (frame) =>
      typeof frame === "object" &&
      frame !== null &&
      isFiniteTelemetryFrame(frame as TelemetryDataset["frames"][number]),
  );
}

export function isValidSummary(value: unknown): value is VoyageSummaryMeta {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.id === "string" &&
    s.id.trim() !== "" &&
    typeof s.name === "string" &&
    typeof s.source === "string" &&
    typeof s.durationSec === "number" &&
    Number.isFinite(s.durationSec) &&
    typeof s.frameCount === "number" &&
    Number.isFinite(s.frameCount) &&
    typeof s.savedAtMs === "number" &&
    typeof s.updatedAtMs === "number"
  );
}

export function isValidStoredScorecard(value: unknown): value is StoredScorecardRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const sc = r.scorecard as Record<string, unknown> | undefined;
  return (
    typeof r.id === "string" &&
    r.id.trim() !== "" &&
    typeof r.missionId === "string" &&
    typeof r.completedAtMs === "number" &&
    Number.isFinite(r.completedAtMs) &&
    typeof r.totalScore === "number" &&
    Number.isFinite(r.totalScore) &&
    typeof r.grade === "string" &&
    typeof sc === "object" &&
    sc !== null &&
    Array.isArray(sc.dimensions) &&
    Array.isArray(sc.penalties) &&
    Array.isArray(sc.objectives)
  );
}

export function isValidCourseSpec(value: unknown): value is CourseSpec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.id === "string" &&
    c.id.trim() !== "" &&
    typeof c.name === "string" &&
    c.name.trim() !== "" &&
    typeof c.presetId === "string" &&
    Array.isArray(c.marks) &&
    Array.isArray(c.obstacles)
  );
}

export function sortSummaries(summaries: VoyageSummaryMeta[]): VoyageSummaryMeta[] {
  return summaries.toSorted((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
}

export function sortScorecards(records: StoredScorecardRecord[]): StoredScorecardRecord[] {
  return records.toSorted((a, b) => b.completedAtMs - a.completedAtMs || a.id.localeCompare(b.id));
}

export function sortCourses(courses: CourseSpec[]): CourseSpec[] {
  return courses.toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function normalizeError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(typeof err === "string" ? err : "IndexedDB storage error");
}
