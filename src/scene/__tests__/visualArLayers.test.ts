import { createElement } from "react";
import { act, createRoot, extend } from "@react-three/fiber";
import { Group, Mesh, Object3D, Quaternion, Vector3, type WebGLRenderer } from "three";
import { BOAT_RIG_DIMENSIONS, DEG_TO_RAD, createNeutralTelemetryFrame } from "@/contracts";
import { computeOptimalVmgAngles, getVesselProfile, shortestAngleDelta } from "@/domain";
import { forceChannel, telemetryChannel, useAppStore } from "@/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GHOST_HOLO_FRAGMENT_GLSL, createGhostSternCapGeometry } from "../boat/GhostSailboat";
import {
  AIRFLOW_FRAGMENT_GLSL,
  AIRFLOW_VERTEX_GLSL,
  airflowRibbonCountForQuality,
} from "../effects/AirflowStreamlines";
import {
  FORCE_VECTOR_MAX_LENGTH_M,
  FORCE_VECTOR_MIN_LENGTH_M,
  FORCE_VECTOR_MIN_NEWTONS,
  ForceVectors3D,
  computeForceArrowLengthM,
  poseForceArrow,
} from "../effects/ForceVectors3D";
import {
  computeTacticalArcBearingsInto,
  createTacticalArcBearings,
} from "../effects/TacticalBowArc";
import { SKY_FRAGMENT_GLSL } from "../sky/SkyDome";

const initialState = useAppStore.getInitialState();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAppStore.setState(initialState, true);
  telemetryChannel.reset();
  forceChannel.clear();
});

describe("Dusk smooth starfield GLSL (SkyDome)", () => {
  it("replaces blocky 3D voxel cells with smooth anti-aliased radial stars and uTime twinkle", () => {
    expect(SKY_FRAGMENT_GLSL).not.toContain("floor(dir * 260.0)");
    expect(SKY_FRAGMENT_GLSL).toContain("uniform float uTime");
    expect(SKY_FRAGMENT_GLSL).toContain("smoothstep");
    expect(SKY_FRAGMENT_GLSL).toContain("twinkle");
    expect(SKY_FRAGMENT_GLSL).toContain("length(local - jitter)");
  });
});

describe("GhostSailboat closed transom & cockpit stern seal", () => {
  it("builds a finite, outward-wound stern transom and cockpit deck cap covering the stern bounds", () => {
    const geom = createGhostSternCapGeometry();
    const pos = geom.getAttribute("position");
    const norm = geom.getAttribute("normal");
    const index = geom.getIndex();

    expect(pos.count).toBeGreaterThan(80);
    expect(index).not.toBeNull();
    expect(index!.count).toBeGreaterThan(150);

    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxAbsX = 0;
    let transomPositiveZNormals = 0;
    let deckCapPositiveYNormals = 0;

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const nx = norm.getX(i);
      const ny = norm.getY(i);
      const nz = norm.getZ(i);
      expect(Number.isFinite(x + y + z + nx + ny + nz)).toBe(true);
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      if (Math.abs(x) > maxAbsX) maxAbsX = Math.abs(x);
      if (z > BOAT_RIG_DIMENSIONS.sternZ - 0.4 && nz > 0.5) transomPositiveZNormals++;
      if (z >= 1.2 && z <= 4.55 && ny > 0.7) deckCapPositiveYNormals++;
    }

    // Covers both the cockpit opening (1.25..4.5) and the transom stern face (~5.5m).
    expect(minZ).toBeCloseTo(1.25, 2);
    expect(maxZ).toBeGreaterThanOrEqual(BOAT_RIG_DIMENSIONS.sternZ);
    expect(maxAbsX).toBeGreaterThan(0.9);
    expect(transomPositiveZNormals).toBeGreaterThan(10);
    expect(deckCapPositiveYNormals).toBeGreaterThan(50);

    expect(GHOST_HOLO_FRAGMENT_GLSL).toContain("fresnel");
    geom.dispose();
  });
});

