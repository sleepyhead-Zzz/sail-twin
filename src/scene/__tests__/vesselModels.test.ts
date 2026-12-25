import { describe, expect, it } from "vitest";
import { Group, Matrix3, Vector3 } from "three";
import { BOAT_NODE_NAMES } from "@/contracts";
import { VESSEL_PROFILE_IDS, getVesselProfile } from "@/domain";
import { sheetSlack, toBoatSpace } from "../boat/SheetLines";
import { createGlbRig, type Point, type SailPlan } from "../boat/sailGeometry";
import { VESSEL_VISUALS } from "../boat/vesselVisuals";
import {
  BOAT_MIRROR_GLSL,
  boatMirror,
  updateMirrorPose,
  updateMirrorSail,
} from "../ocean/boatMirror";
import { inspectGlbOnDisk, type GlbInspection } from "./helpers/glb";

const REQUIRED_MESHES = [
  BOAT_NODE_NAMES.HullMesh,
  BOAT_NODE_NAMES.KeelMesh,
  BOAT_NODE_NAMES.RudderBladeMesh,
  BOAT_NODE_NAMES.MastMesh,
  BOAT_NODE_NAMES.BoomMesh,
];

function localPivot({ nodes }: GlbInspection, name: string, parent?: string): Point {
  const at = nodes.get(name)!.position.clone();
  if (parent) at.sub(nodes.get(parent)!.position);
  return at.toArray();
}

describe("per-vessel hull models", () => {
  it("gives every vessel class a hull of its own", () => {
    const urls = VESSEL_PROFILE_IDS.map((id) => VESSEL_VISUALS[id].modelUrl);
    expect(new Set(urls).size).toBe(VESSEL_PROFILE_IDS.length);
  });

  it.each(VESSEL_PROFILE_IDS)(
    "%s keeps the node contract, its true size and its budget",
    async (id) => {
      const { modelUrl, hull, rig } = VESSEL_VISUALS[id];
      const glb = await inspectGlbOnDisk(modelUrl);
      for (const name of REQUIRED_MESHES) expect(glb.nodes.get(name)?.hasMesh, name).toBe(true);
      expect(glb.nodes.get(BOAT_NODE_NAMES.RudderBladeMesh)!.parent).toBe(
        BOAT_NODE_NAMES.RudderPivot,
      );
      expect(glb.nodes.get(BOAT_NODE_NAMES.BoomMesh)!.parent).toBe(BOAT_NODE_NAMES.BoomPivot);
      expect(glb.nodes.get(BOAT_NODE_NAMES.BoomPivot)!.parent).toBe(BOAT_NODE_NAMES.MastGroup);
      expect(glb.nodes.get(BOAT_NODE_NAMES.ForestayPivot)!.parent).toBe(BOAT_NODE_NAMES.MastGroup);

      // The model is authored in metres, at the length and draft that the physics sails.
      const { loaM, draftM } = getVesselProfile(id).dimensions;
      expect(2 * hull.halfLengthM).toBeCloseTo(loaM, 6);
      const { min, max } = glb.bounds;
      expect(max.z - min.z).toBeGreaterThan(loaM - 0.1);
      expect(max.z - min.z).toBeLessThan(loaM * 1.2);
      expect(-min.y).toBeGreaterThan(0.85 * draftM);
      expect(-min.y).toBeLessThan(1.15 * draftM);
      expect(max.y).toBeCloseTo(rig.mastTopY, 0);

      expect(glb.triangles).toBeGreaterThan(20_000);
      expect(glb.triangles).toBeLessThan(55_000);
      expect(glb.byteLength).toBeLessThan(1024 * 1024);
      expect(glb.extensionsRequired).toContain("EXT_meshopt_compression");
      expect(glb.extensionsUsed).not.toContain("KHR_draco_mesh_compression");
    },
  );

  it.each(VESSEL_PROFILE_IDS)("%s has sails that fit its own spars", async (id) => {
    const { modelUrl, rig, hull } = VESSEL_VISUALS[id];
    const glb = await inspectGlbOnDisk(modelUrl);
    const { MastGroup, BoomPivot, ForestayPivot, RudderPivot } = BOAT_NODE_NAMES;
    const layout = createGlbRig(
      {
        rudderPivot: localPivot(glb, RudderPivot),
        mastGroup: localPivot(glb, MastGroup),
        boomPivot: localPivot(glb, BoomPivot, MastGroup),
        forestayPivot: localPivot(glb, ForestayPivot, MastGroup),
      },
      rig,
    );
    const { mastGroup, boomPivot, forestayPivot, forestayAxis, mainSail, jibSail } = layout;
    const boomY = mastGroup[1] + boomPivot[1];
    expect(boomY + mainSail.head[1]).toBeLessThan(rig.mastTopY);
    expect(boomY + mainSail.head[1]).toBeGreaterThan(rig.mastTopY - 0.6);
    expect(mainSail.clew[2]).toBeLessThan(rig.boomLengthM);
    // Run up from its pivot, the stay must reach the front of the mast at the hounds.
    const hoist = (rig.forestayTopY - mastGroup[1] - forestayPivot[1]) / forestayAxis.y;
    expect(Math.abs(forestayPivot[2] + forestayAxis.z * hoist)).toBeLessThan(0.15);
    for (const corner of [jibSail.tack, jibSail.head]) {
      expect(new Vector3(...corner).cross(forestayAxis).length()).toBeCloseTo(0, 6);
    }
    // Neither sail may reach past the hull that carries it.
    expect(mastGroup[2] + forestayPivot[2]).toBeGreaterThan(hull.stemZM - 0.4);
    expect(mastGroup[2] + mainSail.clew[2]).toBeLessThan(hull.transomZM + 0.2);
  });
});

