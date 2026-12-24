import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  CylinderGeometry,
  Float32BufferAttribute,
  TorusGeometry,
  TubeGeometry,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { BOAT_RIG_DIMENSIONS } from "@/contracts";

/*
 * Boat-local lofting: bow -Z, starboard +X, waterline y = 0.
 * Stations run bow to stern (s in [0, 1]); sections run from the canoe-body keel up to the sheer.
 */

const {
  loaM,
  bowZ,
  sternZ,
  beamM,
  draftM,
  freeboardM,
  waterlineY,
  rudderAxisZ,
  rudderDepthM,
  mastBaseZ,
} = BOAT_RIG_DIMENSIONS;

const MAX_BEAM_S = 0.6;
const CANOE_DEPTH_M = 0.55;
const BOOTSTRIPE_M = 0.13;
const DECK_CROWN_M = 0.06;

const COCKPIT = { startZ: 1.25, endZ: 4.5, halfWidth: 0.92, soleY: 0.55, benchY: 0.95 } as const;
const COACHROOF = { startZ: -3, endZ: COCKPIT.startZ, halfWidth: 0.98, heightM: 0.42 } as const;

/** Material slots of the hull geometry, in group order. */
export const HULL_MATERIAL_SLOTS = ["antifouling", "bootstripe", "topsides"] as const;
/** Material slots of the cockpit geometry, in group order. */
export const COCKPIT_MATERIAL_SLOTS = ["teak", "fiberglass"] as const;

type Point = readonly [x: number, y: number, z: number];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function stationAt(z: number): number {
  return (z - bowZ) / loaM;
}

function maxHalfBeam(s: number): number {
  const fore = Math.max(0, 1 - s / MAX_BEAM_S);
  const aft = Math.max(0, (s - MAX_BEAM_S) / (1 - MAX_BEAM_S));
  return (beamM / 2) * (1 - fore ** 2.1) * (1 - 0.26 * aft * aft);
}

function sheerY(s: number): number {
  return waterlineY + freeboardM + 0.16 * Math.max(0, 1 - s / 0.62) ** 2;
}