describe("AirflowStreamlines quality tiers & shaders", () => {
  it("scales ribbon count across graphics quality tiers (low=4, medium=8, high=12)", () => {
    expect(airflowRibbonCountForQuality("low")).toBe(4);
    expect(airflowRibbonCountForQuality("medium")).toBe(8);
    expect(airflowRibbonCountForQuality("high")).toBe(12);
  });

  it("drives streamlines from live uTime, uWindSpeed, uCamber, and uLuff uniforms", () => {
    expect(AIRFLOW_VERTEX_GLSL).toContain("uniform float uTime");
    expect(AIRFLOW_VERTEX_GLSL).toContain("uniform float uCamber");
    expect(AIRFLOW_VERTEX_GLSL).toContain("uniform float uLuff");
    expect(AIRFLOW_FRAGMENT_GLSL).toContain("uniform float uTime");
    expect(AIRFLOW_FRAGMENT_GLSL).toContain("uniform float uWindSpeed");
  });
});

describe("ForceVectors3D scaling, dead-calm NaN safety & live rendering", () => {
  it("returns 0 length below 50 N or for non-finite inputs and scales monotonically above 50 N", () => {
    for (const calm of [0, 0.001, 10, 49.99, -500, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(computeForceArrowLengthM(calm)).toBe(0);
    }

    const samples = [FORCE_VECTOR_MIN_NEWTONS, 200, 1000, 4000, 12000, 20000];
    const lengths = samples.map((f) => computeForceArrowLengthM(f));
    expect(lengths[0]).toBeCloseTo(FORCE_VECTOR_MIN_LENGTH_M, 6);
    expect(lengths[lengths.length - 1]).toBeCloseTo(FORCE_VECTOR_MAX_LENGTH_M, 6);

    for (let i = 1; i < lengths.length; i++) {
      expect(lengths[i]!).toBeGreaterThan(lengths[i - 1]!);
    }
    // Extreme force clamps cleanly at max length.
    expect(computeForceArrowLengthM(500_000)).toBeCloseTo(FORCE_VECTOR_MAX_LENGTH_M, 6);
  });

  it("hides and zeroes arrows in dead calm or NaN vectors, and orients finite forces safely", () => {
    const arrow = new Group();
    arrow.add(new Mesh());
    arrow.add(new Mesh());
    const dir = new Vector3();
    const quat = new Quaternion();

    // Dead calm & NaN must never yield NaN transforms.
    for (const vec of [
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 20 },
      { x: Number.NaN, y: 500, z: 0 },
    ]) {
      expect(poseForceArrow(arrow, vec, dir, quat)).toBe(0);
      expect(arrow.visible).toBe(false);
      expect(arrow.scale.x).toBe(0);
      expect(
        Number.isFinite(
          arrow.quaternion.x + arrow.quaternion.y + arrow.quaternion.z + arrow.quaternion.w,
        ),
      ).toBe(true);
    }

    // Anti-parallel downward (-Y) force must produce a valid 180° quaternion without NaN.
    const downLen = poseForceArrow(arrow, { x: 0, y: -3000, z: 0 }, dir, quat);
    expect(downLen).toBeGreaterThan(FORCE_VECTOR_MIN_LENGTH_M);
    expect(arrow.visible).toBe(true);
    const pointed = new Vector3(0, 1, 0).applyQuaternion(arrow.quaternion);
    expect(pointed.y).toBeCloseTo(-1, 5);

    // Forward -Z drive force aligns arrow +Y along -Z.
    const fwdLen = poseForceArrow(arrow, { x: 0, y: 0, z: -2500 }, dir, quat);
    expect(fwdLen).toBeGreaterThan(FORCE_VECTOR_MIN_LENGTH_M);
    const fwdDir = new Vector3(0, 1, 0).applyQuaternion(arrow.quaternion);
    expect(fwdDir.z).toBeCloseTo(-1, 5);
  });

  it("renders ForceVectors3D from forceChannel with zero Zustand setState calls in useFrame", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    extend({ Object3D, Group, Mesh });
    const canvas = Object.assign(new EventTarget(), { width: 1, height: 1 });
    const root = createRoot(canvas as unknown as HTMLCanvasElement);
    await root.configure({
      frameloop: "never",
      size: { width: 1, height: 1, top: 0, left: 0 },
      gl: { render() {}, setSize() {}, setPixelRatio() {} } as unknown as WebGLRenderer,
    });

    useAppStore.getState().setLayers({ forceVectors: true });
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({ x: 10, z: -20, headingRad: 0, trueWindSpeedMps: 8 }),
    );
    forceChannel.publish(
      { x: 0, y: 0, z: -2200 },
      { x: -3400, y: 0, z: 0 },
      { x: 3100, y: 0, z: 0 },
      { x: -6, y: 0, z: 5 },
      true,
    );

    const store = await act(async () => root.render(createElement(ForceVectors3D)));
    const setStateSpy = vi.spyOn(useAppStore, "setState");
    await act(async () => store.getState().advance(0.05));
    expect(setStateSpy).not.toHaveBeenCalled();

    const drive = store.getState().scene.getObjectByName("ForceArrow-SailDrive");
    const side = store.getState().scene.getObjectByName("ForceArrow-SailSide");
    const keel = store.getState().scene.getObjectByName("ForceArrow-KeelSide");
    expect(drive?.visible).toBe(true);
    expect(side?.visible).toBe(true);
    expect(keel?.visible).toBe(true);

    // Clearing forceChannel (calm / inactive) hides all three arrows cleanly.
    forceChannel.clear();
    await act(async () => store.getState().advance(0.1));
    expect(drive?.visible).toBe(false);
    expect(side?.visible).toBe(false);
    expect(keel?.visible).toBe(false);

    await act(async () => root.unmount());
  });
});

