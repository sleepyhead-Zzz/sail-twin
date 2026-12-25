import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_COURSE_SPEC,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type CourseSpec,
  type DatasetAutoName,
  type MissionScorecard,
  type TelemetryDataset,
} from "@/contracts";
import { createIndexedDbVoyageRepository, createMemoryVoyageRepository } from "../index";

function makeScorecard(id: string, completedAtMs: number, totalScore = 88.5): MissionScorecard {
  return {
    id,
    missionId: "tack-drill",
    vesselProfileId: "racer-11m",
    courseId: "windward-leeward",
    completedAtMs,
    durationSec: 45,
    distanceM: 180,
    completionStatus: "completed",
    totalScore,
    grade: "A",
    baseScore: totalScore,
    totalPenaltyPoints: 0,
    meanPolarEfficiencyPct: 90,
    validPolarRatio: 0.95,
    maxAbsRollRad: 0.35,
    dimensions: [],
    penalties: [],
    objectives: [],
  };
}

function makeCourse(id: string, name: string): CourseSpec {
  return {
    ...DEFAULT_COURSE_SPEC,
    id,
    name,
    presetId: "custom",
  };
}

function makeDataset(
  id: string,
  name: string,
  durationSec = 10,
  autoName?: DatasetAutoName,
): TelemetryDataset {
  return {
    meta: {
      id,
      name,
      source: "recorded",
      durationSec,
      frameCount: 2,
      originGeo: { latDeg: 36.05, lonDeg: 120.4 },
      ...(autoName !== undefined && { autoName }),
    },
    fieldProvenance: createDefaultFieldProvenance("measured"),
    frames: [
      createNeutralTelemetryFrame({ timestampSec: 0, x: 0, z: 0 }),
      createNeutralTelemetryFrame({ timestampSec: durationSec, x: 20, z: -15 }),
    ],
  };
}

