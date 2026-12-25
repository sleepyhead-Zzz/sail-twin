import { BufferGeometry, Float32BufferAttribute, Vector3 } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { BOAT_RIG_DIMENSIONS } from "@/contracts";

/*
 * Boat-local lofting: bow -Z, starboard +X, waterline y = 0.
 * Stations run bow to stern (s in [0, 1]); sections run from the canoe-body keel up to the sheer.
 */

const { loaM, bowZ, sternZ, beamM, freeboardM, waterlineY } = BOAT_RIG_DIMENSIONS;

const MAX_BEAM_S = 0.6;
export const CANOE_DEPTH_M = 0.55;
const BOOTSTRIPE_M = 0.13;
const DECK_CROWN_M = 0.06;

export const COCKPIT = {
  startZ: 1.25,
  endZ: 4.5,
  halfWidth: 0.92,
  soleY: 0.55,
  benchY: 0.95,
} as const;
const COACHROOF = { startZ: -3, endZ: COCKPIT.startZ, halfWidth: 0.98, heightM: 0.42 } as const;

/** Material slots of the hull geometry, in group order. */
export const HULL_MATERIAL_SLOTS = ["antifouling", "bootstripe", "topsides"] as const;
/** Material slots of the cockpit geometry, in group order. */
export const COCKPIT_MATERIAL_SLOTS = ["teak", "fiberglass"] as const;

export type Point = readonly [x: number, y: number, z: number];

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function stationAt(z: number): number {
  return (z - bowZ) / loaM;
}

function maxHalfBeam(s: number): number {
  const fore = Math.max(0, 1 - s / MAX_BEAM_S);
  const aft = Math.max(0, (s - MAX_BEAM_S) / (1 - MAX_BEAM_S));
  return (beamM / 2) * (1 - fore ** 2.1) * (1 - 0.26 * aft * aft);
}

export function sheerY(s: number): number {
  return waterlineY + freeboardM + 0.16 * Math.max(0, 1 - s / 0.62) ** 2;
}

export function canoeKeelY(s: number): number {
  const deepest = 0.45;
  const depth =
    s < deepest
      ? lerp(CANOE_DEPTH_M, 0.14, (1 - s / deepest) ** 2)
      : lerp(CANOE_DEPTH_M, 0.12, ((s - deepest) / (1 - deepest)) ** 1.6);
  return waterlineY - depth;
}

/** V-shaped flared bow sections blend into a rounded bilge with tumblehome amidships. */
function halfBeamAt(s: number, y: number): number {
  const fullness = smoothstep(0.25, 0.6, s);
  const top = sheerY(s);
  const bottom = canoeKeelY(s);
  const widestY = lerp(top, waterlineY + 0.5 * freeboardM, fullness);
  const beam = maxHalfBeam(s);
  if (y > widestY) return beam * (1 - 0.06 * fullness * ((y - widestY) / (top - widestY)) ** 2);
  const exponent = lerp(1.2, 2.5, smoothstep(0, 0.45, s));
  const drop = Math.min(1, (widestY - y) / (widestY - bottom));
  return beam * (1 - drop ** exponent) ** (1 / exponent);
}

/** Station planes lean with the raked stem at the bow and the reverse transom at the stern. */
function hullZ(s: number, y: number): number {
  const drop = (sheerY(s) - y) / (sheerY(s) - canoeKeelY(s));
  const stemRake = 0.12 * drop + 0.5 * drop ** 3;
  return bowZ + loaM * s + stemRake * (1 - s) ** 3 - 0.35 * drop * s ** 6;
}

export function sheerHalfBeam(s: number): number {
  return halfBeamAt(s, sheerY(s));
}

export function deckY(x: number, z: number): number {
  const s = stationAt(z);
  const across = x / Math.max(sheerHalfBeam(s), 1e-3);
  const crown = DECK_CROWN_M * (1 - smoothstep(0.9, 1, s));
  return sheerY(s) + crown * (1 - across * across);
}

function pushPoint(out: number[], [x, y, z]: Point): void {
  out.push(x, y, z);
}

/** Appends a (rows x cols) grid. Unflipped quads face (along cols) x (along rows). */
export function pushGrid(
  indices: number[],
  first: number,
  rows: number,
  cols: number,
  flip = false,
) {
  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const a = first + row * cols + col;
      const b = a + cols;
      if (flip) indices.push(a, b, a + 1, a + 1, b, b + 1);
      else indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
}

export function buildSmooth(
  positions: number[],
  indices: number[],
  uvs?: number[],
): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  if (uvs) geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function mergeOwned(parts: BufferGeometry[], useGroups = false): BufferGeometry {
  const merged = mergeGeometries(parts, useGroups);
  for (const part of parts) part.dispose();
  return merged;
}

/** Flat-shaded quads, wound to face the given hint. */
class FacetBuilder {
  readonly positions: number[] = [];
  readonly uvs: number[] = [];
  readonly indices: number[] = [];