describe("TacticalBowArc no-go alignment & VMG targets", () => {
  it("aligns No-Go Zone sector to trueWindDirRad ± vessel.noGoRad and matches optimal VMG angles", () => {
    const vessel = getVesselProfile("racer-11m");
    const windDir = 350 * DEG_TO_RAD;
    const out = createTacticalArcBearings();
    const optimal = computeOptimalVmgAngles(vessel, 8);

    // Heading 5° is only 15° from wind at 350° -> strictly inside No-Go Zone across North wrap!
    computeTacticalArcBearingsInto(out, windDir, 5 * DEG_TO_RAD, vessel, 8);
    expect(out.noGoCenterRad).toBeCloseTo(windDir, 6);
    expect(out.noGoHalfRad).toBeCloseTo(vessel.noGoRad, 6);
    expect(out.upwindTwaRad).toBeCloseTo(optimal.upwindTwaRad, 6);
    expect(out.downwindTwaRad).toBeCloseTo(optimal.downwindTwaRad, 6);
    expect(out.inNoGoZone).toBe(true);
    expect(Math.abs(shortestAngleDelta(windDir, out.upwindStbdRad))).toBeCloseTo(
      optimal.upwindTwaRad,
      6,
    );
    expect(Math.abs(shortestAngleDelta(windDir, out.upwindPortRad))).toBeCloseTo(
      optimal.upwindTwaRad,
      6,
    );

    // Heading 65° is 75° from wind at 350° -> safely outside No-Go Zone.
    computeTacticalArcBearingsInto(out, windDir, 65 * DEG_TO_RAD, vessel, 8);
    expect(out.inNoGoZone).toBe(false);

    // Steady-state calls within the same (vessel.id, Math.round(tws * 4)) bucket stay cached O(1).
    expect(out.cachedVesselId).toBe(vessel.id);
    expect(out.cachedTwsBucket).toBe(32);
    const cachedUpwind = out.upwindTwaRad;
    computeTacticalArcBearingsInto(out, windDir + 0.2, 65 * DEG_TO_RAD, vessel, 8.05);
    expect(out.cachedTwsBucket).toBe(32);
    expect(out.upwindTwaRad).toBe(cachedUpwind);

    // Switching vessel or wind speed bucket invalidates and refreshes the cache accurately.
    const cruiser = getVesselProfile("cruiser-13m");
    computeTacticalArcBearingsInto(out, windDir, 65 * DEG_TO_RAD, cruiser, 14);
    expect(out.cachedVesselId).toBe("cruiser-13m");
    expect(out.cachedTwsBucket).toBe(56);
    const cruiserOpt = computeOptimalVmgAngles(cruiser, 14);
    expect(out.upwindTwaRad).toBeCloseTo(cruiserOpt.upwindTwaRad, 6);
    expect(out.downwindTwaRad).toBeCloseTo(cruiserOpt.downwindTwaRad, 6);
  });
});