/** Lightweight in-memory mock implementing the subset of IndexedDB APIs used by our repository. */
function createMockIndexedDb(
  options: {
    readonly failOpenWith?: Error;
    readonly failPutWith?: Error;
  } = {},
) {
  const backing = new Map<string, Map<string, Map<string, unknown>>>();

  const factory = {
    open(dbName: string): IDBOpenDBRequest {
      if (options.failOpenWith) {
        const req = {
          result: undefined as unknown as IDBDatabase,
          error: options.failOpenWith as unknown as DOMException,
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        };
        queueMicrotask(() => req.onerror?.());
        return req as unknown as IDBOpenDBRequest;
      }

      let dbStores = backing.get(dbName);
      const needsUpgrade = !dbStores;
      if (!dbStores) {
        dbStores = new Map();
        backing.set(dbName, dbStores);
      }
      const stores = dbStores;

      const db = {
        objectStoreNames: {
          contains: (name: string) => stores.has(name),
        },
        createObjectStore: (name: string) => {
          if (!stores.has(name)) stores.set(name, new Map());
          return {} as IDBObjectStore;
        },
        transaction(storeNames: string | string[]) {
          const names = Array.isArray(storeNames) ? storeNames : [storeNames];
          let pendingOps = 0;
          let completionScheduled = false;
          const tx = {
            error: null as DOMException | null,
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            objectStore(storeName: string) {
              if (!names.includes(storeName)) throw new Error(`Store ${storeName} not in tx`);
              const map = stores.get(storeName)!;
              const trackRequest = <T>(executor: () => T): IDBRequest<T> => {
                pendingOps++;
                const req = {
                  result: undefined as unknown as T,
                  error: null as DOMException | null,
                  onsuccess: null as ((ev: Event) => void) | null,
                  onerror: null as ((ev: Event) => void) | null,
                };
                queueMicrotask(() => {
                  try {
                    req.result = executor();
                    req.onsuccess?.({} as Event);
                  } catch (error) {
                    req.error = error as DOMException;
                    tx.error = error as DOMException;
                    req.onerror?.({} as Event);
                    tx.onerror?.();
                  } finally {
                    pendingOps--;
                    scheduleFinish();
                  }
                });
                return req as unknown as IDBRequest<T>;
              };
              return {
                get: (key: string) => trackRequest(() => map.get(key)),
                getAll: () => trackRequest(() => [...map.values()]),
                put: (value: { id: string }) => {
                  if (options.failPutWith) {
                    return trackRequest(() => {
                      throw options.failPutWith;
                    });
                  }
                  return trackRequest(() => {
                    map.set(value.id, structuredClone(value));
                    return value.id;
                  });
                },
                delete: (key: string) =>
                  trackRequest(() => {
                    map.delete(key);
                    return undefined;
                  }),
                clear: () =>
                  trackRequest(() => {
                    map.clear();
                    return undefined;
                  }),
              };
            },
          };
          function scheduleFinish(): void {
            if (completionScheduled) return;
            completionScheduled = true;
            queueMicrotask(() => {
              completionScheduled = false;
              if (pendingOps === 0 && !tx.error) {
                tx.oncomplete?.();
              }
            });
          }
          scheduleFinish();
          return tx as unknown as IDBTransaction;
        },
      } as unknown as IDBDatabase;

      const req = {
        result: db,
        error: null,
        onupgradeneeded: null as (() => void) | null,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onblocked: null as (() => void) | null,
      };
      queueMicrotask(() => {
        if (needsUpgrade) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;

  return { factory, backing };
}

describe("createMemoryVoyageRepository", () => {
  it("supports save, list, get, rename, delete, clear, and defensive cloning", async () => {
    let clock = 1000;
    const repo = createMemoryVoyageRepository(() => (clock += 100));
    expect(repo.isPersistent()).toBe(false);

    const ds1 = makeDataset("v-1", "Morning Beat", 15);
    const ds2 = makeDataset("v-2", "Afternoon Reach", 25);

    const s1 = await repo.save(ds1);
    const s2 = await repo.save(ds2);
    expect(s1.savedAtMs).toBe(1100);
    expect(s2.savedAtMs).toBe(1200);

    // Mutating original dataset must not corrupt stored copy.
    (ds1.frames[0] as { x: number }).x = 9999;
    const loaded1 = await repo.get("v-1");
    expect(loaded1?.frames[0]!.x).toBe(0);

    // Newest updated first
    const listed = await repo.list();
    expect(listed.map((v) => v.id)).toEqual(["v-2", "v-1"]);

    // Updating existing id preserves savedAtMs and advances updatedAtMs
    const resaved = await repo.save(makeDataset("v-1", "Morning Beat v2", 18));
    expect(resaved.savedAtMs).toBe(1100);
    expect(resaved.updatedAtMs).toBe(1300);

    // Rename updates summary and dataset meta atomically
    const renamed = await repo.rename("v-1", "  Upwind Session  ");
    expect(renamed?.name).toBe("Upwind Session");
    expect((await repo.get("v-1"))?.meta.name).toBe("Upwind Session");
    expect(await repo.rename("v-1", "   ")).toBeNull();
    expect(await repo.rename("missing", "X")).toBeNull();

    expect(await repo.delete("v-1")).toBe(true);
    expect(await repo.delete("v-1")).toBe(false);
    expect(await repo.get("v-1")).toBeNull();

    await repo.clear();
    expect(await repo.list()).toEqual([]);
  });

  it("preserves deep-cloned autoName on save and strips autoName on manual rename", async () => {
    const repo = createMemoryVoyageRepository();
    const autoName: DatasetAutoName = {
      kind: "mission",
      missionId: "windward-leeward",
      stamp: "14:30:00",
    };
    const ds = makeDataset("auto-mem-1", "Windward-Leeward 14:30:00", 42, autoName);

    const saved = await repo.save(ds);
    expect(saved.autoName).toEqual(autoName);
    expect(saved.autoName).not.toBe(autoName);

    const listed = await repo.list();
    expect(listed[0]?.autoName).toEqual(autoName);

    const loaded = await repo.get("auto-mem-1");
    expect(loaded?.meta.autoName).toEqual(autoName);
    expect(loaded?.meta.autoName).not.toBe(autoName);

    const renamed = await repo.rename("auto-mem-1", "My Custom Regatta Run");
    expect(renamed?.name).toBe("My Custom Regatta Run");
    expect(renamed?.autoName).toBeUndefined();
    expect("autoName" in (renamed ?? {})).toBe(false);

    const listedAfter = await repo.list();
    expect(listedAfter[0]?.autoName).toBeUndefined();
    expect("autoName" in (listedAfter[0] ?? {})).toBe(false);

    const loadedAfter = await repo.get("auto-mem-1");
    expect(loadedAfter?.meta.name).toBe("My Custom Regatta Run");
    expect(loadedAfter?.meta.autoName).toBeUndefined();
    expect("autoName" in (loadedAfter?.meta ?? {})).toBe(false);
  });
});

describe("createIndexedDbVoyageRepository", () => {
  it("persists voyages across repository instances via IndexedDB", async () => {
    const { factory } = createMockIndexedDb();
    let clock = 5000;
    const repoA = createIndexedDbVoyageRepository({
      dbName: "vela-test-db",
      indexedDB: factory,
      now: () => (clock += 100),
    });

    await repoA.save(makeDataset("voyage-a", "Qingdao Leg 1", 30));
    await repoA.save(makeDataset("voyage-b", "Qingdao Leg 2", 45));
    expect(repoA.isPersistent()).toBe(true);

    // Second instance against the same IndexedDB backing recovers everything.
    const repoB = createIndexedDbVoyageRepository({
      dbName: "vela-test-db",
      indexedDB: factory,
      now: () => (clock += 100),
    });
    const list = await repoB.list();
    expect(list.map((m) => m.id)).toEqual(["voyage-b", "voyage-a"]);

    const renamed = await repoB.rename("voyage-a", "Renamed Leg 1");
    expect(renamed?.name).toBe("Renamed Leg 1");
    expect((await repoB.get("voyage-a"))?.meta.name).toBe("Renamed Leg 1");

    expect(await repoB.delete("voyage-b")).toBe(true);
    expect((await repoB.list()).map((m) => m.id)).toEqual(["voyage-a"]);
    await repoB.clear();
    expect(await repoB.list()).toEqual([]);
  });

  it("degrades gracefully to memory when IndexedDB is missing or throws SecurityError (private mode)", async () => {
    const noIdb = createIndexedDbVoyageRepository({ indexedDB: null });
    expect(noIdb.isPersistent()).toBe(false);
    await noIdb.save(makeDataset("mem-1", "Offline Take"));
    expect((await noIdb.get("mem-1"))?.meta.name).toBe("Offline Take");

    const onFallback = vi.fn();
    const { factory } = createMockIndexedDb({
      failOpenWith: new Error("SecurityError: IndexedDB denied in private browsing"),
    });
    const restricted = createIndexedDbVoyageRepository({
      indexedDB: factory,
      onFallback,
    });
    await restricted.save(makeDataset("priv-1", "Private Mode Voyage"));
    expect(restricted.isPersistent()).toBe(false);
    expect(restricted.getLastError()).toContain("SecurityError");
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect((await restricted.list()).map((m) => m.id)).toEqual(["priv-1"]);
  });

  it("handles QuotaExceededError on write by degrading cleanly without unhandled rejection", async () => {
    const onFallback = vi.fn();
    const { factory } = createMockIndexedDb({
      failPutWith: new Error("QuotaExceededError: Storage quota reached"),
    });
    const repo = createIndexedDbVoyageRepository({
      indexedDB: factory,
      onFallback,
    });
    const summary = await repo.save(makeDataset("q-1", "Large Track"));
    expect(summary.id).toBe("q-1");
    expect(repo.isPersistent()).toBe(false);
    expect(repo.getLastError()).toContain("QuotaExceededError");
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect((await repo.get("q-1"))?.meta.name).toBe("Large Track");
  });

  it("filters corrupted IndexedDB records safely on read", async () => {
    const { factory, backing } = createMockIndexedDb();
    const repo = createIndexedDbVoyageRepository({
      dbName: "corrupt-db",
      indexedDB: factory,
    });
    await repo.save(makeDataset("good-1", "Healthy"));
    const datasetsStore = backing.get("corrupt-db")!.get("datasets")!;
    datasetsStore.set("bad-1", {
      id: "bad-1",
      dataset: {
        meta: {
          id: "bad-1",
          name: "Broken",
          source: "recorded",
          durationSec: 1,
          frameCount: 1,
          originGeo: null,
        },
        fieldProvenance: createDefaultFieldProvenance("measured"),
        frames: [{ ...createNeutralTelemetryFrame(), x: Number.NaN }],
      },
    });
    expect(await repo.get("bad-1")).toBeNull();
    expect((await repo.get("good-1"))?.meta.id).toBe("good-1");
  });

  it("persists training scorecards and custom courses in IndexedDB and memory fallback", async () => {
    const { factory } = createMockIndexedDb();
    const repoA = createIndexedDbVoyageRepository({
      dbName: "vela-training-db",
      indexedDB: factory,
    });

    const sc1 = await repoA.saveScorecard(makeScorecard("sc-1", 1000, 78.0));
    const sc2 = await repoA.saveScorecard(makeScorecard("sc-2", 2000, 92.5));
    expect(sc1.totalScore).toBe(78.0);
    expect(sc2.grade).toBe("A");

    await repoA.saveCourse(makeCourse("course-b", "Bravo Triangle"));
    await repoA.saveCourse(makeCourse("course-a", "Alpha Gate"));

    // Second instance verifies persistence across sessions
    const repoB = createIndexedDbVoyageRepository({
      dbName: "vela-training-db",
      indexedDB: factory,
    });
    const scorecards = await repoB.listScorecards();
    expect(scorecards.map((s) => s.id)).toEqual(["sc-2", "sc-1"]); // newest first
    const courses = await repoB.listCourses();
    expect(courses.map((c) => c.id)).toEqual(["course-a", "course-b"]); // name sorted

    expect(await repoB.deleteScorecard("sc-1")).toBe(true);
    expect(await repoB.deleteScorecard("sc-1")).toBe(false);
    expect((await repoB.listScorecards()).map((s) => s.id)).toEqual(["sc-2"]);

    expect(await repoB.deleteCourse("course-a")).toBe(true);
    expect(await repoB.deleteCourse("course-a")).toBe(false);
    expect((await repoB.listCourses()).map((c) => c.id)).toEqual(["course-b"]);

    // Memory fallback parity
    const mem = createMemoryVoyageRepository();
    await mem.saveScorecard(makeScorecard("mem-sc", 3000, 84.0));
    await mem.saveCourse(makeCourse("mem-c", "Local Harbor"));
    expect((await mem.listScorecards()).map((s) => s.id)).toEqual(["mem-sc"]);
    expect((await mem.listCourses()).map((c) => c.id)).toEqual(["mem-c"]);
    expect(await mem.deleteScorecard("mem-sc")).toBe(true);
    expect(await mem.deleteCourse("mem-c")).toBe(true);
    expect(await mem.listScorecards()).toEqual([]);
    expect(await mem.listCourses()).toEqual([]);
  });

  it("preserves autoName across IndexedDB persistence and strips autoName on rename", async () => {
    const { factory } = createMockIndexedDb();
    const repoA = createIndexedDbVoyageRepository({
      dbName: "vela-autoname-db",
      indexedDB: factory,
    });

    const autoName: DatasetAutoName = { kind: "recorded", stamp: "09:15:22" };
    const saved = await repoA.save(
      makeDataset("auto-idb-1", "Recorded simulation 09:15:22", 25, autoName),
    );
    expect(saved.autoName).toEqual(autoName);

    const repoB = createIndexedDbVoyageRepository({
      dbName: "vela-autoname-db",
      indexedDB: factory,
    });
    const listBefore = await repoB.list();
    expect(listBefore[0]?.autoName).toEqual(autoName);
    const loadedBefore = await repoB.get("auto-idb-1");
    expect(loadedBefore?.meta.autoName).toEqual(autoName);

    const renamed = await repoB.rename("auto-idb-1", "Afternoon Harbor Sail");
    expect(renamed?.name).toBe("Afternoon Harbor Sail");
    expect(renamed?.autoName).toBeUndefined();
    expect("autoName" in (renamed ?? {})).toBe(false);

    const listAfter = await repoB.list();
    expect(listAfter[0]?.name).toBe("Afternoon Harbor Sail");
    expect(listAfter[0]?.autoName).toBeUndefined();
    expect("autoName" in (listAfter[0] ?? {})).toBe(false);

    const loadedAfter = await repoB.get("auto-idb-1");
    expect(loadedAfter?.meta.name).toBe("Afternoon Harbor Sail");
    expect(loadedAfter?.meta.autoName).toBeUndefined();
    expect("autoName" in (loadedAfter?.meta ?? {})).toBe(false);
  });

  it("preserves courseId in summaries and datasets across memory and IndexedDB storage", async () => {
    const { factory } = createMockIndexedDb();
    const options = { dbName: "vela-course-id-db", indexedDB: factory };
    const base = makeDataset("harbor-1", "Harbor Run");
    const tagged = { ...base, meta: { ...base.meta, courseId: "course-nearshore-harbor" } };
    const memory = createMemoryVoyageRepository();
    const writer = createIndexedDbVoyageRepository(options);

    for (const [repo, reader] of [
      [memory, memory],
      [writer, createIndexedDbVoyageRepository(options)],
    ] as const) {
      expect((await repo.save(tagged)).courseId).toBe("course-nearshore-harbor");
      await repo.save(makeDataset("plain-1", "Open Water Run"));
      expect((await repo.rename("harbor-1", "Renamed"))?.courseId).toBe("course-nearshore-harbor");

      const summaries = await reader.list();
      expect(summaries.find((s) => s.id === "harbor-1")?.courseId).toBe("course-nearshore-harbor");
      expect((await reader.get("harbor-1"))?.meta.courseId).toBe("course-nearshore-harbor");
      expect("courseId" in (await reader.get("plain-1"))!.meta).toBe(false);
    }
    expect(writer.isPersistent()).toBe(true);
  });
});
