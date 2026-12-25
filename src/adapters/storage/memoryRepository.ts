import type {
  CourseSpec,
  MissionScorecard,
  StoredScorecardRecord,
  StoredVoyageRecord,
  TelemetryDataset,
  VoyageSummaryMeta,
} from "@/contracts";
import {
  buildSummary,
  cloneCourse,
  cloneDataset,
  cloneStoredScorecard,
  cloneSummary,
  sortCourses,
  sortScorecards,
  sortSummaries,
  stripAutoName,
  toStoredScorecard,
  type ResilientVoyageRepository,
} from "./validators";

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
