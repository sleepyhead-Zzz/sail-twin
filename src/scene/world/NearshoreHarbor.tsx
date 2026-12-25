import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  BoxGeometry,
  BufferGeometry,
  ClampToEdgeWrapping,
  Color,
  CylinderGeometry,
  DataTexture,
  DoubleSide,
  ExtrudeGeometry,
  Float32BufferAttribute,
  LatheGeometry,
  MathUtils,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  ShaderMaterial,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
  type Group,
  type IUniform,
  type Mesh,
  type PointLight,
  type Texture,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { HarborObstacleSpec, Vec3, WeatherPresetId } from "@/contracts";
import { shouldRenderHarborObstacles } from "@/domain";
import { useAppStore } from "@/store";
import {
  BLACK_TEXEL,
  FLAT_NORMAL_TEXEL,
  TextureUniform,
  WHITE_TEXEL,
  tileColorTexture,
  tileDataTexture,
} from "../TextureUniform";
import { WAVE_GLSL, oceanWaves } from "../ocean/waveUniforms";
import { SKY_GLSL, atmosphereUniforms, getWeatherAtmosphere, glslColor } from "../sky/atmosphere";
import { useDisposable, type Disposable } from "../useDisposable";

export const HARBOR_PBR_TEXTURE_URLS = {
  stoneAlbedo: "/textures/harbor_stone_albedo.webp",
  stoneNormal: "/textures/harbor_stone_normal.webp",
  stoneRoughness: "/textures/harbor_stone_roughness.webp",
  timberAlbedo: "/textures/harbor_timber_albedo.webp",
  timberNormal: "/textures/harbor_timber_normal.webp",
  timberRoughness: "/textures/harbor_timber_roughness.webp",
  concreteAlbedo: "/textures/harbor_concrete_albedo.webp",
  concreteNormal: "/textures/harbor_concrete_normal.webp",
  towerAlbedo: "/textures/lighthouse_tower_albedo.webp",
  towerNormal: "/textures/lighthouse_tower_normal.webp",
} as const;

/*
 * World metres that one tile of each photograph covers. All UVs below count in such tiles, so one
 * shared texture suits a structure of any size and nothing is ever stretched to fit.
 */
/** Boulders of about 0.9 m. */
const STONE_TILE_M = 4.5;
/** The same stones as 0.4 m building blocks. */
const MASONRY_TILE_M = 2.2;
/** 20 planks of 145 mm. */
const TIMBER_TILE_M = 2.9;
const CONCRETE_TILE_M = 3;

/** Height above mean sea level that waves keep wet, and the span over which it dries out above. */
const SPLASH_M = 0.6;
const DRYING_M = 0.7;
const WET_TINT = new Color(0.32, 0.36, 0.3);
const DRY_TINT = new Color(1, 1, 1);

type BeaconColor = NonNullable<HarborObstacleSpec["beaconColor"]>;
type Point = readonly [x: number, y: number, z: number];

/** Bundles GPU resources, so that `useDisposable` releases them together. */
function own<T extends Readonly<Record<string, Disposable>>>(parts: T) {
  return {
    ...parts,
    dispose() {
      for (const part of Object.values(parts)) part.dispose();
    },
  };
}

/** Repeats a part at every spot, all in one draw call. */
function scatter(part: BufferGeometry, spots: readonly Point[]): BufferGeometry {
  return mergeGeometries(spots.map(([x, y, z]) => part.clone().translate(x, y, z)));
}

function spotsOnRing(count: number, radiusM: number, y: number): Point[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = (2 * Math.PI * i) / count;
    return [radiusM * Math.sin(angle), y, radiusM * Math.cos(angle)];
  });
}

/** Evenly spaced spots down both long sides of a structure, `insetM` in from its edges. */
function spotsAlongSides(
  widthM: number,
  lengthM: number,
  insetM: number,
  spacingM: number,
  y: number,
): Point[] {
  const alongZ = lengthM >= widthM;
  const reach = Math.max(1, Math.max(widthM, lengthM) - 2.2) / 2;
  const side = Math.min(widthM, lengthM) / 2 - insetM;
  const steps = Math.max(1, Math.floor((2 * reach) / spacingM));
  return Array.from({ length: steps + 1 }, (_, i) => MathUtils.lerp(-reach, reach, i / steps))
    .flatMap((along) => [
      [-side, along],
      [side, along],
    ])
    .map(([across, along]) => (alongZ ? [across!, y, along!] : [along!, y, across!]));
}

/** Turns an outline, listed from the bottom up, around the Y axis and keeps its corners crisp. */
function turnProfile(
  radiiM: readonly number[],
  heightsM: readonly number[],
  sides: number,
  tileM = 1,
): BufferGeometry {
  // A corner listed twice lets the faces on either side of it have normals of their own.
  const points = radiiM.flatMap((radiusM, i) => {
    const point = new Vector2(radiusM, heightsM[i]!);
    return i > 0 && i < radiiM.length - 1 ? [point, point] : [point];
  });
  let climbM = 0;
  const climbs = points.map(
    (point, i) => (climbM += point.distanceTo(points[Math.max(0, i - 1)]!)),
  );
  const girthTiles = Math.max(1, Math.round((2 * Math.PI * Math.max(...radiiM)) / tileM));

  const geometry = new LatheGeometry(points, sides);
  geometry.normalizeNormals();
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * girthTiles, climbs[i % points.length]! / tileM);
  }
  return geometry;
}

