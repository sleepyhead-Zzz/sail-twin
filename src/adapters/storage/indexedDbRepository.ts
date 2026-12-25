import type {
  CourseSpec,
  MissionScorecard,
  StoredScorecardRecord,
  TelemetryDataset,
  VoyageSummaryMeta,
} from "@/contracts";
import { createMemoryVoyageRepository } from "./memoryRepository";
import {
  buildSummary,
  cloneCourse,
  cloneDataset,
  cloneStoredScorecard,
  cloneSummary,
  isValidCourseSpec,
  isValidStoredDataset,
  isValidStoredScorecard,
  isValidSummary,
  normalizeError,
  sortCourses,
  sortScorecards,
  sortSummaries,
  stripAutoName,
  toStoredScorecard,
  type IndexedDbVoyageRepositoryOptions,
  type ResilientVoyageRepository,
} from "./validators";

export { createMemoryVoyageRepository } from "./memoryRepository";
export type {
  IndexedDbVoyageRepositoryOptions,
  ResilientVoyageRepository,
  TrainingPersistencePort,
} from "./validators";

const DEFAULT_DB_NAME = "vela-sim-voyages";
const DB_VERSION = 2;
const STORE_SUMMARIES = "summaries";
const STORE_DATASETS = "datasets";
const STORE_SCORECARDS = "scorecards";
const STORE_COURSES = "courses";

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

async function deleteKeyIfPresent(
  db: IDBDatabase,
  storeName: string,
  id: string,
): Promise<boolean> {
  const tx = db.transaction(storeName, "readwrite");
  const done = transactionDone(tx);
  const store = tx.objectStore(storeName);
  const existed = await new Promise<boolean>((resolve, reject) => {
    const getReq = store.get(id);
    getReq.onerror = () => reject(normalizeError(getReq.error));
    getReq.onsuccess = () => {
      if (getReq.result !== undefined) {
        store.delete(id);
        resolve(true);
        return;
      }
      resolve(false);
    };
  });
  await done;
  return existed;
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
          const savedSummary = await new Promise<VoyageSummaryMeta | null>((resolve, reject) => {
            getReq.onsuccess = () => {
              const existing = getReq.result as VoyageSummaryMeta | undefined;
              const summary = buildSummary(
                cloned,
                now(),
                isValidSummary(existing) ? existing.savedAtMs : undefined,
              );
              try {
                summaryStore.put(summary);
                datasetStore.put({ id, dataset: cloned } satisfies DatasetRow);
                resolve(summary);
              } catch (error) {
                reject(normalizeError(error));
              }
            };
            getReq.onerror = () => reject(normalizeError(getReq.error));
          });
          await done;
          if (savedSummary === null) {
            throw new Error("Failed to persist voyage summary");
          }
          return cloneSummary(savedSummary);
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
          const updated = await new Promise<VoyageSummaryMeta | null>((resolve, reject) => {
            const sumReq = summaryStore.get(id);
            sumReq.onerror = () => reject(normalizeError(sumReq.error));
            sumReq.onsuccess = () => {
              const existingSummary = sumReq.result as VoyageSummaryMeta | undefined;
              if (!isValidSummary(existingSummary)) {
                resolve(null);
                return;
              }
              const dsReq = datasetStore.get(id);
              dsReq.onerror = () => reject(normalizeError(dsReq.error));
              dsReq.onsuccess = () => {
                const existingRow = dsReq.result as DatasetRow | undefined;
                if (!existingRow) {
                  resolve(null);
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
                try {
                  summaryStore.put(nextSummary);
                  datasetStore.put({ id, dataset: nextDataset } satisfies DatasetRow);
                  resolve(nextSummary);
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
          const existed = await new Promise<boolean>((resolve, reject) => {
            const getReq = summaryStore.get(id);
            getReq.onerror = () => reject(normalizeError(getReq.error));
            getReq.onsuccess = () => {
              if (getReq.result !== undefined) {
                summaryStore.delete(id);
                datasetStore.delete(id);
                resolve(true);
                return;
              }
              resolve(false);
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
        (db) => deleteKeyIfPresent(db, STORE_SCORECARDS, id),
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
        (db) => deleteKeyIfPresent(db, STORE_COURSES, id),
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
