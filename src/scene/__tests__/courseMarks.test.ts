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

interface GlbInspection {
  readonly byteLength: number;
  readonly extensionsUsed: readonly string[];
  readonly extensionsRequired: readonly string[];
  readonly triangles: number;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

async function readPublicBinaryFile(publicModelPath: string): Promise<Uint8Array> {
  const fsModuleId = "node:fs/promises";
  const fs = (await import(/* @vite-ignore */ fsModuleId)) as {
    readFile(fileUrl: URL): Promise<Uint8Array>;
  };
  const fileUrl = new URL(
    `../../../public/${publicModelPath.replace(/^\/+/, "")}`,
    import.meta.url,
  );
  return fs.readFile(fileUrl);
}

async function inspectGlbOnDisk(publicModelPath: string): Promise<GlbInspection> {
  const diskKey = `/public${publicModelPath}`;
  const modelFilesOnDisk = Object.keys(import.meta.glob("/public/models/*"));
  expect(modelFilesOnDisk).toContain(diskKey);

  const bytes = await readPublicBinaryFile(publicModelPath);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // glTF 2.0 binary header: magic "glTF" (0x46546c67), version 2, total byte length.
  expect(view.getUint32(0, true)).toBe(0x46546c67);
  expect(view.getUint32(4, true)).toBe(2);
  expect(view.getUint32(8, true)).toBe(bytes.byteLength);

  const jsonChunkLen = view.getUint32(12, true);
  const jsonChunkType = view.getUint32(16, true);
  expect(jsonChunkType).toBe(0x4e4f534a); // "JSON"

  const jsonText = new TextDecoder().decode(bytes.subarray(20, 20 + jsonChunkLen));
  const gltf = JSON.parse(jsonText) as {
    extensionsUsed?: string[];
    extensionsRequired?: string[];
    accessors: Array<{ count: number; min?: number[]; max?: number[] }>;
    meshes: Array<{
      primitives: Array<{ attributes: Record<string, number>; indices?: number }>;
    }>;
  };

  let triangles = 0;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of gltf.meshes) {
    for (const prim of mesh.primitives) {
      const posAccessor = gltf.accessors[prim.attributes.POSITION!]!;
      if (posAccessor.min && posAccessor.max) {
        for (let axis = 0; axis < 3; axis++) {
          min[axis] = Math.min(min[axis]!, posAccessor.min[axis]!);
          max[axis] = Math.max(max[axis]!, posAccessor.max[axis]!);
        }
      }
      triangles +=
        prim.indices !== undefined
          ? Math.floor(gltf.accessors[prim.indices]!.count / 3)
          : Math.floor(posAccessor.count / 3);
    }
  }

  return {
    byteLength: bytes.byteLength,
    extensionsUsed: gltf.extensionsUsed ?? [],
    extensionsRequired: gltf.extensionsRequired ?? [],
    triangles,
    min,
    max,
  };
}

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

  it("ships valid uncompressed committee-boat.glb and race-mark.glb assets matching dimension and budget specs", async () => {
    const boat = await inspectGlbOnDisk(MARK_MODEL_URLS.committeeBoat);
    expect(boat.byteLength).toBeGreaterThan(10_000);
    expect(boat.byteLength).toBeLessThan(600 * 1024);
    expect(boat.triangles).toBeGreaterThan(500);
    expect(boat.triangles).toBeLessThan(12_000);
    expect(boat.extensionsUsed).not.toContain("KHR_draco_mesh_compression");
    expect(boat.extensionsRequired).not.toContain("KHR_draco_mesh_compression");
    expect(boat.extensionsUsed).not.toContain("EXT_meshopt_compression");
    // LOA ~9.0m along Z (bow -Z, stern +Z), beam ~2.9m (+fenders), waterline strictly crosses y=0.
    const boatLoa = boat.max[2] - boat.min[2];
    const boatBeam = boat.max[0] - boat.min[0];
    expect(boatLoa).toBeGreaterThan(8.5);
    expect(boatLoa).toBeLessThan(9.5);
    expect(boat.min[2]).toBeLessThan(-4.2);
    expect(boat.max[2]).toBeGreaterThan(4.2);
    expect(boatBeam).toBeGreaterThan(2.7);
    expect(boatBeam).toBeLessThan(3.5);
    expect(boat.min[1]).toBeLessThan(-0.5);
    expect(boat.min[1]).toBeGreaterThan(-0.9);
    expect(boat.max[1]).toBeGreaterThan(3.5);

    const raceMark = await inspectGlbOnDisk(MARK_MODEL_URLS.raceMark);
    expect(raceMark.byteLength).toBeGreaterThan(5_000);
    expect(raceMark.byteLength).toBeLessThan(120 * 1024);
    expect(raceMark.triangles).toBeGreaterThan(200);
    expect(raceMark.triangles).toBeLessThan(3_000);
    expect(raceMark.extensionsUsed).not.toContain("KHR_draco_mesh_compression");
    expect(raceMark.extensionsRequired).not.toContain("KHR_draco_mesh_compression");
    expect(raceMark.extensionsUsed).not.toContain("EXT_meshopt_compression");
    // Diameter ~1.4m, height above waterline ~2.8m, underwater ballast ~0.45m, waterline y=0.
    const markDiaX = raceMark.max[0] - raceMark.min[0];
    const markDiaZ = raceMark.max[2] - raceMark.min[2];
    expect(markDiaX).toBeGreaterThan(1.25);
    expect(markDiaX).toBeLessThan(1.6);
    expect(markDiaZ).toBeGreaterThan(1.25);
    expect(markDiaZ).toBeLessThan(1.6);
    expect(raceMark.min[1]).toBeLessThan(-0.35);
    expect(raceMark.min[1]).toBeGreaterThan(-0.6);
    expect(raceMark.max[1]).toBeGreaterThan(2.6);
    expect(raceMark.max[1]).toBeLessThan(3.1);

    // Existing harbor steel buoy remains intact and uncompressed.
    const buoy = await inspectGlbOnDisk(MARK_MODEL_URLS.buoy);
    expect(buoy.byteLength).toBeGreaterThan(5_000);
    expect(buoy.extensionsUsed).not.toContain("KHR_draco_mesh_compression");
  });
});