/**
 * Projects a photograph squarely onto each side of a boxy part, its grain along X or Z on top. Tiles
 * count from the world's origin, so structures that overlap show the same picture there.
 */
function projectUv(
  geometry: BufferGeometry,
  center: Vec3,
  tileM: number,
  grain: "x" | "z" = "x",
): BufferGeometry {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) {
    const x = (position.getX(i) + center.x) / tileM;
    const y = (position.getY(i) + center.y) / tileM;
    const z = (position.getZ(i) + center.z) / tileM;
    const facesX = Math.abs(normal.getX(i));
    const facesZ = Math.abs(normal.getZ(i));
    const isSide = Math.abs(normal.getY(i)) < Math.max(facesX, facesZ);
    if (isSide) uv.setXY(i, facesX > facesZ ? z : x, y);
    else if (grain === "x") uv.setXY(i, x, z);
    else uv.setXY(i, z, x);
  }
  return geometry;
}

/** Vertex colours that stain stone and concrete dark, with a trace of algae, where the sea reaches. */
function tintTide(geometry: BufferGeometry, waterlineY: number): BufferGeometry {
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

const ARMOR_STEP_M = 0.55;
/** Deepest dent in the rock face. Dents only cut inwards, so no rock leaves the collider. */
const ARMOR_RELIEF_M = 0.5;
/** Share of the armor's lean that lies below the splash line, where boats come alongside. */
const TOE_LEAN = 0.15;
const CORNER_STEPS = 6;
const CROWN_BEVEL_M = 0.05;

/** How far the rock face dents inwards, in [0, 1]: rounded boulders with creases between them. */
function rockDepth(x: number, y: number, z: number): number {
  const crease = 1 - Math.abs(2 * rockNoise(x / 1.6, y / 1.6, z / 1.6) - 1);
  return 0.75 * crease ** 2 + 0.25 * rockNoise(x / 0.7, y / 0.7 + 40, z / 0.7);
}

/** How far the armor leans in towards its crown: broadly down the flanks, barely at the heads. */
function getBreakwaterTaper(widthM: number, lengthM: number) {
  const shortM = Math.min(widthM, lengthM);
  const flankM = 0.14 * shortM;
  const headM = flankM / 6;
  const alongZ = lengthM >= widthM;
  return {
    cornerM: 0.13 * shortM,
    insetX: alongZ ? flankM : headM,
    insetZ: alongZ ? headM : flankM,
    /** The crown slab juts out over the rock, yet never past the footprint. */
    lipM: 0.9 * headM,
  };
}

interface OutlinePoint {
  /** Position on the rectangle through the corner centres, in [-1, 1]. */
  readonly coreX: number;
  readonly coreZ: number;
  /** Unit vector facing outwards. */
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
  /** The face before any dents, `lean` of the way in from the foot to the crown. */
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
  // Whole tiles all the way round, so that the photograph meets itself where the loop closes.
  const tilesPerM = Math.max(1, Math.round(girthM / STONE_TILE_M)) / girthM;

  const positions: number[] = [];
  const uvs: number[] = [];
  for (const [column, point] of outline.entries()) {
    for (const [row, rowY] of rows.entries()) {
      const { x, z } = faceAt(point, leanAt(rowY));
      const dentM = ARMOR_RELIEF_M * rockDepth(x, rowY, z);
      // Spray climbs unevenly, so the wet edge wanders instead of ruling a line.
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

  // The first and last columns are the same rocks, so they must catch the light alike.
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

/** Concrete walkway slab along the top of the armor, with safety posts down each side. */
function buildBreakwaterCrownGeometry(
  obstacle: HarborObstacleSpec,
  slabHeightM: number,
  obstacles: readonly HarborObstacleSpec[],
): BufferGeometry {
  const { center, halfWidthM, halfLengthM, heightM } = obstacle;
  const { cornerM, insetX, insetZ, lipM } = getBreakwaterTaper(2 * halfWidthM, 2 * halfLengthM);
  const halfX = halfWidthM - insetX + lipM;
  const halfZ = halfLengthM - insetZ + lipM;
  const radius = cornerM + lipM;
  const [coreX, coreZ] = [halfX - radius, halfZ - radius];
  const outline = new Shape()
    .absarc(coreX, coreZ, radius, 0, 0.5 * Math.PI)
    .absarc(-coreX, coreZ, radius, 0.5 * Math.PI, Math.PI)
    .absarc(-coreX, -coreZ, radius, Math.PI, 1.5 * Math.PI)
    .absarc(coreX, -coreZ, radius, 1.5 * Math.PI, 2 * Math.PI);
  const slab = new ExtrudeGeometry(outline, {
    depth: slabHeightM - 2 * CROWN_BEVEL_M,
    bevelThickness: CROWN_BEVEL_M,
    bevelSize: CROWN_BEVEL_M,
    bevelOffset: -CROWN_BEVEL_M,
    bevelSegments: 1,
    curveSegments: 8,
  })
    .rotateX(-Math.PI / 2)
    .translate(0, heightM / 2 - slabHeightM + CROWN_BEVEL_M, 0);

  const post = turnProfile(
    [0.25, 0.25, 0.18, 0.16, 0.2, 0.2, 0.13, 0],
    [0, 0.08, 0.14, 0.72, 0.78, 0.88, 0.96, 0.98],
    12,
    1.2,
  );
  // Walkways join where breakwaters meet, so no post may stand in the middle of another's.
  const isClear = ([x, , z]: Point) =>
    !obstacles.some(
      (other) =>
        other !== obstacle &&
        other.kind === "breakwater" &&
        Math.abs(center.x + x - other.x) < other.halfWidthM - 2 &&
        Math.abs(center.z + z - other.z) < other.halfLengthM - 2,
    );
  const spots = spotsAlongSides(2 * halfX, 2 * halfZ, 0.5, 6, heightM / 2).filter(isClear);
  return mergeGeometries([
    projectUv(slab, center, CONCRETE_TILE_M),
    scatter(post, spots).toNonIndexed(),
  ]);
}

/**
 * A flat sheet, reaching `reachM` beyond a structure, for the foam shader to lay on the waves. Its
 * UVs tell how far beyond the footprint a point lies along each axis: 0 at the edge, 1 at the rim.
 */
function buildFoamSkirtGeometry(
  { halfWidthM, halfLengthM, center }: HarborObstacleSpec,
  reachM: number,
): BufferGeometry {
  const [halfX, halfZ] = [halfWidthM + reachM, halfLengthM + reachM];
  // Cells about as fine as the sea's own, or its waves would cut through the sheet.
  const [cellsX, cellsZ] = [Math.ceil(halfX / 1.2), Math.ceil(halfZ / 1.2)];
  const geometry = new PlaneGeometry(2 * halfX, 2 * halfZ, cellsX, cellsZ)
    .rotateX(-Math.PI / 2)
    .translate(0, -center.y, 0);
  const position = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) {
    const beyondX = Math.abs(position.getX(i)) - halfWidthM;
    const beyondZ = Math.abs(position.getZ(i)) - halfLengthM;
    uv.setXY(i, beyondX / reachM, beyondZ / reachM);
  }
  return geometry;
}

/** All parts are built around the obstacle's centre, where mean sea level lies at `-center.y`. */
function createBreakwaterParts(
  obstacle: HarborObstacleSpec,
  obstacles: readonly HarborObstacleSpec[],
) {
  const { center, halfWidthM, halfLengthM, heightM } = obstacle;
  const slabHeightM = Math.min(0.45, 0.14 * heightM);
  const bodyHeightM = Math.max(0.5, heightM - slabHeightM);
  const bodyY = -slabHeightM / 2;
  const armor = buildBreakwaterArmorGeometry(
    2 * halfWidthM,
    bodyHeightM,
    2 * halfLengthM,
    -center.y - bodyY,
  );
  return own({
    armor: armor.translate(0, bodyY, 0),
    crown: tintTide(buildBreakwaterCrownGeometry(obstacle, slabHeightM, obstacles), -center.y),
    foam: buildFoamSkirtGeometry(obstacle, 2.2),
  });
}

const DECK_THICKNESS_M = 0.22;

function createPierParts(obstacle: HarborObstacleSpec) {
  const { center } = obstacle;
  const width = obstacle.halfWidthM * 2;
  const length = obstacle.halfLengthM * 2;
  const topY = obstacle.heightM / 2;
  const waterlineY = -center.y;
  const pontoonHeight = Math.max(0.4, obstacle.heightM - DECK_THICKNESS_M);
  const pontoon = new BoxGeometry(width, pontoonHeight, length, 1, 8, 1);
  const deck = new BoxGeometry(width + 0.08, DECK_THICKNESS_M, length + 0.08);
  const fender = turnProfile(
    [0, 0.11, 0.16, 0.16, 0.11, 0],
    [-0.43, -0.43, -0.36, 0.36, 0.43, 0.43],
    12,
  );
  const fenderY = Math.min(topY - 0.25, waterlineY + 0.45);
  const horn = new CylinderGeometry(0.03, 0.03, 0.46, 8).rotateX(Math.PI / 2);
  const bollard = mergeGeometries([
    turnProfile(
      [0.2, 0.2, 0.1, 0.085, 0.16, 0.16, 0.06, 0],
      [0, 0.035, 0.06, 0.29, 0.34, 0.39, 0.43, 0.43],
      14,
    ),
    // The horn lies along the pier, in line with a boat's mooring ropes.
    (length >= width ? horn : horn.rotateY(Math.PI / 2)).translate(0, 0.2, 0),
  ]);
  return own({
    pontoon: tintTide(
      projectUv(pontoon.translate(0, -DECK_THICKNESS_M / 2, 0), center, CONCRETE_TILE_M),
      waterlineY,
    ),
    // Planks are laid across the pier.
    deck: projectUv(
      deck.translate(0, topY - DECK_THICKNESS_M / 2, 0),
      center,
      TIMBER_TILE_M,
      length >= width ? "x" : "z",
    ),
    fenders: scatter(fender, spotsAlongSides(width, length, -0.09, 5.5, fenderY)),
    bollards: scatter(bollard, spotsAlongSides(width, length, 0.42, 5.5, topY)),
    foam: buildFoamSkirtGeometry(obstacle, 1.6),
  });
}

function createChannelPostParts(obstacle: HarborObstacleSpec) {
  const radius = Math.max(0.35, Math.min(obstacle.halfWidthM, obstacle.halfLengthM));
  const height = Math.max(2.5, obstacle.heightM);
  const lanternY = 0.5 * height + 0.3;
  const cageHalfHeight = 0.335;
  const cagePlate = (y: number) =>
    turnProfile([0, 0.54 * radius, 0.54 * radius, 0], [y - 0.03, y - 0.03, y + 0.03, y + 0.03], 16);
  const cageBar = new CylinderGeometry(0.022, 0.022, 2 * cageHalfHeight, 6);
  const staff = new CylinderGeometry(0.045, 0.045, 0.36, 8);
  const climb = Array.from({ length: 9 }, (_, i) => i / 8);
  const pile = turnProfile(
    [...climb.map((t) => radius * MathUtils.lerp(1.04, 0.9, t)), 0],
    [...climb.map((t) => height * MathUtils.lerp(-0.5, 0.2, t)), 0.2 * height],
    14,
    MASONRY_TILE_M,
  );
  const markFootY = lanternY + cageHalfHeight + 0.3;
  const markTopY = markFootY + 0.8 * radius;
  const parts = own({
    pile: tintTide(pile, -obstacle.center.y),
    column: turnProfile(
      [0.65 * radius, 0.48 * radius, 0],
      [0, 0.5 * height, 0.5 * height],
      16,
      CONCRETE_TILE_M,
    ),
    lantern: new CylinderGeometry(0.42 * radius, 0.42 * radius, 0.55, 16).translate(0, lanternY, 0),
    cage: mergeGeometries([
      cagePlate(lanternY - cageHalfHeight),
      cagePlate(lanternY + cageHalfHeight),
      scatter(cageBar, spotsOnRing(8, 0.5 * radius, lanternY)),
      staff.translate(0, markFootY - 0.15, 0),
    ]),
    // IALA region A: a can to port, a cone pointing up to starboard.
    can: turnProfile(
      [0, 0.36 * radius, 0.36 * radius, 0],
      [markFootY, markFootY, markTopY, markTopY],
      20,
    ),
    cone: turnProfile([0, 0.46 * radius, 0], [markFootY, markFootY, markTopY], 20),
  });
  return { ...parts, lanternY };
}

/** Far enough in from the breakwater's end for the whole lighthouse to stay above its footprint. */
const LIGHTHOUSE_SETBACK_M = 1.5;

/** Stands the lighthouse on the west breakwater's channel end, or returns `null` if there is none. */
export function resolveHarborLighthousePose(obstacles: readonly HarborObstacleSpec[]): Vec3 | null {
  const breakwater = obstacles.find(({ id }) => id === "bw-west");
  if (!breakwater) return null;
  const { center, halfWidthM, heightM, yawRad } = breakwater;
  const along = halfWidthM - LIGHTHOUSE_SETBACK_M;
  return {
    x: center.x + along * Math.cos(yawRad),
    y: center.y + heightM / 2,
    z: center.z + along * Math.sin(yawRad),
  };
}

const LIGHTHOUSE_BEAM_STRENGTH: Readonly<Record<WeatherPresetId, number>> = {
  midday: 0,
  golden: 0.1,
  squall: 0.7,
  dusk: 1,
};

/** Beam level in [0, 1]: a sweep through dusk and squall, a glint at golden hour, off at midday. */
export function computeLighthouseBeamStrength(weather: WeatherPresetId): number {
  return LIGHTHOUSE_BEAM_STRENGTH[weather];
}

/** Linear colour of the lamp. */
const LAMP_COLOR = new Color(1, 0.84, 0.58);
const LANTERN_ROOM_Y = 9.4;
const BEAM_LENGTH_M = 120;
const BEAM_TIP_RADIUS_M = 6.5;
const LENS_RADIUS_M = 0.3;
const BEAM_SWEEP_RAD_PER_SEC = (2 * Math.PI) / 11;
const BEAM_FADE_TAU_SEC = 0.45;

/** Lighthouse parts stand on the breakwater's crown at y = 0, and none reaches past its edge. */
function createLighthouseGeometries(waterlineY: number) {
  // Sunk a little into the crown, with one flat side facing the channel.
  const plinth = turnProfile(
    [1.52, 1.49, 1.39, 1.35, 1],
    [-0.05, 0.72, 0.86, 1.1, 1.1],
    8,
    MASONRY_TILE_M,
  )
    .rotateY(Math.PI / 8)
    .toNonIndexed();
  plinth.computeVertexNormals();

  // Equal steps in height make the lathe's own UVs wrap the painted bands once around and once up.
  const tower = new LatheGeometry(
    Array.from({ length: 11 }, (_, i) => {
      const climb = i / 10;
      return new Vector2(0.88 + 0.34 * (1 - climb) ** 1.6, MathUtils.lerp(1.1, 8.3, climb));
    }),
    40,
  );
  tower.normalizeNormals();

  const bar = (heightM: number) => new CylinderGeometry(0.024, 0.024, heightM, 6);
  const rail = (tubeM: number, y: number) =>
    new TorusGeometry(1.38, tubeM, 6, 40).rotateX(Math.PI / 2).translate(0, y, 0);
  const ironwork = mergeGeometries([
    // The gallery on its flared brackets, and its railing.
    turnProfile([0.9, 1, 1.38, 1.45, 1.45, 0.7], [7.92, 8.08, 8.28, 8.3, 8.42, 8.42], 32),
    scatter(bar(1), spotsOnRing(14, 1.38, 8.92)),
    rail(0.034, 9.42),
    rail(0.02, 8.94),
    // The lantern room's sill, glazing bars and eaves.
    turnProfile([0.76, 0.76, 0.66], [8.42, 8.8, 8.8], 24),
    scatter(bar(1.2), spotsOnRing(8, 0.7, LANTERN_ROOM_Y)),
    turnProfile([0.66, 0.8, 0.9, 0.9, 0.6], [9.98, 9.98, 10.06, 10.14, 10.14], 24),
  ]);
  const roof = new SphereGeometry(0.86, 24, 8, 0, 2 * Math.PI, 0, Math.PI / 2).scale(1, 0.66, 1);
  const dome = mergeGeometries([
    roof.translate(0, 10.14, 0),
    turnProfile([0.16, 0.16, 0.22, 0.1, 0], [10.62, 10.82, 10.86, 10.95, 10.95], 16),
    new SphereGeometry(0.1, 12, 8).translate(0, 11.02, 0),
    new CylinderGeometry(0.012, 0.022, 1, 6).translate(0, 11.56, 0),
  ]);
  const glass = new CylinderGeometry(0.68, 0.68, 1.18, 24, 1, true).translate(0, 9.39, 0);

  // Stacked prisms bulge outwards around the lamp, like a real Fresnel lens.
  const prismEdges = Array.from({ length: 19 }, (_, i) => MathUtils.lerp(-0.45, 0.45, i / 18));
  const lens = turnProfile(
    prismEdges.map((y, i) => (i % 2 ? 0.36 : 0.31) * Math.sqrt(1 - (y / 0.6) ** 2)),
    prismEdges,
    12,
  );
  // Two opposed cones along the Z axis, with uv.y running from the lamp to the far end of each.
  const cone = new CylinderGeometry(BEAM_TIP_RADIUS_M, LENS_RADIUS_M, BEAM_LENGTH_M, 32, 1, true)
    .rotateX(Math.PI / 2)
    .translate(0, 0, BEAM_LENGTH_M / 2);
  const beam = mergeGeometries([cone, cone.clone().rotateY(Math.PI)]);
  return { plinth: tintTide(plinth, waterlineY), tower, ironwork, dome, glass, lens, beam };
}

const FOAM_SKIRT_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorld;
${WAVE_GLSL}
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  world.y = waveElevation(world.xz - uWaveCenter) + 0.08;
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FOAM_SKIRT_FRAGMENT = /* glsl */ `
uniform sampler2D uFoam;
uniform float uTime;
varying vec2 vUv;
varying vec3 vWorld;
${SKY_GLSL}
void main() {
  vec2 drift = vec2(0.021, -0.016) * uTime;
  float coarse = texture2D(uFoam, vWorld.xz / 4.3 + drift).r;
  float lace = 0.6 * coarse + 0.4 * texture2D(uFoam, vWorld.zx / 1.7 - drift).r;
  // Densest against the structure, with the lace itself fraying the outer edge.
  float offshore = length(max(vUv, 0.0)) - 0.5 * coarse;
  float collar = 1.0 - smoothstep(0.0, 0.85, offshore);
  float alpha = collar * (0.25 + 0.6 * smoothstep(0.03, 0.3, lace));
  vec3 foam = 0.75 * (skyIrradiance(vec3(0.0, 1.0, 0.0)) + SUN_TINT * 0.25);
  vec3 toEye = cameraPosition - vWorld;
  float d = max(length(toEye), 1e-4);
  gl_FragColor = vec4(applyHaze(foam, toEye / d, d), alpha);
}
`;

const BEAM_VERTEX = /* glsl */ `
varying vec3 vWorld;
varying vec3 vLamp;
varying vec3 vAxis;
varying float vAlong;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vLamp = modelMatrix[3].xyz;
  vAxis = modelMatrix[2].xyz;
  vAlong = uv.y;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const BEAM_FRAGMENT = /* glsl */ `
uniform float uBeamStrength;
varying vec3 vWorld;
varying vec3 vLamp;
varying vec3 vAxis;
varying float vAlong;
${SKY_GLSL}
const vec3 LAMP = ${glslColor(LAMP_COLOR)};
const float SPREAD = ${((BEAM_TIP_RADIUS_M - LENS_RADIUS_M) / BEAM_LENGTH_M).toFixed(6)};
void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = max(length(toEye), 1e-4);
  vec3 view = toEye / dist;
  // The true cone's normal at this very pixel, as interpolated ones would show the mesh's facets.
  vec3 fromLamp = vWorld - vLamp;
  vec3 axis = vAxis * sign(dot(fromLamp, vAxis));
  vec3 radial = normalize(fromLamp - axis * dot(fromLamp, axis));
  vec3 normal = normalize(radial - axis * SPREAD);
  // An inverted Fresnel term: lit haze is deepest along the axis and thins to nothing at the edges.
  // A sight line that follows the beam crosses more of it than one that cuts straight across.
  float across = max(length(cross(view, axis)), 0.5);
  float facing = min(abs(dot(normal, view)) / across, 1.0);
  float depth = facing * facing / across;
  float reach = (1.0 - vAlong) * (1.0 - vAlong) / (1.0 + 4.0 * vAlong);
  // Haze also hides the beam, but its own glow is already in the picture behind.
  vec3 light = applyHaze(LAMP, view, dist) - applyHaze(vec3(0.0), view, dist);
  gl_FragColor = vec4(light * 0.24 * uBeamStrength * depth * reach, 1.0);
}
`;

type Rgb = readonly [r: number, g: number, b: number];

function paint(color: string, roughness: number, metalness = 0): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, roughness, metalness });
}

/** The mean colours of a photograph, listed from its bottom band up, to show until it has loaded. */
function createStandIn(...bands: readonly Rgb[]): Texture {
  const texels = new Uint8Array(bands.flatMap((rgb) => [...rgb, 255]));
  const texture = new DataTexture(texels, 1, bands.length);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

interface PhotoSlot {
  readonly url: string;
  readonly uniform: IUniform<Texture>;
  readonly onLoad: (texture: Texture) => void;
}

/**
 * Lets `TextureUniform` stream a photograph into the same built-in slot of some materials. The slot
 * is never empty, so three.js keeps the shader it compiled for the stand-in.
 */
function photoSlot(
  url: string,
  slot: "map" | "normalMap" | "roughnessMap",
  ...materials: readonly [MeshStandardMaterial, ...MeshStandardMaterial[]]
): PhotoSlot {
  return {
    url,
    uniform: {
      get value() {
        return materials[0][slot]!;
      },
      set value(texture) {
        for (const material of materials) material[slot] = texture;
      },
    },
    onLoad: slot === "map" ? tileColorTexture : tileDataTexture,
  };
}

function PhotoTextures({ slots }: { readonly slots: readonly PhotoSlot[] }) {
  return slots.map((slot) => <TextureUniform key={slot.url} {...slot} />);
}

function createHarborMaterials() {
  const stoneStandIn = createStandIn([128, 125, 118]);
  const timberStandIn = createStandIn([150, 144, 135]);
  const concreteStandIn = createStandIn([162, 162, 158]);
  const stone = {
    map: stoneStandIn,
    normalMap: FLAT_NORMAL_TEXEL,
    roughnessMap: WHITE_TEXEL,
    vertexColors: true,
  };
  const stoneArmor = new MeshStandardMaterial(stone);
  const wetStone = new MeshStandardMaterial({ ...stone, roughness: 0.5 });
  const timberDeck = new MeshStandardMaterial({
    map: timberStandIn,
    normalMap: FLAT_NORMAL_TEXEL,
    roughnessMap: WHITE_TEXEL,
  });
  const cast = { map: concreteStandIn, normalMap: FLAT_NORMAL_TEXEL };
  const concrete = new MeshStandardMaterial({ ...cast, roughness: 0.86, vertexColors: true });
  // The same photograph under a coat of whitewash.
  const postColumn = new MeshStandardMaterial({
    ...cast,
    color: new Color(2, 2, 2),
    roughness: 0.62,
  });
  const lantern = (color: string) =>
    new MeshStandardMaterial({ color, emissive: color, roughness: 0.25 });
  const lanterns = own({
    red: lantern("#d61f26"),
    green: lantern("#0f9d4f"),
    white: lantern("#f1f5f9"),
  });

  const uFoam: IUniform<Texture> = { value: BLACK_TEXEL };
  const urls = HARBOR_PBR_TEXTURE_URLS;
  return {
    ...own({
      stoneStandIn,
      timberStandIn,
      concreteStandIn,
      stoneArmor,
      wetStone,
      timberDeck,
      concrete,
      postColumn,
      lanterns,
      rubberFender: paint("#1c2228", 0.78, 0.08),
      steelBollard: paint("#cfd8df", 0.3, 0.85),
      wroughtIron: paint("#23292d", 0.55, 0.6),
      daymarkRed: paint("#c3161c", 0.45),
      daymarkGreen: paint("#0b7d3b", 0.45),
      foamSkirt: new ShaderMaterial({
        uniforms: { ...oceanWaves.uniforms, ...atmosphereUniforms.uniforms, uFoam },
        vertexShader: FOAM_SKIRT_VERTEX,
        fragmentShader: FOAM_SKIRT_FRAGMENT,
        transparent: true,
        depthWrite: false,
      }),
    }),
    /** In the group order of `buildBreakwaterArmorGeometry`. */
    armorFaces: [stoneArmor, wetStone],
    photos: [
      photoSlot(urls.stoneAlbedo, "map", stoneArmor, wetStone),
      photoSlot(urls.stoneNormal, "normalMap", stoneArmor, wetStone),
      photoSlot(urls.stoneRoughness, "roughnessMap", stoneArmor, wetStone),
      photoSlot(urls.timberAlbedo, "map", timberDeck),
      photoSlot(urls.timberNormal, "normalMap", timberDeck),
      photoSlot(urls.timberRoughness, "roughnessMap", timberDeck),
      photoSlot(urls.concreteAlbedo, "map", concrete, postColumn),
      photoSlot(urls.concreteNormal, "normalMap", concrete, postColumn),
      { url: "/textures/foam_noise.webp", uniform: uFoam, onLoad: tileDataTexture },
    ],
    /** Lights a beacon's glass, from 0 for its faint glint by day to 1 at the peak of a pulse. */
    setBeaconLevel(color: BeaconColor, level: number): void {
      lanterns[color].emissiveIntensity = 0.35 + 2 * level;
    },
  };
}

type HarborMaterials = ReturnType<typeof createHarborMaterials>;

function createLighthouseAssets(waterlineY: number) {
  const white: Rgb = [205, 202, 196];
  const red: Rgb = [180, 82, 76];
  const towerStandIn = createStandIn(white, red, white, red);
  const masonry = new MeshStandardMaterial({
    map: towerStandIn,
    normalMap: FLAT_NORMAL_TEXEL,
    roughness: 0.72,
  });
  const lamp = new MeshStandardMaterial({
    color: "#9fb8ac",
    emissive: LAMP_COLOR,
    emissiveIntensity: 0,
    roughness: 0.12,
    metalness: 0.5,
  });
  const uBeamStrength = { value: 0 };
  // The painted bands climb the tower once, so only its girth repeats the photograph.
  const wrapAround = ({ onLoad, ...slot }: PhotoSlot): PhotoSlot => ({
    ...slot,
    onLoad(texture) {
      onLoad(texture);
      texture.wrapT = ClampToEdgeWrapping;
    },
  });
  return {
    ...own({
      ...createLighthouseGeometries(waterlineY),
      towerStandIn,
      masonry,
      lamp,
      domePaint: paint("#1d2a2c", 0.34, 0.2),
      pane: new MeshPhysicalMaterial({
        color: "#cfe3ea",
        roughness: 0.05,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
      }),
      lightCone: new ShaderMaterial({
        uniforms: { ...atmosphereUniforms.uniforms, uBeamStrength },
        vertexShader: BEAM_VERTEX,
        fragmentShader: BEAM_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        side: DoubleSide,
      }),
    }),
    photos: [
      photoSlot(HARBOR_PBR_TEXTURE_URLS.towerAlbedo, "map", masonry),
      photoSlot(HARBOR_PBR_TEXTURE_URLS.towerNormal, "normalMap", masonry),
    ].map(wrapAround),
    /** Eases the lamp towards `target`; `aim` is 1 while a beam points straight at the viewer. */
    shine(target: number, aim: number, deltaSec: number): number {
      const blend = 1 - Math.exp(-Math.min(deltaSec, 0.25) / BEAM_FADE_TAU_SEC);
      uBeamStrength.value += (target - uBeamStrength.value) * blend;
      lamp.emissiveIntensity = uBeamStrength.value * (4 + 20 * aim ** 80);
      return uBeamStrength.value;
    },
  };
}

interface StructureProps {
  readonly obstacle: HarborObstacleSpec;
  readonly materials: HarborMaterials;
}

function BreakwaterStructure({
  obstacle,
  materials,
  obstacles,
}: StructureProps & { readonly obstacles: readonly HarborObstacleSpec[] }) {
  const parts = useDisposable(
    () => createBreakwaterParts(obstacle, obstacles),
    [obstacle, obstacles],
  );
  return (
    <group
      name={`harbor-breakwater-${obstacle.id}`}
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
    >
      <mesh geometry={parts.armor} material={materials.armorFaces} castShadow receiveShadow />
      <mesh geometry={parts.crown} material={materials.concrete} castShadow receiveShadow />
      <mesh geometry={parts.foam} material={materials.foamSkirt} renderOrder={1} />
    </group>
  );
}

function PierDockStructure({ obstacle, materials }: StructureProps) {
  const parts = useDisposable(() => createPierParts(obstacle), [obstacle]);
  return (
    <group
      name={`harbor-dock-${obstacle.id}`}
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
    >
      <mesh geometry={parts.pontoon} material={materials.concrete} castShadow receiveShadow />
      <mesh geometry={parts.deck} material={materials.timberDeck} castShadow receiveShadow />
      <mesh geometry={parts.fenders} material={materials.rubberFender} castShadow />
      <mesh geometry={parts.bollards} material={materials.steelBollard} castShadow />
      <mesh geometry={parts.foam} material={materials.foamSkirt} renderOrder={1} />
    </group>
  );
}

const BEACON_GLOW: Readonly<Record<BeaconColor, string>> = {
  red: "#ff3333",
  green: "#22ff77",
  white: "#fff8e6",
};
const BEACON_PULSE_RAD_PER_SEC = (2 * Math.PI) / 3.2;

function ChannelPostStructure({
  obstacle,
  materials,
  nightBoost,
}: StructureProps & { readonly nightBoost: number }) {
  const parts = useDisposable(() => createChannelPostParts(obstacle), [obstacle]);
  const color = obstacle.beaconColor ?? "white";
  const lightRef = useRef<PointLight>(null);
  const phaseRef = useRef(0);

  useFrame((_, delta) => {
    phaseRef.current = (phaseRef.current + delta * BEACON_PULSE_RAD_PER_SEC) % (2 * Math.PI);
    const level = nightBoost * (0.65 + 0.35 * Math.sin(phaseRef.current));
    materials.setBeaconLevel(color, level);
    if (lightRef.current) lightRef.current.intensity = 6.5 * level;
  });

  return (
    <group
      name={`harbor-beacon-${obstacle.id}`}
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
    >
      <mesh geometry={parts.pile} material={materials.stoneArmor} castShadow receiveShadow />
      <mesh geometry={parts.column} material={materials.postColumn} castShadow />
      <mesh geometry={parts.lantern} material={materials.lanterns[color]} />
      <mesh geometry={parts.cage} material={materials.wroughtIron} castShadow />
      {color === "red" && <mesh geometry={parts.can} material={materials.daymarkRed} castShadow />}
      {color === "green" && (
        <mesh geometry={parts.cone} material={materials.daymarkGreen} castShadow />
      )}
      {nightBoost > 0 && (
        <pointLight
          ref={lightRef}
          position={[0, parts.lanternY, 0]}
          color={BEACON_GLOW[color]}
          distance={36}
          decay={2}
        />
      )}
    </group>
  );
}

function HarborLighthouse({
  pose,
  materials,
  weather,
  nightBoost,
}: {
  readonly pose: Vec3;
  readonly materials: HarborMaterials;
  readonly weather: WeatherPresetId;
  readonly nightBoost: number;
}) {
  const opticRef = useRef<Group>(null);
  const beamRef = useRef<Mesh>(null);
  const assets = useDisposable(() => createLighthouseAssets(-pose.y), [pose.y]);

  useFrame(({ camera }, delta) => {
    const optic = opticRef.current;
    const beam = beamRef.current;
    if (!optic || !beam) return;
    const turn = (optic.rotation.y + delta * BEAM_SWEEP_RAD_PER_SEC) % (2 * Math.PI);
    optic.rotation.y = turn;
    const toEyeX = camera.position.x - pose.x;
    const toEyeZ = camera.position.z - pose.z;
    const alongBeam = Math.abs(toEyeX * Math.sin(turn) + toEyeZ * Math.cos(turn));
    const aim = alongBeam / Math.max(Math.hypot(toEyeX, toEyeZ), 1e-3);
    beam.visible = assets.shine(computeLighthouseBeamStrength(weather), aim, delta) > 0.004;
  });

  return (
    <group name="harbor-lighthouse" position={[pose.x, pose.y, pose.z]}>
      <mesh geometry={assets.plinth} material={materials.stoneArmor} castShadow receiveShadow />
      <mesh geometry={assets.tower} material={assets.masonry} castShadow receiveShadow />
      <mesh geometry={assets.ironwork} material={materials.wroughtIron} castShadow />
      <mesh geometry={assets.dome} material={assets.domePaint} castShadow />
      <mesh geometry={assets.glass} material={assets.pane} />
      <group ref={opticRef} name="harbor-lighthouse-optic" position={[0, LANTERN_ROOM_Y, 0]}>
        <mesh geometry={assets.lens} material={assets.lamp} />
        <mesh ref={beamRef} geometry={assets.beam} material={assets.lightCone} />
      </group>
      {/* Floods the painted tower from the seaward side, which the moon leaves in the dark. */}
      {nightBoost > 0 && (
        <pointLight
          position={[2.6, 5.2, -3.3]}
          color={LAMP_COLOR}
          intensity={7 * nightBoost}
          distance={40}
          decay={2}
        />
      )}
      <PhotoTextures slots={assets.photos} />
    </group>
  );
}

/**
 * Renders the nearshore harbor (rock-armored breakwaters, timber-decked piers and lateral beacons)
 * 1:1 from `activeCourse.obstacles`, plus the lighthouse on the west breakwater, whenever
 * `shouldRenderHarborObstacles` allows it. Photographs stream in behind neutral stand-ins.
 */
export function NearshoreHarbor() {
  const mode = useAppStore((state) => state.mode);
  const course = useAppStore((state) => state.activeCourse);
  const activeDatasetMeta = useAppStore((state) => state.activeDatasetMeta);
  const weather = useAppStore((state) => state.weatherPreset);
  const materials = useDisposable(createHarborMaterials);

  if (!shouldRenderHarborObstacles({ mode, course, activeDatasetMeta })) return null;
  const { obstacles } = course;
  const nightBoost = getWeatherAtmosphere(weather).navLightStrength;
  const lighthousePose = resolveHarborLighthousePose(obstacles);

  return (
    <>
      <group name="NearshoreHarborRoot">
        {obstacles.map((obstacle) => {
          const shared = { obstacle, materials };
          switch (obstacle.kind) {
            case "breakwater":
              return <BreakwaterStructure key={obstacle.id} {...shared} obstacles={obstacles} />;
            case "channel-post":
              return <ChannelPostStructure key={obstacle.id} {...shared} nightBoost={nightBoost} />;
            default:
              return <PierDockStructure key={obstacle.id} {...shared} />;
          }
        })}
      </group>
      {lighthousePose && (
        <HarborLighthouse
          pose={lighthousePose}
          materials={materials}
          weather={weather}
          nightBoost={nightBoost}
        />
      )}
      <PhotoTextures slots={materials.photos} />
    </>
  );
}