describe("sheetSlack", () => {
  it("loads the sheet on the clew's side, hangs the other, and changes hands smoothly", () => {
    expect(sheetSlack(1.2, 1)).toBe(0);
    expect(sheetSlack(1.2, -1)).toBe(1);
    expect(sheetSlack(-1.2, 1)).toBe(1);
    expect(sheetSlack(0, 1)).toBeCloseTo(0.5, 12);
    for (let x = -0.6; x <= 0.6; x += 0.01) {
      expect(sheetSlack(x, 1) + sheetSlack(x, -1)).toBeCloseTo(1, 12);
      expect(Math.abs(sheetSlack(x + 0.01, 1) - sheetSlack(x, 1))).toBeLessThan(0.03);
    }
  });

  it("toBoatSpace refreshes stale ancestor matrices including MastGroup", () => {
    const root = new Group();
    const mast = new Group();
    const boom = new Group();
    root.add(mast);
    mast.add(boom);

    // Move MastGroup and rotate BoomPivot without manually calling updateMatrix first.
    mast.position.set(0, 1.2, -0.8);
    boom.position.set(0, 0.5, 0.1);
    boom.rotation.y = Math.PI / 2;

    const pt = toBoatSpace(new Vector3(0, 0, 2), boom, root);
    expect(pt.x).toBeCloseTo(2, 6);
    expect(pt.y).toBeCloseTo(1.7, 6);
    expect(pt.z).toBeCloseTo(-0.7, 6);
  });
});

describe("boatMirror", () => {
  it("keeps uMirrorAxes orthonormal and scales sail corners to true metres on scaled procedural hulls", () => {
    const scale = 7 / 11;
    const root = new Group();
    const mast = new Group();
    const boom = new Group();
    root.add(mast);
    mast.add(boom);

    root.position.set(10, 0.2, -5);
    root.rotation.set(0.1, 0.7, -0.2);
    root.scale.setScalar(scale);
    mast.position.set(0, 1.0, -0.5);
    boom.position.set(0, 0.5, 0.2);

    updateMirrorPose(root);

    const axes = boatMirror.uniforms.uMirrorAxes.value;
    const product = new Matrix3().copy(axes).transpose().multiply(axes);
    const e = product.elements;
    // R * R^T must equal identity (no inverse-scale distortion of reflections or normals).
    expect(e[0]).toBeCloseTo(1, 6);
    expect(e[4]).toBeCloseTo(1, 6);
    expect(e[8]).toBeCloseTo(1, 6);
    expect(Math.abs(e[1]!)).toBeLessThan(1e-6);
    expect(Math.abs(e[2]!)).toBeLessThan(1e-6);
    expect(Math.abs(e[5]!)).toBeLessThan(1e-6);
    expect(axes.determinant()).toBeCloseTo(1, 6);

    const plan: SailPlan = {
      tack: [0, 0, 0],
      clew: [0, 0, 4],
      head: [0, 10, 0],
      headChordM: 0.4,
      roachM: 0.3,
    };
    updateMirrorSail(0, plan, boom, root);
    const corners = boatMirror.uniforms.uMirrorSails.value;
    // Tack in unscaled BoatRoot metres = scale * (mast + boom) = scale * (0, 1.5, -0.3)
    expect(corners[0]!.x).toBeCloseTo(0, 6);
    expect(corners[0]!.y).toBeCloseTo(1.5 * scale, 6);
    expect(corners[0]!.z).toBeCloseTo(-0.3 * scale, 6);
    // Head midpoint in unscaled metres = scale * (0, 11.5, -0.1)
    expect(corners[2]!.y).toBeCloseTo(11.5 * scale, 6);
    expect(corners[2]!.z).toBeCloseTo(-0.1 * scale, 6);
  });

  it("guards degenerate sail triangles and zero-length hull normals against NaN in GLSL", () => {
    expect(BOAT_MIRROR_GLSL).toContain("float areaLen = length(area);");
    expect(BOAT_MIRROR_GLSL).toContain("if (areaLen < 1e-5)");
    expect(BOAT_MIRROR_GLSL).toContain("float hitLen = length(hit);");
  });
});
