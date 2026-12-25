import {
  TELEMETRY_FIELD_KEYS,
  isFiniteTelemetryFrame,
  type CourseSpec,
  type DatasetAutoName,
  type MissionScorecard,
  type StoredScorecardRecord,
  type StoredVoyageRecord,
  type TelemetryDataset,
  type VoyageRepository,
  type VoyageSummaryMeta,
} from "@/contracts";

const DEFAULT_DB_NAME = "vela-sim-voyages";
const DB_VERSION = 2;
const STORE_SUMMARIES = "summaries";
const STORE_DATASETS = "datasets";
const STORE_SCORECARDS = "scorecards";
const STORE_COURSES = "courses";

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

function stripAutoName<T extends { readonly autoName?: DatasetAutoName }>(
  record: T,
): Omit<T, "autoName"> {
  const { autoName: _removed, ...rest } = record;
  void _removed;
  return rest;
}

function cloneDataset(dataset: TelemetryDataset): TelemetryDataset {
  const originGeo = dataset.meta.originGeo ? { ...dataset.meta.originGeo } : null;
  const metaSeaState = dataset.meta.seaState ? { ...dataset.meta.seaState } : undefined;
  const datasetSeaState = dataset.seaState ? { ...dataset.seaState } : undefined;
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
    ...(datasetSeaState !== undefined && { seaState: datasetSeaState }),
  };
}

function cloneScorecard(scorecard: MissionScorecard): MissionScorecard {
  return {
    ...scorecard,
    dimensions: scorecard.dimensions.map((d) => ({ ...d })),
    penalties: scorecard.penalties.map((p) => ({ ...p })),
    objectives: scorecard.objectives.map((o) => ({ ...o })),
  };
}

function toStoredScorecard(scorecard: MissionScorecard): StoredScorecardRecord {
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

function cloneStoredScorecard(record: StoredScorecardRecord): StoredScorecardRecord {
  return {
    id: record.id,
    missionId: record.missionId,
    completedAtMs: record.completedAtMs,
    totalScore: record.totalScore,
    grade: record.grade,
    scorecard: cloneScorecard(record.scorecard),
  };
}

function cloneCourse(course: CourseSpec): CourseSpec {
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
    ...(course.startLine !== undefined && { startLine: { ...course.startLine } }),
    ...(course.boundary !== undefined && { boundary: { ...course.boundary } }),
    ...(course.spawnPose !== undefined && { spawnPose: { ...course.spawnPose } }),
  };
}