function canoeKeelY(s: number): number {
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

function sheerHalfBeam(s: number): number {
  return halfBeamAt(s, sheerY(s));
}

function deckY(x: number, z: number): number {
  const s = stationAt(z);
  const across = x / Math.max(sheerHalfBeam(s), 1e-3);
  // The crown fades out aft so the deck meets the straight transom top.
  const crown = DECK_CROWN_M * (1 - smoothstep(0.9, 1, s));
  return sheerY(s) + crown * (1 - across * across);
}

function pushPoint(out: number[], [x, y, z]: Point): void {
  out.push(x, y, z);
}

/** Appends a (rows x cols) grid. Unflipped quads face (along cols) x (along rows). */
function pushGrid(indices: number[], first: number, rows: number, cols: number, flip = false) {
  for (let row = 0; row < rows - 1; row++) {
    for (let col = 0; col < cols - 1; col++) {
      const a = first + row * cols + col;
      const b = a + cols;
      if (flip) indices.push(a, b, a + 1, a + 1, b, b + 1);
      else indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
}

function buildSmooth(positions: number[], indices: number[], uvs?: number[]): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  if (uvs) geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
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
    // Port sheer, down to the keel, then up to the starboard sheer.
    for (let j = 0; j < cols; j++) {
      const k = j - rows;
      pushPoint(positions, sectionPoint(s, Math.abs(k), Math.sign(k)));
    }
  }
  // The transom owns its vertices to keep a crisp edge.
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
      // The bottom rung is a single keel point.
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

/** Symmetric NACA four-digit half thickness with a closed trailing edge. */
function foilHalfThickness(u: number, ratio: number): number {
  return (
    5 *
    ratio *
    (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4)
  );
}

interface FoilStation {
  readonly y: number;
  readonly leadingZ: number;
  readonly chordM: number;
  readonly thickness: number;
}

/** Loft a vertical foil from its root (top) to a closed tip (bottom). */
function createFoilGeometry(root: FoilStation, tip: FoilStation): BufferGeometry {
  const span = 14;
  const around = 32;
  const cols = around + 1;
  const positions: number[] = [];
  function ring(t: number, scale: number): void {
    const chord = lerp(root.chordM, tip.chordM, t);
    const leading = lerp(root.leadingZ, tip.leadingZ, t) + (chord * (1 - scale)) / 2;
    const ratio = lerp(root.thickness, tip.thickness, t);
    for (let col = 0; col < cols; col++) {
      // Trailing edge, forward along starboard, around the nose, aft along port.
      const angle = (col / around) * Math.PI * 2;
      const u = (1 + Math.cos(angle)) / 2;
      const side = Math.sign(Math.PI - angle);
      const x = side * chord * scale * Math.max(0, foilHalfThickness(u, ratio));
      positions.push(x, lerp(root.y, tip.y, t), leading + chord * scale * u);
    }
  }
  for (let row = 0; row <= span; row++) ring(row / span, 1);
  ring(1, 1);
  ring(1, 0.02);
  const indices: number[] = [];
  pushGrid(indices, 0, span + 1, cols, true);
  pushGrid(indices, (span + 1) * cols, 2, cols, true);
  return buildSmooth(positions, indices);
}

/** Swept fin and weighted torpedo bulb reaching exactly -draftM. */
export function createKeelGeometry(): BufferGeometry {
  const bulbHeight = 0.21;
  const bulbLength = 2.5;
  const bulbY = waterlineY - draftM + bulbHeight;
  const fin = createFoilGeometry(
    { y: waterlineY - CANOE_DEPTH_M * 0.75, leadingZ: -0.95, chordM: 1.75, thickness: 0.12 },
    { y: bulbY, leadingZ: -0.45, chordM: 1.15, thickness: 0.13 },
  );
  const rows = 29;
  const cols = 25;
  const positions: number[] = [];
  for (let row = 0; row < rows; row++) {
    // Cosine spacing rounds the nose; the tail tapers to a fine point.
    const u = (1 - Math.cos((row / (rows - 1)) * Math.PI)) / 2;
    const profile = (u ** 0.5 * (1 - u) ** 0.85) / (0.37 ** 0.5 * 0.63 ** 0.85);
    const radius = Math.max(0.002, Math.min(1, profile));
    for (let col = 0; col < cols; col++) {
      const angle = (col / (cols - 1)) * Math.PI * 2;
      positions.push(
        0.27 * radius * Math.cos(angle),
        bulbY + bulbHeight * radius * Math.sin(angle),
        -1.05 + bulbLength * u,
      );
    }
  }
  const indices: number[] = [];
  pushGrid(indices, 0, rows, cols);
  return mergeOwned([fin, buildSmooth(positions, indices)]);
}

/** Balanced spade blade in RudderPivot space, with the stock at the origin. */
export function createRudderGeometry(): BufferGeometry {
  return createFoilGeometry(
    {
      y: canoeKeelY(stationAt(rudderAxisZ)) + 0.02,
      leadingZ: -0.15,
      chordM: 0.62,
      thickness: 0.14,
    },
    { y: waterlineY - rudderDepthM, leadingZ: -0.08, chordM: 0.4, thickness: 0.12 },
  );
}

function tube(points: readonly Point[], radius: number, segments: number): BufferGeometry {
  const curve = new CatmullRomCurve3(points.map((p) => new Vector3(...p)));
  return new TubeGeometry(curve, segments, radius, 7);
}

function strut(from: Point, to: Point, radius: number, topRadius = radius): BufferGeometry {
  const start = new Vector3(...from);
  const axis = new Vector3(...to).sub(start);
  const length = axis.length();
  const geometry = new CylinderGeometry(topRadius, radius, length, 8);
  // CylinderGeometry stands on +Y; pitch it onto +Z so lookAt can aim it.
  geometry.rotateX(Math.PI / 2);
  geometry.lookAt(axis);
  geometry.translate(...start.addScaledVector(axis, 0.5).toArray());
  return geometry;
}

function mergeOwned(parts: BufferGeometry[], useGroups = false): BufferGeometry {
  const merged = mergeGeometries(parts, useGroups);
  for (const part of parts) part.dispose();
  return merged;
}

function sheerPoint(z: number, side: number, insetM: number, liftM: number): Point {
  const s = stationAt(z);
  return [side * Math.max(0, sheerHalfBeam(s) - insetM), sheerY(s) + liftM, z];
}

/** Teak toe rail following the sheer on both sides. */
export function createToeRailGeometry(): BufferGeometry {
  const rails = [-1, 1].map((side) => {
    const points: Point[] = [];
    for (let i = 0; i <= 28; i++) {
      points.push(sheerPoint(lerp(bowZ + 0.02, sternZ - 0.02, i / 28), side, 0.01, 0.015));
    }
    return tube(points, 0.028, 72);
  });
  return mergeOwned(rails);
}

/** Pulpit, pushpit, stanchions, lifelines, winches and the helm. */
export function createStainlessGeometry(): BufferGeometry {
  const railM = 0.62;
  const parts: BufferGeometry[] = [];
  const stanchionZs = [-4.3, -2.7, -1.1, 0.5, 2.1, 3.7];
  for (const side of [-1, 1]) {
    for (const z of stanchionZs) {
      parts.push(strut(sheerPoint(z, side, 0.06, 0), sheerPoint(z, side, 0.06, railM), 0.014));
    }
    for (const lift of [railM * 0.52, railM]) {
      parts.push(
        tube(
          stanchionZs.map((z) => sheerPoint(z, side, 0.06, lift)),
          0.007,
          40,
        ),
      );
    }
    const winchX = side * (COCKPIT.halfWidth + 0.14);
    for (const z of [2.1, 3.3]) {
      const y = deckY(winchX, z);
      parts.push(strut([winchX, y - 0.02, z], [winchX, y + 0.17, z], 0.085, 0.06));
    }
    parts.push(strut(sheerPoint(5.3, side, 0.08, 0), sheerPoint(5.3, side, 0.08, railM), 0.016));
  }
  const bow = sheerPoint(bowZ, 1, 0, railM + 0.04);
  parts.push(
    tube(
      [
        sheerPoint(-4.3, -1, 0.06, railM),
        sheerPoint(-4.95, -1, 0.02, railM + 0.03),
        bow,
        sheerPoint(-4.95, 1, 0.02, railM + 0.03),
        sheerPoint(-4.3, 1, 0.06, railM),
      ],
      0.018,
      36,
    ),
    strut(sheerPoint(-5.3, 1, 0, 0), [0.03, bow[1], bowZ + 0.03], 0.014),
    strut(sheerPoint(-5.3, -1, 0, 0), [-0.03, bow[1], bowZ + 0.03], 0.014),
    tube(
      [
        sheerPoint(3.7, -1, 0.06, railM),
        sheerPoint(4.6, -1, 0.07, railM),
        sheerPoint(5.3, -1, 0.08, railM),
        [-0.7, sheerY(1) + railM, 5.42],
        [0.7, sheerY(1) + railM, 5.42],
        sheerPoint(5.3, 1, 0.08, railM),
        sheerPoint(4.6, 1, 0.07, railM),
        sheerPoint(3.7, 1, 0.06, railM),
      ],
      0.018,
      60,
    ),
  );

  const hub: Point = [0, 1.35, 3.72];
  const wheelRadius = 0.4;
  parts.push(strut([0, COCKPIT.soleY, 3.6], [0, 1.45, 3.6], 0.085, 0.06));
  parts.push(strut([0, hub[1], 3.6], hub, 0.03));
  parts.push(new TorusGeometry(wheelRadius, 0.017, 8, 40).translate(...hub));
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * Math.PI * 2;
    const rim: Point = [
      Math.cos(angle) * wheelRadius,
      hub[1] + Math.sin(angle) * wheelRadius,
      hub[2],
    ];
    parts.push(strut(hub, rim, 0.009));
  }
  return mergeOwned(parts);
}

const SPREADERS = [
  { y: 6.1, halfSpan: 0.92 },
  { y: 10.3, halfSpan: 0.66 },
] as const;
const SPREADER_SWEEP_M = 0.24;

/** Tapered mast and swept spreaders in MastGroup space. */
export function createMastGeometry(): BufferGeometry {
  const height = BOAT_RIG_DIMENSIONS.mastHeightM;
  const mast = new CylinderGeometry(0.052, 0.088, height, 20).scale(0.8, 1, 1.25);
  mast.translate(0, height / 2, 0);
  const parts: BufferGeometry[] = [mast];
  for (const { y, halfSpan } of SPREADERS) {
    for (const side of [-1, 1]) {
      parts.push(strut([0, y, 0], [side * halfSpan, y + 0.05, SPREADER_SWEEP_M], 0.03, 0.018));
    }
  }
  return mergeOwned(parts);
}

/** Forestay, backstay and shrouds in MastGroup space. */
export function createStandingRiggingGeometry(): BufferGeometry {
  const { forestayTackZ, forestayTopY, mastHeightM } = BOAT_RIG_DIMENSIONS;
  const wire = 0.011;
  const parts = [
    strut([0, sheerY(0), forestayTackZ - mastBaseZ], [0, forestayTopY, 0], wire),
    strut([0, sheerY(1), sternZ - 0.12 - mastBaseZ], [0, mastHeightM - 0.05, 0], wire),
  ];
  const chainplateZ = mastBaseZ + SPREADER_SWEEP_M;
  for (const side of [-1, 1]) {
    const [x, y] = sheerPoint(chainplateZ, side, 0.14, 0.02);
    const path: Point[] = [
      [x, y, SPREADER_SWEEP_M],
      ...SPREADERS.map((spreader): Point => [
        side * spreader.halfSpan,
        spreader.y + 0.05,
        SPREADER_SWEEP_M,
      ]),
      [0, forestayTopY, 0],
    ];
    for (let i = 0; i < path.length - 1; i++) parts.push(strut(path[i]!, path[i + 1]!, wire));
    parts.push(strut([x * 0.93, y, SPREADER_SWEEP_M], [0, SPREADERS[0].y, 0], wire));
  }
  return mergeOwned(parts);
}

/** Boom spar in BoomPivot space, running aft from the gooseneck. */
export function createBoomGeometry(): BufferGeometry {
  const boom = strut([0, 0, 0.06], [0, 0, BOAT_RIG_DIMENSIONS.boomLengthM], 0.062, 0.05);
  return boom.scale(0.85, 1.25, 1);
}

interface SailPlan {
  readonly tack: Point;
  readonly clew: Point;
  readonly head: Point;
  readonly headChordM: number;
  readonly roachM: number;
  readonly camber: number;
  readonly twist: number;
}

/** A cambered triangular sail bulging towards +X. UV is (luff to leech, foot to head). */
function createSailGeometry(plan: SailPlan): BufferGeometry {
  const { tack, clew, head, headChordM, roachM, camber, twist } = plan;
  const rows = 41;
  const cols = 21;
  const positions = new Float32Array(rows * cols * 3);
  const uvs = new Float32Array(rows * cols * 2);
  for (let row = 0; row < rows; row++) {
    const v = row / (rows - 1);
    const luffY = lerp(tack[1], head[1], v);
    const luffZ = lerp(tack[2], head[2], v);
    const leechY = lerp(clew[1], head[1], v);
    const leechZ = lerp(clew[2], head[2] + headChordM, v) + roachM * Math.sin(Math.PI * v);
    const chord = leechZ - luffZ;
    for (let col = 0; col < cols; col++) {
      const u = col / (cols - 1);
      const i = row * cols + col;
      // Deepest draft sits forward of mid-chord; the foot is flattened by the outhaul.
      const draft = camber * Math.sin(Math.PI * u ** 0.8) * lerp(0.55, 1, smoothstep(0, 0.25, v));
      positions[i * 3] = chord * (draft + twist * u * v);
      positions[i * 3 + 1] = lerp(luffY, leechY, u);
      positions[i * 3 + 2] = lerp(luffZ, leechZ, u);
      uvs[i * 2] = u;
      uvs[i * 2 + 1] = v;
    }
  }
  const indices: number[] = [];
  pushGrid(indices, 0, rows, cols);
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Mainsail in BoomPivot space. */
export function createMainSailGeometry(): BufferGeometry {
  const { boomLengthM, boomHeightM, mastHeightM } = BOAT_RIG_DIMENSIONS;
  return createSailGeometry({
    tack: [0, 0.14, 0.12],
    clew: [0, 0.14, boomLengthM - 0.15],
    head: [0, mastHeightM - boomHeightM - 0.35, 0.09],
    headChordM: 0.2,
    roachM: 0.34,
    camber: 0.1,
    twist: 0.14,
  });
}

const FORESTAY_PIVOT_Y = 0.9;

/** ForestayPivot anchor in BoatRoot space. */
export const FORESTAY_PIVOT_POSITION: Point = [
  0,
  FORESTAY_PIVOT_Y,
  BOAT_RIG_DIMENSIONS.forestayTackZ,
];

/** Unit vector up the forestay in ForestayPivot space. */
export const FORESTAY_AXIS = new Vector3(
  0,
  BOAT_RIG_DIMENSIONS.forestayTopY - FORESTAY_PIVOT_Y,
  mastBaseZ - BOAT_RIG_DIMENSIONS.forestayTackZ,
).normalize();

/** Headsail in ForestayPivot space, with its luff on the forestay. */
export function createJibSailGeometry(): BufferGeometry {
  const stayLength = Math.hypot(
    BOAT_RIG_DIMENSIONS.forestayTopY - FORESTAY_PIVOT_Y,
    mastBaseZ - BOAT_RIG_DIMENSIONS.forestayTackZ,
  );
  function onStay(fraction: number): Point {
    const distance = stayLength * fraction;
    return [0, FORESTAY_AXIS.y * distance, FORESTAY_AXIS.z * distance];
  }
  return createSailGeometry({
    tack: onStay(0.055),
    clew: [0, 1.05, 4.35],
    head: onStay(0.94),
    headChordM: 0.08,
    roachM: -0.16,
    camber: 0.12,
    twist: 0.12,
  });
}
