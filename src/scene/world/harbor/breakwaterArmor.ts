import { BufferGeometry, Color, Float32BufferAttribute, MathUtils, Vector3 } from "three";

/** Boulders of about 0.9 m. */
const STONE_TILE_M = 4.5;
/** Height above mean sea level that waves keep wet, and the span over which it dries out above. */
const SPLASH_M = 0.6;
const DRYING_M = 0.7;
const WET_TINT = new Color(0.32, 0.36, 0.3);
const DRY_TINT = new Color(1, 1, 1);

const ARMOR_STEP_M = 0.55;
/** Deepest dent in the rock face. Dents only cut inwards, so no rock leaves the collider. */
const ARMOR_RELIEF_M = 0.5;
/** Share of the armor's lean that lies below the splash line, where boats come alongside. */
const TOE_LEAN = 0.15;
const CORNER_STEPS = 6;

/** Vertex colours that stain stone and concrete dark, with a trace of algae, where the sea reaches. */
export function tintTide(geometry: BufferGeometry, waterlineY: number): BufferGeometry {
  const position = geometry.getAttribute("position");
  const colors: number[] = [];
  const tint = new Color();
  for (let i = 0; i < position.count; i++) {
    const heightM = position.getY(i) - waterlineY;
    const dryness = MathUtils.smoothstep(heightM, SPLASH_M, SPLASH_M + DRYING_M);
    const { r, g, b } = tint.lerpColors(WET_TINT, DRY_TINT, dryness);
    colors.push(r, g, b);
  }
  return geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
}

/** Smooth deterministic noise in [0, 1], a function of place so that coinciding vertices agree. */
function rockNoise(x: number, y: number, z: number): number {
  const [x0, y0, z0] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const [tx, ty, tz] = [x - x0, y - y0, z - z0].map((t) => t * t * (3 - 2 * t));
  let sum = 0;
  for (let corner = 0; corner < 8; corner++) {
    const [dx, dy, dz] = [corner & 1, (corner >> 1) & 1, corner >> 2];
    const seed = Math.sin((x0 + dx!) * 127.1 + (y0 + dy!) * 311.7 + (z0 + dz!) * 74.7) * 43758.5453;
    const weight = (dx ? tx! : 1 - tx!) * (dy ? ty! : 1 - ty!) * (dz ? tz! : 1 - tz!);
    sum += weight * (seed - Math.floor(seed));
  }
  return sum;
}

/** How far the rock face dents inwards, in [0, 1]: rounded boulders with creases between them. */
function rockDepth(x: number, y: number, z: number): number {
  const crease = 1 - Math.abs(2 * rockNoise(x / 1.6, y / 1.6, z / 1.6) - 1);
  return 0.75 * crease ** 2 + 0.25 * rockNoise(x / 0.7, y / 0.7 + 40, z / 0.7);
}

/** How far the armor leans in towards its crown: broadly down the flanks, barely at the heads. */
export function getBreakwaterTaper(widthM: number, lengthM: number) {
  const shortM = Math.min(widthM, lengthM);
  const flankM = 0.14 * shortM;
  const headM = flankM / 6;
  const alongZ = lengthM >= widthM;
  return {
    cornerM: 0.13 * shortM,
    insetX: alongZ ? flankM : headM,
    insetZ: alongZ ? headM : flankM,
    lipM: 0.9 * headM,
  };
}

interface OutlinePoint {
  readonly coreX: number;
  readonly coreZ: number;
  readonly dirX: number;
  readonly dirZ: number;
}

/** Walks around a rounded rectangle, counterclockwise from above, back to the point it began at. */
function traceRoundedRect(coreHalfX: number, coreHalfZ: number, stepM: number): OutlinePoint[] {
  const corners = [
    [1, 1],
    [1, -1],
    [-1, -1],
    [-1, 1],
  ] as const;
  const outline: OutlinePoint[] = [];
  const push = (coreX: number, coreZ: number, quarterTurns: number) => {
    const angle = (quarterTurns * Math.PI) / 2;
    outline.push({ coreX, coreZ, dirX: Math.cos(angle), dirZ: -Math.sin(angle) });
  };
  for (let side = 0; side < 4; side++) {
    const [fromX, fromZ] = corners[side]!;
    const [toX, toZ] = corners[(side + 1) % 4]!;
    const steps = Math.max(1, Math.round((2 * (side % 2 ? coreHalfX : coreHalfZ)) / stepM));
    for (let i = 0; i <= steps; i++) {
      push(MathUtils.lerp(fromX, toX, i / steps), MathUtils.lerp(fromZ, toZ, i / steps), side);
    }
    for (let i = 1; i < CORNER_STEPS; i++) push(toX, toZ, side + i / CORNER_STEPS);
  }
  outline.push(outline[0]!);
  return outline;
}