function buildSummary(
  dataset: TelemetryDataset,
  nowMs: number,
  existingSavedAtMs?: number,
): VoyageSummaryMeta {
  const originGeo = dataset.meta.originGeo ? { ...dataset.meta.originGeo } : null;
  const seaState = dataset.meta.seaState
    ? { ...dataset.meta.seaState }
    : dataset.seaState
      ? { ...dataset.seaState }
      : undefined;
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

function cloneSummary(summary: VoyageSummaryMeta): VoyageSummaryMeta {
  const base = stripAutoName(summary);
  const autoName = cloneAutoName(summary.autoName);
  return {
    ...base,
    originGeo: summary.originGeo ? { ...summary.originGeo } : null,
    ...(summary.seaState !== undefined && { seaState: { ...summary.seaState } }),
    ...(autoName !== undefined && { autoName }),
  };
}

function isValidStoredDataset(value: unknown): value is TelemetryDataset {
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

function isValidSummary(value: unknown): value is VoyageSummaryMeta {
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

function isValidStoredScorecard(value: unknown): value is StoredScorecardRecord {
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

function isValidCourseSpec(value: unknown): value is CourseSpec {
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

function sortSummaries(summaries: VoyageSummaryMeta[]): VoyageSummaryMeta[] {
  return summaries.toSorted((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
}

function sortScorecards(records: StoredScorecardRecord[]): StoredScorecardRecord[] {
  return records.toSorted((a, b) => b.completedAtMs - a.completedAtMs || a.id.localeCompare(b.id));
}

function sortCourses(courses: CourseSpec[]): CourseSpec[] {
  return courses.toSorted((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function normalizeError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(typeof err === "string" ? err : "IndexedDB storage error");
}

/** Pure in-memory repository for unit tests, headless runners, and private-mode fallback. */
export function createMemoryVoyageRepository(
  now: () => number = () => Date.now(),
): ResilientVoyageRepository {
  const records = new Map<string, StoredVoyageRecord>();
  const scorecards = new Map<string, StoredScorecardRecord>();
  const courses = new Map<string, CourseSpec>();

  return {
    isPersistent: () => false,
    getLastError: () => null,

    async list(): Promise<readonly VoyageSummaryMeta[]> {
      const summaries = [...records.values()].map((entry) => cloneSummary(entry.summary));
      return sortSummaries(summaries);
    },

    async get(id: string): Promise<TelemetryDataset | null> {
      const entry = records.get(id);
      return entry ? cloneDataset(entry.dataset) : null;
    },

    async save(dataset: TelemetryDataset): Promise<VoyageSummaryMeta> {
      const id = dataset.meta.id.trim();
      if (!id) throw new Error("Voyage dataset id must be non-empty");
      const nowMs = now();
      const existing = records.get(id);
      const cloned = cloneDataset(dataset);
      const summary = buildSummary(cloned, nowMs, existing?.summary.savedAtMs);
      records.set(id, { summary, dataset: cloned });
      return cloneSummary(summary);
    },

    async rename(id: string, name: string): Promise<VoyageSummaryMeta | null> {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const existing = records.get(id);
      if (!existing) return null;
      const nowMs = now();
      const updatedDataset: TelemetryDataset = {
        ...existing.dataset,
        meta: { ...stripAutoName(existing.dataset.meta), name: trimmed },
      };
      const updatedSummary: VoyageSummaryMeta = {
        ...stripAutoName(existing.summary),
        name: trimmed,
        updatedAtMs: nowMs,
      };
      records.set(id, { summary: updatedSummary, dataset: updatedDataset });
      return cloneSummary(updatedSummary);
    },

    async delete(id: string): Promise<boolean> {
      return records.delete(id);
    },

    async clear(): Promise<void> {
      records.clear();
    },

    async saveScorecard(scorecard: MissionScorecard): Promise<StoredScorecardRecord> {
      const id = scorecard.id.trim();
      if (!id) throw new Error("Scorecard id must be non-empty");
      const stored = toStoredScorecard(scorecard);
      scorecards.set(id, stored);
      return cloneStoredScorecard(stored);
    },

    async listScorecards(): Promise<readonly StoredScorecardRecord[]> {
      return sortScorecards([...scorecards.values()].map(cloneStoredScorecard));
    },

    async deleteScorecard(id: string): Promise<boolean> {
      return scorecards.delete(id);
    },

    async saveCourse(course: CourseSpec): Promise<CourseSpec> {
      const id = course.id.trim();
      const name = course.name.trim();
      if (!id || !name) throw new Error("Course id and name must be non-empty");
      const cloned = cloneCourse({ ...course, id, name });
      courses.set(id, cloned);
      return cloneCourse(cloned);
    },

    async listCourses(): Promise<readonly CourseSpec[]> {
      return sortCourses([...courses.values()].map(cloneCourse));
    },

    async deleteCourse(id: string): Promise<boolean> {
      return courses.delete(id);
    },
  };
}

interface DatasetRow {
  readonly id: string;
  readonly dataset: TelemetryDataset;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(normalizeError(request.error));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(normalizeError(tx.error));
    tx.onabort = () =>
      reject(normalizeError(tx.error ?? new Error("IndexedDB transaction aborted")));
  });
}

function openDatabase(factory: IDBFactory, dbName: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(dbName, DB_VERSION);
    } catch (error) {
      reject(normalizeError(error));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_SUMMARIES)) {
        db.createObjectStore(STORE_SUMMARIES, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_DATASETS)) {
        db.createObjectStore(STORE_DATASETS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_SCORECARDS)) {
        db.createObjectStore(STORE_SCORECARDS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_COURSES)) {
        db.createObjectStore(STORE_COURSES, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(normalizeError(request.error));
    request.onblocked = () => reject(new Error("IndexedDB open blocked by another tab"));
  });
}

/**
 * Native IndexedDB repository for voyages, training scorecards, and custom courses, with automatic
 * degradation to in-memory storage when IndexedDB is unavailable or restricted.
 */
export function createIndexedDbVoyageRepository(
  options: IndexedDbVoyageRepositoryOptions = {},
): ResilientVoyageRepository {
  const dbName = options.dbName ?? DEFAULT_DB_NAME;
  const now = options.now ?? (() => Date.now());
  const factory: IDBFactory | null =
    options.indexedDB !== undefined
      ? options.indexedDB
      : typeof globalThis !== "undefined" && "indexedDB" in globalThis
        ? (globalThis.indexedDB ?? null)
        : null;

  const fallback = createMemoryVoyageRepository(now);
  let dbPromise: Promise<IDBDatabase> | null = null;
  let degraded = factory === null;
  let lastError: string | null =
    factory === null ? "IndexedDB is unavailable in this environment" : null;

  function triggerFallback(error: unknown): void {
    const normalized = normalizeError(error);
    if (!degraded) {
      degraded = true;
      lastError = normalized.message;
      dbPromise = null;
      options.onFallback?.(normalized);
    }
  }

  async function getDb(): Promise<IDBDatabase | null> {
    if (degraded || factory === null) return null;
    if (dbPromise === null) {
      dbPromise = openDatabase(factory, dbName);
    }
    try {
      return await dbPromise;
    } catch (error) {
      triggerFallback(error);
      return null;
    }
  }

  async function withDb<T>(
    run: (db: IDBDatabase) => Promise<T>,
    runFallback: () => Promise<T>,
  ): Promise<T> {
    const db = await getDb();
    if (!db) return runFallback();
    try {
      return await run(db);
    } catch (error) {
      triggerFallback(error);
      return runFallback();
    }
  }

  return {
    isPersistent: () => !degraded,
    getLastError: () => lastError,

    async list(): Promise<readonly VoyageSummaryMeta[]> {
      return withDb(
        async (db) => {
          const tx = db.transaction(STORE_SUMMARIES, "readonly");
          const done = transactionDone(tx);
          const raw = await requestToPromise(tx.objectStore(STORE_SUMMARIES).getAll());
          await done;
          const valid = (raw as unknown[]).filter(isValidSummary).map(cloneSummary);
          return sortSummaries(valid);
        },
        () => fallback.list(),
      );
    },

    async get(id: string): Promise<TelemetryDataset | null> {
      return withDb(
        async (db) => {
          const tx = db.transaction(STORE_DATASETS, "readonly");
          const done = transactionDone(tx);
          const row = (await requestToPromise(tx.objectStore(STORE_DATASETS).get(id))) as
            | DatasetRow
            | undefined;
          await done;
          if (!row || !isValidStoredDataset(row.dataset)) return null;
          return cloneDataset(row.dataset);
        },
        () => fallback.get(id),
      );
    },

    async save(dataset: TelemetryDataset): Promise<VoyageSummaryMeta> {
      const id = dataset.meta.id.trim();
      if (!id) throw new Error("Voyage dataset id must be non-empty");
      const cloned = cloneDataset(dataset);
      return withDb(
        async (db) => {
          const tx = db.transaction([STORE_SUMMARIES, STORE_DATASETS], "readwrite");
          const done = transactionDone(tx);
          const summaryStore = tx.objectStore(STORE_SUMMARIES);
          const datasetStore = tx.objectStore(STORE_DATASETS);
          const getReq = summaryStore.get(id);
          let savedSummary: VoyageSummaryMeta | null = null;
          await new Promise<void>((resolve, reject) => {
            getReq.onsuccess = () => {
              const existing = getReq.result as VoyageSummaryMeta | undefined;
              const summary = buildSummary(
                cloned,
                now(),
                isValidSummary(existing) ? existing.savedAtMs : undefined,
              );
              savedSummary = summary;
              try {
                summaryStore.put(summary);
                datasetStore.put({ id, dataset: cloned } satisfies DatasetRow);
                resolve();
              } catch (error) {
                reject(normalizeError(error));
              }
            };
            getReq.onerror = () => reject(normalizeError(getReq.error));
          });
          await done;
          return cloneSummary(savedSummary!);
        },
        () => fallback.save(cloned),
      );
    },

    async rename(id: string, name: string): Promise<VoyageSummaryMeta | null> {
      const trimmed = name.trim();
      if (!trimmed) return null;
      return withDb(
        async (db) => {
          const tx = db.transaction([STORE_SUMMARIES, STORE_DATASETS], "readwrite");
          const done = transactionDone(tx);
          const summaryStore = tx.objectStore(STORE_SUMMARIES);
          const datasetStore = tx.objectStore(STORE_DATASETS);
          let updated: VoyageSummaryMeta | null = null;
          await new Promise<void>((resolve, reject) => {
            const sumReq = summaryStore.get(id);
            sumReq.onerror = () => reject(normalizeError(sumReq.error));
            sumReq.onsuccess = () => {
              const existingSummary = sumReq.result as VoyageSummaryMeta | undefined;
              if (!isValidSummary(existingSummary)) {
                resolve();
                return;
              }
              const dsReq = datasetStore.get(id);
              dsReq.onerror = () => reject(normalizeError(dsReq.error));
              dsReq.onsuccess = () => {
                const existingRow = dsReq.result as DatasetRow | undefined;
                if (!existingRow) {
                  resolve();
                  return;
                }
                const nextSummary: VoyageSummaryMeta = {
                  ...stripAutoName(existingSummary),
                  name: trimmed,
                  updatedAtMs: now(),
                };
                const nextDataset: TelemetryDataset = {
                  ...existingRow.dataset,
                  meta: { ...stripAutoName(existingRow.dataset.meta), name: trimmed },
                };
                updated = nextSummary;
                try {
                  summaryStore.put(nextSummary);
                  datasetStore.put({ id, dataset: nextDataset } satisfies DatasetRow);
                  resolve();
                } catch (error) {
                  reject(normalizeError(error));
                }
              };
            };
          });
          await done;
          return updated ? cloneSummary(updated) : null;
        },
        () => fallback.rename(id, trimmed),
      );
    },

    async delete(id: string): Promise<boolean> {
      return withDb(
        async (db) => {
          const tx = db.transaction([STORE_SUMMARIES, STORE_DATASETS], "readwrite");
          const done = transactionDone(tx);
          const summaryStore = tx.objectStore(STORE_SUMMARIES);
          const datasetStore = tx.objectStore(STORE_DATASETS);
          let existed = false;
          await new Promise<void>((resolve, reject) => {
            const getReq = summaryStore.get(id);
            getReq.onerror = () => reject(normalizeError(getReq.error));
            getReq.onsuccess = () => {
              if (getReq.result !== undefined) {
                existed = true;
                summaryStore.delete(id);
                datasetStore.delete(id);
              }
              resolve();
            };
          });
          await done;
          return existed;
        },
        () => fallback.delete(id),
      );
    },

    async clear(): Promise<void> {
      return withDb(
        async (db) => {
          const tx = db.transaction([STORE_SUMMARIES, STORE_DATASETS], "readwrite");
          const done = transactionDone(tx);
          tx.objectStore(STORE_SUMMARIES).clear();
          tx.objectStore(STORE_DATASETS).clear();
          await done;
        },
        () => fallback.clear(),
      );
    },

    async saveScorecard(scorecard: MissionScorecard): Promise<StoredScorecardRecord> {
      const id = scorecard.id.trim();
      if (!id) throw new Error("Scorecard id must be non-empty");
      const stored = toStoredScorecard(scorecard);
      return withDb(
        async (db) => {
          const tx = db.transaction(STORE_SCORECARDS, "readwrite");
          const done = transactionDone(tx);
          tx.objectStore(STORE_SCORECARDS).put(stored);
          await done;
          return cloneStoredScorecard(stored);
        },
        () => fallback.saveScorecard(scorecard),
      );
    },

    async listScorecards(): Promise<readonly StoredScorecardRecord[]> {
      return withDb(
        async (db) => {
          const tx = db.transaction(STORE_SCORECARDS, "readonly");
          const done = transactionDone(tx);
          const raw = await requestToPromise(tx.objectStore(STORE_SCORECARDS).getAll());
          await done;
          const valid = (raw as unknown[]).filter(isValidStoredScorecard).map(cloneStoredScorecard);
          return sortScorecards(valid);
        },
        () => fallback.listScorecards(),
      );
    },

    async deleteScorecard(id: string): Promise<boolean> {
      return withDb(
        async (db) => {
          const tx = db.transaction(STORE_SCORECARDS, "readwrite");
          const done = transactionDone(tx);
          const store = tx.objectStore(STORE_SCORECARDS);
          let existed = false;
          await new Promise<void>((resolve, reject) => {
            const getReq = store.get(id);
            getReq.onerror = () => reject(normalizeError(getReq.error));
            getReq.onsuccess = () => {
              if (getReq.result !== undefined) {
                existed = true;
                store.delete(id);
              }
              resolve();
            };
          });
          await done;
          return existed;
        },
        () => fallback.deleteScorecard(id),
      );
    },

    async saveCourse(course: CourseSpec): Promise<CourseSpec> {
      const id = course.id.trim();
      const name = course.name.trim();
      if (!id || !name) throw new Error("Course id and name must be non-empty");
      const cloned = cloneCourse({ ...course, id, name });
      return withDb(
        async (db) => {
          const tx = db.transaction(STORE_COURSES, "readwrite");
          const done = transactionDone(tx);
          tx.objectStore(STORE_COURSES).put(cloned);
          await done;
          return cloneCourse(cloned);
        },
        () => fallback.saveCourse(cloned),
      );
    },

    async listCourses(): Promise<readonly CourseSpec[]> {
      return withDb(
        async (db) => {
          const tx = db.transaction(STORE_COURSES, "readonly");
          const done = transactionDone(tx);
          const raw = await requestToPromise(tx.objectStore(STORE_COURSES).getAll());
          await done;
          const valid = (raw as unknown[]).filter(isValidCourseSpec).map(cloneCourse);
          return sortCourses(valid);
        },
        () => fallback.listCourses(),
      );
    },

    async deleteCourse(id: string): Promise<boolean> {
      return withDb(
        async (db) => {
          const tx = db.transaction(STORE_COURSES, "readwrite");
          const done = transactionDone(tx);
          const store = tx.objectStore(STORE_COURSES);
          let existed = false;
          await new Promise<void>((resolve, reject) => {
            const getReq = store.get(id);
            getReq.onerror = () => reject(normalizeError(getReq.error));
            getReq.onsuccess = () => {
              if (getReq.result !== undefined) {
                existed = true;
                store.delete(id);
              }
              resolve();
            };
          });
          await done;
          return existed;
        },
        () => fallback.deleteCourse(id),
      );
    },
  };
}

let defaultVoyageRepository: ResilientVoyageRepository | null = null;

/** Shared browser-default repository singleton (lazily initialized). */
export function getDefaultVoyageRepository(): ResilientVoyageRepository {
  defaultVoyageRepository ??= createIndexedDbVoyageRepository();
  return defaultVoyageRepository;
}
