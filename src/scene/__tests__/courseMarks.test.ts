import { createElement } from "react";
import { act } from "@react-three/fiber";
import { BoxGeometry, CylinderGeometry, Group, Mesh, PlaneGeometry, PointLight } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_COURSE_SPEC,
  type AppMode,
  type CourseMarkRole,
  type TelemetryDatasetMeta,
} from "@/contracts";
import { getCoursePreset } from "@/domain";
import { useAppStore } from "@/store";
import { shouldShowVisualCourseMarks } from "../effects/CourseMarks";
import {
  BUOY_WAVE_TILT_FOLLOW,
  COMMITTEE_BOAT_WAVE_TILT_FOLLOW,
  MARK_MODEL_URLS,
  applyMarkWaveTilt,
  resolveMarkHeadingRad,
  resolveMarkModelUrl,
  resolveMarkThreeYawRad,
  resolveMarkWaveTiltFollow,
} from "../effects/markAssets";
import { NearshoreHarbor } from "../world/harbor/NearshoreHarbor";
import { inspectGlbOnDisk } from "./helpers/glb";
import { mountHeadlessR3f } from "./helpers/headlessR3f";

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
    const mounted = await mountHeadlessR3f(createElement(NearshoreHarbor), {
      BoxGeometry,
      CylinderGeometry,
      Group,
      Mesh,
      PlaneGeometry,
      PointLight,
    });
    const drawnCount = async (mode: AppMode, activeDatasetMeta: TelemetryDatasetMeta | null) => {
      await act(async () => useAppStore.setState({ mode, activeDatasetMeta }));
      const group = mounted.scene.getObjectByName("NearshoreHarborRoot");
      return group?.children.length ?? 0;
    };

    expect(await drawnCount("live", inHarbor)).toBe(0);
    expect(await drawnCount("replay", openWater)).toBe(0);
    expect(await drawnCount("replay", null)).toBe(0);
    expect(await drawnCount("replay", inHarbor)).toBe(harbor.obstacles.length);
    expect(await drawnCount("simulation", openWater)).toBe(harbor.obstacles.length);
    expect(await drawnCount("training", null)).toBe(harbor.obstacles.length);
    await mounted.unmount();
  });
});