/**
 * Battered rock armor of a breakwater, centred on its own middle. Its foot fills the collider's
 * footprint and the crown stands in from it. Group 0 is dry stone; group 1, below the splash line, wet.
 */
export function buildBreakwaterArmorGeometry(
  widthM: number,
  bodyHeightM: number,
  lengthM: number,
  waterlineY = 0,
): BufferGeometry {
  const { cornerM, insetX, insetZ } = getBreakwaterTaper(widthM, lengthM);
  const coreHalfX = widthM / 2 - cornerM;
  const coreHalfZ = lengthM / 2 - cornerM;
  const outline = traceRoundedRect(coreHalfX, coreHalfZ, ARMOR_STEP_M);
  const faceAt = ({ coreX, coreZ, dirX, dirZ }: OutlinePoint, lean: number) => ({
    x: coreX * (coreHalfX - lean * insetX) + dirX * cornerM,
    z: coreZ * (coreHalfZ - lean * insetZ) + dirZ * cornerM,
  });

  const footY = -bodyHeightM / 2;
  const crownY = bodyHeightM / 2;
  const splashY = MathUtils.clamp(waterlineY + SPLASH_M, 0.8 * footY, 0.8 * crownY);
  const leanAt = (y: number) =>
    y < splashY
      ? MathUtils.mapLinear(y, footY, splashY, 0, TOE_LEAN)
      : MathUtils.mapLinear(y, splashY, crownY, TOE_LEAN, 1);
  const wetSteps = Math.max(1, Math.round((splashY - footY) / ARMOR_STEP_M));
  const drySteps = Math.max(1, Math.round((crownY - splashY) / ARMOR_STEP_M));
  const rows = [
    ...Array.from({ length: wetSteps }, (_, i) => MathUtils.lerp(footY, splashY, i / wetSteps)),
    ...Array.from({ length: drySteps }, (_, i) => MathUtils.lerp(splashY, crownY, i / drySteps)),
    crownY,
  ];

  let girthM = 0;
  const distances = outline.map((point, i) => {
    const here = faceAt(point, 0.5);
    const previous = faceAt(outline[Math.max(0, i - 1)]!, 0.5);
    girthM += Math.hypot(here.x - previous.x, here.z - previous.z);
    return girthM;
  });
  const tilesPerM = Math.max(1, Math.round(girthM / STONE_TILE_M)) / girthM;

  const positions: number[] = [];
  const uvs: number[] = [];
  for (const [column, point] of outline.entries()) {
    for (const [row, rowY] of rows.entries()) {
      const { x, z } = faceAt(point, leanAt(rowY));
      const dentM = ARMOR_RELIEF_M * rockDepth(x, rowY, z);
      const y = row === wetSteps ? rowY + 0.4 * (rockNoise(x / 1.4, 80, z / 1.4) - 0.5) : rowY;
      positions.push(x - point.dirX * dentM, y, z - point.dirZ * dentM);
      uvs.push(distances[column]! * tilesPerM, (y - waterlineY) / STONE_TILE_M);
    }
  }

  const indices: number[] = [];
  for (let row = 0; row < rows.length - 1; row++) {
    for (let column = 0; column < outline.length - 1; column++) {
      const left = column * rows.length + row;
      const right = left + rows.length;
      indices.push(left, right, right + 1, left, right + 1, left + 1);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  const wetCount = 6 * wetSteps * (outline.length - 1);
  geometry.addGroup(0, wetCount, 1);
  geometry.addGroup(wetCount, indices.length - wetCount, 0);
  geometry.computeVertexNormals();

  const normal = geometry.getAttribute("normal");
  const lastColumn = (outline.length - 1) * rows.length;
  const [first, last] = [new Vector3(), new Vector3()];
  for (let row = 0; row < rows.length; row++) {
    last.fromBufferAttribute(normal, lastColumn + row);
    const { x, y, z } = first.fromBufferAttribute(normal, row).add(last).normalize();
    normal.setXYZ(row, x, y, z);
    normal.setXYZ(lastColumn + row, x, y, z);
  }
  return tintTide(geometry, waterlineY);
}
