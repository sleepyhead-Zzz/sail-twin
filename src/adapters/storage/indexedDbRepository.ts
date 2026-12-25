import {
  TELEMETRY_FIELD_KEYS,
  isFiniteTelemetryFrame,
  type StoredVoyageRecord,
  type TelemetryDataset,
  type VoyageRepository,
  type VoyageSummaryMeta,
} from "@/contracts";

const DEFAULT_DB_NAME = "vela-sim-voyages";
const DB_VERSION = 1;
const STORE_SUMMARIES = "summaries";
const STORE_DATASETS = "datasets";

export interface IndexedDbVoyageRepositoryOptions {
  readonly dbName?: string;
  /** Override IndexedDB factory for tests (pass `null` to force memory fallback). */
  readonly indexedDB?: IDBFactory | null;
  /** Clock override for deterministic `savedAtMs` / `updatedAtMs` timestamps in tests. */
  readonly now?: () => number;
  /** Optional hook invoked when IndexedDB fails and the repository falls back to memory. */
  readonly onFallback?: (error: Error) => void;
}

export interface ResilientVoyageRepository extends VoyageRepository {
  /** True when backed by IndexedDB; false if degraded to in-memory storage. */
  isPersistent(): boolean;
  /** Most recent storage error that triggered fallback, or null if healthy. */
  getLastError(): string | null;
}

function cloneDataset(dataset: TelemetryDataset): TelemetryDataset {
  const originGeo = dataset.meta.originGeo ? { ...dataset.meta.originGeo } : null;
  const metaSeaState = dataset.meta.seaState ? { ...dataset.meta.seaState } : undefined;
  const datasetSeaState = dataset.seaState ? { ...dataset.seaState } : undefined;
  return {
    meta: {
      id: dataset.meta.id,
      name: dataset.meta.name,
      source: dataset.meta.source,
      durationSec: dataset.meta.durationSec,
      frameCount: dataset.frames.length,
      originGeo,
      ...(metaSeaState !== undefined && { seaState: metaSeaState }),
    },
    fieldProvenance: { ...dataset.fieldProvenance },
    frames: dataset.frames.map((frame) => ({ ...frame })),
    ...(datasetSeaState !== undefined && { seaState: datasetSeaState }),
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
  return {
    id: dataset.meta.id,
    name: dataset.meta.name,
    source: dataset.meta.source,
    durationSec: dataset.meta.durationSec,
    frameCount: dataset.frames.length,
    originGeo,
    ...(seaState !== undefined && { seaState }),
    savedAtMs: existingSavedAtMs ?? nowMs,
    updatedAtMs: nowMs,
  };
}

function cloneSummary(summary: VoyageSummaryMeta): VoyageSummaryMeta {
  return {
    ...summary,
    originGeo: summary.originGeo ? { ...summary.originGeo } : null,
    ...(summary.seaState !== undefined && { seaState: { ...summary.seaState } }),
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

function sortSummaries(summaries: VoyageSummaryMeta[]): VoyageSummaryMeta[] {
  return summaries.toSorted((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id));
}

function normalizeError(err: unknown): Error {
  if (err instanceof Error) return err;
  return new Error(typeof err === "string" ? err : "IndexedDB storage error");
}

/** Pure in-memory `VoyageRepository` for unit tests, headless runners, and private-mode fallback. */
export function createMemoryVoyageRepository(
  now: () => number = () => Date.now(),
): ResilientVoyageRepository {
  const records = new Map<string, StoredVoyageRecord>();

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
        meta: { ...existing.dataset.meta, name: trimmed },
      };
      const updatedSummary: VoyageSummaryMeta = {
        ...existing.summary,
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
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(normalizeError(request.error));
    request.onblocked = () => reject(new Error("IndexedDB open blocked by another tab"));
  });
}

/**
 * Native IndexedDB `VoyageRepository` with automatic degradation to in-memory storage when
 * IndexedDB is unavailable (Node/SSR, private browsing, quota exceeded, or security restrictions).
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
                  ...existingSummary,
                  name: trimmed,
                  updatedAtMs: now(),
                };
                const nextDataset: TelemetryDataset = {
                  ...existingRow.dataset,
                  meta: { ...existingRow.dataset.meta, name: trimmed },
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
  };
}

let defaultVoyageRepository: ResilientVoyageRepository | null = null;

/** Shared browser-default `VoyageRepository` singleton (lazily initialized). */
export function getDefaultVoyageRepository(): ResilientVoyageRepository {
  defaultVoyageRepository ??= createIndexedDbVoyageRepository();
  return defaultVoyageRepository;
}
