import { describe, expect, it } from "vitest";
import { DEFAULT_COURSE_SPEC } from "@/contracts";
import { getCoursePreset } from "@/domain";
import { shouldShowVisualCourseMarks } from "../effects/CourseMarks";

describe("shouldShowVisualCourseMarks", () => {
  it("shows 3D course buoys during Replay debrief of recorded training/sim runs", () => {
    const wl = getCoursePreset("windward-leeward");
    const harbor = getCoursePreset("nearshore-harbor");

    expect(
      shouldShowVisualCourseMarks({
        mode: "replay",
        physicsEngineStatus: "idle",
        source: "recorded",
        courseId: wl.id,
        markCount: wl.marks.length,
        courseOverlayVisible: true,
      }),
    ).toBe(true);

    expect(
      shouldShowVisualCourseMarks({
        mode: "replay",
        physicsEngineStatus: "idle",
        source: "recorded",
        courseId: harbor.id,
        markCount: harbor.marks.length,
        courseOverlayVisible: true,
      }),
    ).toBe(true);
  });

  it("shows buoys on non-default custom/preset courses in replay, but hides default sea marks on generic imports", () => {
    const triangle = getCoursePreset("triangle-regatta");
    expect(
      shouldShowVisualCourseMarks({
        mode: "replay",
        physicsEngineStatus: "idle",
        source: "imported-csv",
        courseId: triangle.id,
        markCount: triangle.marks.length,
        courseOverlayVisible: true,
      }),
    ).toBe(true);

    expect(
      shouldShowVisualCourseMarks({
        mode: "replay",
        physicsEngineStatus: "idle",
        source: "imported-csv",
        courseId: DEFAULT_COURSE_SPEC.id,
        markCount: DEFAULT_COURSE_SPEC.marks.length,
        courseOverlayVisible: true,
      }),
    ).toBe(false);
  });

  it("respects layers.courseOverlay=false in replay and live modes", () => {
    const wl = getCoursePreset("windward-leeward");
    for (const [mode, source] of [
      ["replay", "builtin"],
      ["replay", "recorded"],
      ["live", undefined],
    ] as const) {
      expect(
        shouldShowVisualCourseMarks({
          mode,
          physicsEngineStatus: "idle",
          source,
          courseId: wl.id,
          markCount: wl.marks.length,
          courseOverlayVisible: false,
        }),
      ).toBe(false);
    }
  });

  it("stays visible in simulation/training until Rapier is ready, regardless of courseOverlay toggle", () => {
    const wl = getCoursePreset("windward-leeward");
    expect(
      shouldShowVisualCourseMarks({
        mode: "training",
        physicsEngineStatus: "loading",
        source: "recorded",
        courseId: wl.id,
        markCount: wl.marks.length,
        courseOverlayVisible: false,
      }),
    ).toBe(true);

    expect(
      shouldShowVisualCourseMarks({
        mode: "training",
        physicsEngineStatus: "ready",
        source: "recorded",
        courseId: wl.id,
        markCount: wl.marks.length,
        courseOverlayVisible: true,
      }),
    ).toBe(false);

    expect(
      shouldShowVisualCourseMarks({
        mode: "simulation",
        physicsEngineStatus: "idle",
        source: undefined,
        courseId: wl.id,
        markCount: 0,
        courseOverlayVisible: true,
      }),
    ).toBe(false);
  });
});
