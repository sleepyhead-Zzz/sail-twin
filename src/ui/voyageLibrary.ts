import {
  exportDataset,
  getDefaultVoyageRepository,
  type ResilientVoyageRepository,
} from "@/adapters";
import type { CourseSpec, ExportFormat, MissionScorecard, TelemetryDataset } from "@/contracts";
import { useAppStore } from "@/store";

export interface HydrateVoyageResult {
  readonly loadedCount: number;
  readonly scorecardCount: number;
  readonly courseCount: number;
  readonly persistent: boolean;
  readonly error: string | null;
}

const MIME_BY_FORMAT: Readonly<Record<ExportFormat, string>> = {
  json: "application/json",
  csv: "text/csv;charset=utf-8",
  gpx: "application/gpx+xml",
};

function sanitizeFileSlug(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "vela-sim-voyage";
}

/** Loads locally persisted voyages, scorecards, and custom courses from IndexedDB into the store. */
export async function hydrateVoyageLibrary(
  repo: ResilientVoyageRepository = getDefaultVoyageRepository(),
): Promise<HydrateVoyageResult> {
  let loadedCount = 0;
  let scorecardCount = 0;
  let courseCount = 0;
  try {
    const summaries = await repo.list();
    for (const summary of summaries) {
      const dataset = await repo.get(summary.id);
      if (dataset && dataset.frames.length > 0) {
        useAppStore.getState().upsertPersistedDataset(dataset);
        loadedCount++;
      }
    }
    const storedScorecards = await repo.listScorecards();
    if (storedScorecards.length > 0) {
      useAppStore.getState().setScorecardHistory(storedScorecards.map((rec) => rec.scorecard));
      scorecardCount = storedScorecards.length;
    }
    const storedCourses = await repo.listCourses();
    if (storedCourses.length > 0) {
      useAppStore.getState().setCustomCourses(storedCourses);
      courseCount = storedCourses.length;
    }
  } catch (error) {
    console.warn("Could not hydrate voyage library", error);
  }
  return {
    loadedCount,
    scorecardCount,
    courseCount,
    persistent: repo.isPersistent(),
    error: repo.getLastError(),
  };
}

/** Persists a non-builtin, non-empty dataset into the local VoyageRepository. */
export async function persistVoyage(
  dataset: TelemetryDataset,
  repo: ResilientVoyageRepository = getDefaultVoyageRepository(),
): Promise<boolean> {
  if (dataset.meta.source === "builtin" || dataset.frames.length === 0) return false;
  try {
    await repo.save(dataset);
    return true;
  } catch (error) {
    console.warn("Could not persist voyage", error);
    return false;
  }
}

/** Renames a voyage in both Zustand store and persistent storage. */
export async function renameVoyage(
  id: string,
  nextName: string,
  repo: ResilientVoyageRepository = getDefaultVoyageRepository(),
): Promise<boolean> {
  const trimmed = nextName.trim();
  if (!trimmed) return false;
  const updated = useAppStore.getState().renameDataset(id, trimmed);
  if (!updated) return false;
  try {
    await repo.rename(id, trimmed);
  } catch (error) {
    console.warn("Could not rename persisted voyage", error);
  }
  return true;
}

/** Deletes a non-builtin voyage from both Zustand store and persistent storage. */
export async function deleteVoyage(
  id: string,
  repo: ResilientVoyageRepository = getDefaultVoyageRepository(),
): Promise<boolean> {
  const target = useAppStore.getState().datasetRegistry.find((entry) => entry.meta.id === id);
  if (!target || target.meta.source === "builtin") return false;
  useAppStore.getState().removeDataset(id);
  try {
    await repo.delete(id);
  } catch (error) {
    console.warn("Could not delete persisted voyage", error);
  }
  return true;
}

/** Persists a mission scorecard in IndexedDB. */
export async function persistScorecard(
  scorecard: MissionScorecard,
  repo: ResilientVoyageRepository = getDefaultVoyageRepository(),
): Promise<boolean> {
  try {
    await repo.saveScorecard(scorecard);
    return true;
  } catch (error) {
    console.warn("Could not persist mission scorecard", error);
    return false;
  }
}

/** Saves a custom course to both Zustand store and IndexedDB. */
export async function persistCustomCourse(
  course: CourseSpec,
  repo: ResilientVoyageRepository = getDefaultVoyageRepository(),
): Promise<boolean> {
  useAppStore.getState().saveCustomCourse(course);
  try {
    await repo.saveCourse(course);
    return true;
  } catch (error) {
    console.warn("Could not persist custom course", error);
    return false;
  }
}

/** Deletes a custom course from both Zustand store and IndexedDB. */
export async function removeCustomCourse(
  courseId: string,
  repo: ResilientVoyageRepository = getDefaultVoyageRepository(),
): Promise<boolean> {
  useAppStore.getState().deleteCustomCourse(courseId);
  try {
    return await repo.deleteCourse(courseId);
  } catch (error) {
    console.warn("Could not delete persisted custom course", error);
    return false;
  }
}

/** Serializes a dataset as JSON, CSV, or GPX 1.1 and triggers a browser file download. */
export function downloadDatasetAs(dataset: TelemetryDataset, format: ExportFormat): boolean {
  if (dataset.frames.length === 0) return false;
  const payload = exportDataset(dataset, format);
  const url = URL.createObjectURL(new Blob([payload], { type: MIME_BY_FORMAT[format] }));
  const link = document.createElement("a");
  link.href = url;
  const stamp = new Date().toISOString().replaceAll(":", "-").slice(0, 19);
  link.download = `${sanitizeFileSlug(dataset.meta.name)}-${stamp}.${format}`;
  link.click();
  URL.revokeObjectURL(url);
  return true;
}