  quad(a: Point, b: Point, c: Point, d: Point, facing: Point): void {
    const first = this.positions.length / 3;
    for (const p of [a, b, c, d]) {
      pushPoint(this.positions, p);
      this.uvs.push(p[0], p[2]);
    }
    const u = new Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    const v = new Vector3(d[0] - b[0], d[1] - b[1], d[2] - b[2]);
    const outward = u.cross(v).dot(new Vector3(...facing)) >= 0;
    if (outward) this.indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    else this.indices.push(first, first + 2, first + 1, first, first + 3, first + 2);
  }

  build(): BufferGeometry {
    return buildSmooth(this.positions, this.indices, this.uvs);
  }
}

/** Canoe body and transom, grouped by HULL_MATERIAL_SLOTS with a vertex row exactly at y = 0. */
export function createHullGeometry(): BufferGeometry {
  const stations = 72;
  const bottomRows = 16;
  const topRows = 14;
  const rows = bottomRows + 1 + topRows;

  function rowY(s: number, k: number): number {
    if (k < bottomRows) return lerp(waterlineY, canoeKeelY(s), (1 - k / bottomRows) ** 2);
    if (k === bottomRows) return waterlineY;
    const stripeTop = waterlineY + BOOTSTRIPE_M;
    return lerp(stripeTop, sheerY(s), (k - bottomRows - 1) / topRows);
  }
  function sectionPoint(s: number, k: number, side: number): Point {
    const y = k === 0 ? canoeKeelY(s) : rowY(s, k);
    return [k === 0 ? 0 : side * halfBeamAt(s, y), y, hullZ(s, y)];
  }

  const positions: number[] = [];
  const cols = rows * 2 + 1;
  for (let i = 0; i <= stations; i++) {
    const s = (i / stations) ** 1.25;
    for (let j = 0; j < cols; j++) {
      const k = j - rows;
      pushPoint(positions, sectionPoint(s, Math.abs(k), Math.sign(k)));
    }
  }
  const transom = positions.length / 3;
  for (let k = 0; k <= rows; k++) {
    pushPoint(positions, sectionPoint(1, k, -1));
    pushPoint(positions, sectionPoint(1, k, 1));
  }

  const bands = [
    [0, bottomRows],
    [bottomRows, bottomRows + 1],
    [bottomRows + 1, rows],
  ] as const;
  const indices: number[] = [];
  const groups = bands.map(([from, to]) => {
    const start = indices.length;
    for (let k = from; k < to; k++) {
      for (let i = 0; i < stations; i++) {
        for (const j of [rows + k, rows - k - 1]) {
          const a = i * cols + j;
          const b = a + cols;
          indices.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
      const t = transom + k * 2;
      if (k > 0) indices.push(t, t + 1, t + 3);
      indices.push(t, t + 3, t + 2);
    }
    return { start, count: indices.length - start };
  });

  const geometry = buildSmooth(positions, indices);
  groups.forEach(({ start, count }, slot) => geometry.addGroup(start, count, slot));
  return geometry;
}

/** Cambered deck between the sheer lines, open over the cockpit well. */
export function createDeckGeometry(): BufferGeometry {
  const zs = [bowZ + 0.02];
  for (let i = 1; i <= 64; i++) zs.push(lerp(bowZ, sternZ, i / 64));
  for (const edge of [COCKPIT.startZ, COCKPIT.endZ]) {
    const nearest = zs.reduce(
      (best, z, i) => (Math.abs(z - edge) < Math.abs(zs[best]! - edge) ? i : best),
      0,
    );
    zs[nearest] = edge;
  }
  const inner = [-1, -0.5, 0, 0.5, 1];
  const cols = inner.length + 4;
  const positions: number[] = [];
  for (const z of zs) {
    const edge = sheerHalfBeam(stationAt(z));
    const well = Math.min(COCKPIT.halfWidth, edge * 0.7);
    const side = (edge + well) / 2;
    for (const x of [-edge, -side, ...inner.map((f) => f * well), side, edge]) {
      positions.push(x, deckY(x, z), z);
    }
  }
  const indices: number[] = [];
  for (let row = 0; row < zs.length - 1; row++) {
    const open = zs[row]! >= COCKPIT.startZ && zs[row + 1]! <= COCKPIT.endZ;
    for (let col = 0; col < cols - 1; col++) {
      if (open && col >= 2 && col < cols - 3) continue;
      const a = row * cols + col;
      const b = a + cols;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return buildSmooth(positions, indices);
}

/** Recessed cockpit well with side benches, grouped by COCKPIT_MATERIAL_SLOTS. */
export function createCockpitGeometry(): BufferGeometry {
  const { startZ, endZ, halfWidth, soleY, benchY } = COCKPIT;
  const footwell = 0.42;
  const teak = new FacetBuilder();
  const fiberglass = new FacetBuilder();
  const segments = 12;
  for (let i = 0; i < segments; i++) {
    const z0 = lerp(startZ, endZ, i / segments);
    const z1 = lerp(startZ, endZ, (i + 1) / segments);
    teak.quad(
      [-footwell, soleY, z0],
      [footwell, soleY, z0],
      [footwell, soleY, z1],
      [-footwell, soleY, z1],
      [0, 1, 0],
    );
    for (const side of [-1, 1]) {
      const wall = side * halfWidth;
      const lip = side * footwell;
      teak.quad(
        [lip, benchY, z0],
        [wall, benchY, z0],
        [wall, benchY, z1],
        [lip, benchY, z1],
        [0, 1, 0],
      );
      fiberglass.quad(
        [lip, soleY, z0],
        [lip, benchY, z0],
        [lip, benchY, z1],
        [lip, soleY, z1],
        [-side, 0, 0],
      );
      fiberglass.quad(
        [wall, benchY, z0],
        [wall, deckY(wall, z0), z0],
        [wall, deckY(wall, z1), z1],
        [wall, benchY, z1],
        [-side, 0, 0],
      );
    }
  }
  for (const [z, facing] of [
    [startZ, 1],
    [endZ, -1],
  ] as const) {
    const xs = [-halfWidth, -footwell, 0, footwell, halfWidth];
    for (let i = 0; i < xs.length - 1; i++) {
      const x0 = xs[i]!;
      const x1 = xs[i + 1]!;
      const floor = i === 0 || i === xs.length - 2 ? benchY : soleY;
      fiberglass.quad(
        [x0, floor, z],
        [x1, floor, z],
        [x1, deckY(x1, z), z],
        [x0, deckY(x0, z), z],
        [0, 0, facing],
      );
    }
  }
  return mergeOwned([teak.build(), fiberglass.build()], true);
}

/** Coachroof skin. The arc angle sweeps from the starboard deck edge (0) over to port (pi). */
function coachroofPoint(z: number, angle: number, offsetM: number): Point {
  const along = (z - COACHROOF.startZ) / (COACHROOF.endZ - COACHROOF.startZ);
  const width = COACHROOF.halfWidth * lerp(0.42, 1, smoothstep(-0.1, 0.6, along)) + offsetM;
  const height = COACHROOF.heightM * smoothstep(-0.02, 0.42, along) + offsetM;
  const cos = Math.cos(angle);
  const x = width * Math.sign(cos) * Math.abs(cos) ** 0.5;
  const base = deckY(COACHROOF.halfWidth * 0.8, z) - 0.03;
  return [x, base + height * Math.sin(angle) ** 0.6, z];
}

function coachroofPatch(
  [z0, z1]: readonly [number, number],
  [angle0, angle1]: readonly [number, number],
  offsetM: number,
  rows: number,
  cols: number,
): BufferGeometry {
  const positions: number[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const z = lerp(z0, z1, row / (rows - 1));
      pushPoint(positions, coachroofPoint(z, lerp(angle0, angle1, col / (cols - 1)), offsetM));
    }
  }
  const indices: number[] = [];
  pushGrid(indices, 0, rows, cols);
  return buildSmooth(positions, indices);
}

export function createCoachroofGeometry(): BufferGeometry {
  const cols = 33;
  const skin = coachroofPatch([COACHROOF.startZ, COACHROOF.endZ], [0, Math.PI], 0, 40, cols);
  const bulkhead = new FacetBuilder();
  const z = COACHROOF.endZ;
  for (let i = 0; i < cols - 1; i++) {
    const p = coachroofPoint(z, (i / (cols - 1)) * Math.PI, 0);
    const q = coachroofPoint(z, ((i + 1) / (cols - 1)) * Math.PI, 0);
    const foot = sheerY(stationAt(z)) - 0.05;
    bulkhead.quad([p[0], foot, z], [q[0], foot, z], q, p, [0, 0, 1]);
  }
  const aft = bulkhead.build();
  aft.deleteAttribute("uv");
  return mergeOwned([skin, aft]);
}

/** Dark tinted portlights, hatches and companionway, a hair proud of the coachroof. */
export function createGlazingGeometry(): BufferGeometry {
  const companionway = new FacetBuilder();
  const z = COACHROOF.endZ + 0.012;
  companionway.quad([-0.3, 1, z], [0.3, 1, z], [0.27, 1.56, z], [-0.27, 1.56, z], [0, 0, 1]);
  const door = companionway.build();
  door.deleteAttribute("uv");
  const patches = [door];
  for (const span of [
    [-1.75, -0.95],
    [-0.8, 0.0],
    [0.15, 0.85],
  ] as const) {
    patches.push(coachroofPatch(span, [0.22, 0.62], 0.012, 8, 8));
    patches.push(coachroofPatch(span, [Math.PI - 0.62, Math.PI - 0.22], 0.012, 8, 8));
  }
  patches.push(coachroofPatch([0.45, 1.2], [1.25, Math.PI - 1.25], 0.015, 6, 8));
  patches.push(coachroofPatch([-1.65, -1.15], [1.28, Math.PI - 1.28], 0.015, 6, 8));
  return mergeOwned(patches);
}
