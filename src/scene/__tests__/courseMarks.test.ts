import { createElement } from "react";
import { act, createRoot, extend } from "@react-three/fiber";
import {
  BoxGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  PlaneGeometry,
  PointLight,
  type WebGLRenderer,
} from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COURSE_SPEC, type AppMode, type TelemetryDatasetMeta } from "@/contracts";
import { getCoursePreset } from "@/domain";
import { useAppStore } from "@/store";
import { shouldShowVisualCourseMarks } from "../effects/CourseMarks";
import { NearshoreHarbor } from "../world/NearshoreHarbor";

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

describe("NearshoreHarbor visibility", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useAppStore.setState(useAppStore.getInitialState(), true);
  });

  it("draws harbor structures only in physics modes and for a replay sailed in the harbor", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    extend({ BoxGeometry, CylinderGeometry, Group, Mesh, PlaneGeometry, PointLight });
    const canvas = Object.assign(new EventTarget(), { width: 1, height: 1 });
    const root = createRoot(canvas as unknown as HTMLCanvasElement);
    await root.configure({
      frameloop: "never",
      size: { width: 1, height: 1, top: 0, left: 0 },
      gl: { render() {}, setSize() {}, setPixelRatio() {} } as unknown as WebGLRenderer,
    });
    const harbor = getCoursePreset("nearshore-harbor");
    const openWater: TelemetryDatasetMeta = {
      id: "open-water",
      name: "Open water",
      source: "builtin",
      durationSec: 1,
      frameCount: 2,
      originGeo: null,
    };
    const inHarbor = { ...openWater, id: "harbor-run", courseId: harbor.id };
    useAppStore.setState({ activeCourse: harbor, mode: "live", activeDatasetMeta: inHarbor });
    const store = await act(async () => root.render(createElement(NearshoreHarbor)));
    const drawnCount = async (mode: AppMode, activeDatasetMeta: TelemetryDatasetMeta | null) => {
      await act(async () => useAppStore.setState({ mode, activeDatasetMeta }));
      const group = store.getState().scene.getObjectByName("NearshoreHarborRoot");
      return group?.children.length ?? 0;
    };

    expect(await drawnCount("live", inHarbor)).toBe(0);
    expect(await drawnCount("replay", openWater)).toBe(0);
    expect(await drawnCount("replay", null)).toBe(0);
    expect(await drawnCount("replay", inHarbor)).toBe(harbor.obstacles.length);
    expect(await drawnCount("simulation", openWater)).toBe(harbor.obstacles.length);
    expect(await drawnCount("training", null)).toBe(harbor.obstacles.length);
    await act(async () => root.unmount());
  });
});
