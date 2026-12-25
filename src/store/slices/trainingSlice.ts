import { DEFAULT_COURSE_SPEC } from "@/contracts";
import type { AppSliceCreator, TrainingActions } from "./types";

function upsertById<T extends { readonly id: string }>(
  items: readonly T[],
  item: T,
  prepend = false,
): readonly T[] {
  const index = items.findIndex((entry) => entry.id === item.id);
  if (index === -1) return prepend ? [item, ...items] : [...items, item];
  const next = items.slice();
  next[index] = item;
  return next;
}

export const createTrainingSlice: AppSliceCreator<TrainingActions> = (set) => ({
  setActiveCourse: (activeCourse) => set({ activeCourse }),
  saveCustomCourse: (course) =>
    set(({ customCourses }) => ({ customCourses: upsertById(customCourses, course) })),
  deleteCustomCourse: (courseId) =>
    set((state) => ({
      customCourses: state.customCourses.filter((c) => c.id !== courseId),
      activeCourse: state.activeCourse.id === courseId ? DEFAULT_COURSE_SPEC : state.activeCourse,
    })),
  setCustomCourses: (customCourses) => set({ customCourses }),

  setActiveMission: (activeMissionId) => set({ activeMissionId, trainingHudCollapsed: false }),
  setMissionStatus: (missionStatus) =>
    set((state) => ({
      missionStatus,
      trainingHudCollapsed:
        missionStatus === "running" || missionStatus === "idle"
          ? false
          : state.trainingHudCollapsed,
    })),
  setActiveScorecard: (activeScorecard) => set({ activeScorecard }),
  addScorecardHistory: (scorecard) =>
    set(({ scorecardHistory }) => ({
      scorecardHistory: upsertById(scorecardHistory, scorecard, true),
    })),
  setScorecardHistory: (scorecardHistory) => set({ scorecardHistory }),
});
