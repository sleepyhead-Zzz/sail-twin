import { BufferAttribute, BufferGeometry, Vector3 } from "three";
import { BOAT_RIG_DIMENSIONS } from "@/contracts";

export type Point = readonly [x: number, y: number, z: number];

/** A flat sail in its pivot's x = 0 plane. The sail shader adds every bit of shape. */
export interface SailPlan {
  readonly tack: Point;
  readonly clew: Point;
  readonly head: Point;
  readonly headChordM: number;
  readonly roachM: number;
}

export interface RigLayout {
  /** In BoatRoot space. */
  readonly rudderPivot: Point;
  readonly mastGroup: Point;
  /** In MastGroup space. */
  readonly boomPivot: Point;
  readonly forestayPivot: Point;
  /** Unit vector up the forestay. */
  readonly forestayAxis: Vector3;
  /** In BoomPivot and ForestayPivot space. */
  readonly mainSail: SailPlan;
  readonly jibSail: SailPlan;
}

const CHORD_SEGMENTS = 24;
const SPAN_SEGMENTS = 32;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Foot and head chords, from which the shader interpolates its camber scale. */
export function sailChords({ tack, clew, headChordM }: SailPlan): [footM: number, headM: number] {
  return [clew[2] - tack[2], headChordM];
}

/** UV is (luff to leech, foot to head). The tangents let the shader rebuild its normals. */
export function createSailGeometry(plan: SailPlan): BufferGeometry {
  const { tack, clew, head, headChordM, roachM } = plan;
  const cols = CHORD_SEGMENTS + 1;
  const rows = SPAN_SEGMENTS + 1;
  const positions = new Float32Array(rows * cols * 3);
  const uvs = new Float32Array(rows * cols * 2);
  /** Per vertex: (y, z) change along the chord, then along the span. */
  const tangents = new Float32Array(rows * cols * 4);
  const indices: number[] = [];
  for (let row = 0; row < rows; row++) {
    const v = row / SPAN_SEGMENTS;
    const luffY = lerp(tack[1], head[1], v);
    const luffZ = lerp(tack[2], head[2], v);
    const leechY = lerp(clew[1], head[1], v);
    const leechZ = lerp(clew[2], head[2] + headChordM, v) + roachM * Math.sin(Math.PI * v);
    const leechSlopeZ = head[2] + headChordM - clew[2] + roachM * Math.PI * Math.cos(Math.PI * v);
    for (let col = 0; col < cols; col++) {
      const u = col / CHORD_SEGMENTS;
      const i = row * cols + col;
      positions[i * 3 + 1] = lerp(luffY, leechY, u);
      positions[i * 3 + 2] = lerp(luffZ, leechZ, u);
      uvs[i * 2] = u;
      uvs[i * 2 + 1] = v;
      tangents[i * 4] = leechY - luffY;
      tangents[i * 4 + 1] = leechZ - luffZ;
      tangents[i * 4 + 2] = lerp(head[1] - tack[1], head[1] - clew[1], u);
      tangents[i * 4 + 3] = lerp(head[2] - tack[2], leechSlopeZ, u);
      if (row < SPAN_SEGMENTS && col < CHORD_SEGMENTS) {
        indices.push(i, i + cols, i + 1, i + 1, i + cols, i + cols + 1);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
  geometry.setAttribute("aTangents", new BufferAttribute(tangents, 4));
  geometry.setIndex(indices);
  return geometry;
}

function jibPlan(stay: Vector3, clew: Point): SailPlan {
  const onStay = (fraction: number): Point => [0, stay.y * fraction, stay.z * fraction];
  return { tack: onStay(0.055), clew, head: onStay(0.94), headChordM: 0.08, roachM: -0.16 };
}

const PROCEDURAL_FORESTAY_Y = 0.9;

function createProceduralRig(): RigLayout {
  const { rudderAxisZ, mastBaseZ, mastHeightM, boomHeightM, boomLengthM } = BOAT_RIG_DIMENSIONS;
  const { forestayTackZ, forestayTopY } = BOAT_RIG_DIMENSIONS;
  const stay = new Vector3(0, forestayTopY - PROCEDURAL_FORESTAY_Y, mastBaseZ - forestayTackZ);
  return {
    rudderPivot: [0, 0, rudderAxisZ],
    mastGroup: [0, 0, mastBaseZ],
    boomPivot: [0, boomHeightM, 0],
    forestayPivot: [0, PROCEDURAL_FORESTAY_Y, forestayTackZ - mastBaseZ],
    forestayAxis: stay.clone().normalize(),
    mainSail: {
      tack: [0, 0.14, 0.12],
      clew: [0, 0.14, boomLengthM - 0.15],
      head: [0, mastHeightM - boomHeightM - 0.35, 0.09],
      headChordM: 0.2,
      roachM: 0.34,
    },
    jibSail: jibPlan(stay, [0, 1.05, 4.35]),
  };
}

export const PROCEDURAL_RIG = createProceduralRig();

type Pivots = Pick<RigLayout, "rudderPivot" | "mastGroup" | "boomPivot" | "forestayPivot">;

/** Forestay hoist on the sailboat.glb mast, in MastGroup space (13.791 m above the waterline). */
export const GLB_FORESTAY_TOP: Point = [0, 12.551, 0.09];

/** Sails cut to the measured spars of sailboat.glb; the pivots come from the model itself. */
export function createGlbRig(pivots: Pivots): RigLayout {
  const [, tackY, tackZ] = pivots.forestayPivot;
  const stay = new Vector3(0, GLB_FORESTAY_TOP[1] - tackY, GLB_FORESTAY_TOP[2] - tackZ);
  return {
    ...pivots,
    forestayAxis: stay.clone().normalize(),
    mainSail: {
      tack: [0, 0.16, 0.05],
      clew: [0, 0.16, 4.8],
      head: [0, 11.91, 0.07],
      headChordM: 0.2,
      roachM: 0.34,
    },
    jibSail: jibPlan(stay, [0, 1.05, 4.05]),
  };
}