describe("markAssets role routing and Tier-1 GLB verification", () => {
  it("routes all 7 CourseMarkRole variants to the expected .glb asset", () => {
    const expectedByRole: Record<CourseMarkRole, string> = {
      "start-committee": MARK_MODEL_URLS.committeeBoat,
      windward: MARK_MODEL_URLS.raceMark,
      wing: MARK_MODEL_URLS.raceMark,
      leeward: MARK_MODEL_URLS.raceMark,
      channel: MARK_MODEL_URLS.buoy,
      "start-pin": MARK_MODEL_URLS.buoy,
      custom: MARK_MODEL_URLS.buoy,
    };

    for (const [role, expectedUrl] of Object.entries(expectedByRole) as [
      CourseMarkRole,
      string,
    ][]) {
      expect(resolveMarkModelUrl(role), `role=${role}`).toBe(expectedUrl);
    }
  });

  it("damps wave-slope tilt for moored committee boats and maps heading to Three.js yaw", () => {
    expect(resolveMarkWaveTiltFollow("start-committee")).toBe(COMMITTEE_BOAT_WAVE_TILT_FOLLOW);
    expect(resolveMarkWaveTiltFollow("windward")).toBe(BUOY_WAVE_TILT_FOLLOW);
    expect(resolveMarkWaveTiltFollow("channel")).toBe(BUOY_WAVE_TILT_FOLLOW);
    expect(COMMITTEE_BOAT_WAVE_TILT_FOLLOW).toBeLessThan(BUOY_WAVE_TILT_FOLLOW);

    const boatRot = { x: 0, z: 0 };
    const buoyRot = { x: 0, z: 0 };
    const slope = { slopeX: 0.25, slopeZ: -0.18 };
    applyMarkWaveTilt(boatRot, slope, resolveMarkWaveTiltFollow("start-committee"));
    applyMarkWaveTilt(buoyRot, slope, resolveMarkWaveTiltFollow("windward"));
    expect(Math.abs(boatRot.x)).toBeLessThan(Math.abs(buoyRot.x));
    expect(Math.abs(boatRot.z)).toBeLessThan(Math.abs(buoyRot.z));
    expect(boatRot.x).toBeCloseTo(-Math.atan(slope.slopeZ) * COMMITTEE_BOAT_WAVE_TILT_FOLLOW, 12);
    expect(boatRot.z).toBeCloseTo(Math.atan(slope.slopeX) * COMMITTEE_BOAT_WAVE_TILT_FOLLOW, 12);

    expect(resolveMarkHeadingRad({ role: "start-committee" })).toBe(0);
    expect(resolveMarkThreeYawRad({ role: "start-committee", headingRad: Math.PI / 4 })).toBe(
      -Math.PI / 4,
    );
  });

  it("ships mark models at true scale and within budget, compressed with Meshopt but never Draco", async () => {
    const boat = await inspectGlbOnDisk(MARK_MODEL_URLS.committeeBoat);
    expect(boat.byteLength).toBeGreaterThan(10_000);
    expect(boat.byteLength).toBeLessThan(600 * 1024);
    expect(boat.triangles).toBeGreaterThan(500);
    expect(boat.triangles).toBeLessThan(12_000);
    expect(boat.extensionsUsed).not.toContain("KHR_draco_mesh_compression");
    expect(boat.extensionsRequired).not.toContain("KHR_draco_mesh_compression");
    expect(boat.extensionsRequired).toContain("EXT_meshopt_compression");
    // LOA ~9.0m along Z (bow -Z, stern +Z), beam ~2.9m (+fenders), waterline strictly crosses y=0.
    const boatLoa = boat.bounds.max.z - boat.bounds.min.z;
    const boatBeam = boat.bounds.max.x - boat.bounds.min.x;
    expect(boatLoa).toBeGreaterThan(8.5);
    expect(boatLoa).toBeLessThan(9.5);
    expect(boat.bounds.min.z).toBeLessThan(-4.2);
    expect(boat.bounds.max.z).toBeGreaterThan(4.2);
    expect(boatBeam).toBeGreaterThan(2.7);
    expect(boatBeam).toBeLessThan(3.5);
    expect(boat.bounds.min.y).toBeLessThan(-0.5);
    expect(boat.bounds.min.y).toBeGreaterThan(-0.9);
    expect(boat.bounds.max.y).toBeGreaterThan(3.5);

    const raceMark = await inspectGlbOnDisk(MARK_MODEL_URLS.raceMark);
    expect(raceMark.byteLength).toBeGreaterThan(5_000);
    expect(raceMark.byteLength).toBeLessThan(120 * 1024);
    expect(raceMark.triangles).toBeGreaterThan(200);
    expect(raceMark.triangles).toBeLessThan(3_000);
    expect(raceMark.extensionsUsed).not.toContain("KHR_draco_mesh_compression");
    expect(raceMark.extensionsRequired).not.toContain("KHR_draco_mesh_compression");
    expect(raceMark.extensionsRequired).toContain("EXT_meshopt_compression");
    // Diameter ~1.4m, height above waterline ~2.8m, underwater ballast ~0.45m, waterline y=0.
    const markDiaX = raceMark.bounds.max.x - raceMark.bounds.min.x;
    const markDiaZ = raceMark.bounds.max.z - raceMark.bounds.min.z;
    expect(markDiaX).toBeGreaterThan(1.25);
    expect(markDiaX).toBeLessThan(1.6);
    expect(markDiaZ).toBeGreaterThan(1.25);
    expect(markDiaZ).toBeLessThan(1.6);
    expect(raceMark.bounds.min.y).toBeLessThan(-0.35);
    expect(raceMark.bounds.min.y).toBeGreaterThan(-0.6);
    expect(raceMark.bounds.max.y).toBeGreaterThan(2.6);
    expect(raceMark.bounds.max.y).toBeLessThan(3.1);

    // The harbour buoy floats at y = 0.
    const buoy = await inspectGlbOnDisk(MARK_MODEL_URLS.buoy);
    expect(buoy.byteLength).toBeGreaterThan(5_000);
    expect(buoy.bounds.min.y).toBeLessThan(0);
    expect(buoy.bounds.max.y).toBeGreaterThan(1);
    expect(buoy.triangles).toBeLessThan(5_000);
    expect(buoy.extensionsRequired).toContain("EXT_meshopt_compression");
    expect(buoy.extensionsUsed).not.toContain("KHR_draco_mesh_compression");
  });
});
