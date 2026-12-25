import {
  BufferGeometry,
  CatmullRomCurve3,
  CylinderGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector3,
} from "three";
import { BOAT_RIG_DIMENSIONS } from "@/contracts";
import {
  CANOE_DEPTH_M,
  COCKPIT,
  buildSmooth,
  canoeKeelY,
  deckY,
  lerp,
  mergeOwned,
  pushGrid,
  sheerHalfBeam,
  sheerY,
  stationAt,
  type Point,
} from "./hullLoft";

const { bowZ, sternZ, draftM, waterlineY, rudderAxisZ, rudderDepthM, mastBaseZ } =
  BOAT_RIG_DIMENSIONS;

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
  geometry.rotateX(Math.PI / 2);
  geometry.lookAt(axis);
  geometry.translate(...start.addScaledVector(axis, 0.5).toArray());
  return geometry;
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
  const { forestayTopY, mastHeightM } = BOAT_RIG_DIMENSIONS;
  const wire = 0.011;
  const parts = [
    createForestayGeometry(),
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

/** A bare forestay in MastGroup space, for models that ship without wires. */
export function createForestayGeometry(
  foot: Point = [0, sheerY(0), BOAT_RIG_DIMENSIONS.forestayTackZ - mastBaseZ],
  top: Point = [0, BOAT_RIG_DIMENSIONS.forestayTopY, 0],
): BufferGeometry {
  return strut(foot, top, 0.011);
}

/** Boom spar in BoomPivot space, running aft from the gooseneck. */
export function createBoomGeometry(): BufferGeometry {
  const boom = strut([0, 0, 0.06], [0, 0, BOAT_RIG_DIMENSIONS.boomLengthM], 0.062, 0.05);
  return boom.scale(0.85, 1.25, 1);
}
