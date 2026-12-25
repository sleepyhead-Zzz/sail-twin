import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  LatheGeometry,
  MathUtils,
  PlaneGeometry,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector2,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { HarborObstacleSpec, Vec3 } from "@/contracts";
import type { Disposable } from "../../useDisposable";
import { buildBreakwaterArmorGeometry, getBreakwaterTaper, tintTide } from "./breakwaterArmor";

export { buildBreakwaterArmorGeometry } from "./breakwaterArmor";

/** The same stones as 0.4 m building blocks. */
const MASONRY_TILE_M = 2.2;
/** 20 planks of 145 mm. */
const TIMBER_TILE_M = 2.9;
const CONCRETE_TILE_M = 3;

const CROWN_BEVEL_M = 0.05;
const DECK_THICKNESS_M = 0.22;

/** Far enough in from the breakwater's end for the whole lighthouse to stay above its footprint. */
const LIGHTHOUSE_SETBACK_M = 1.5;

export const LANTERN_ROOM_Y = 9.4;
export const BEAM_LENGTH_M = 120;
export const BEAM_TIP_RADIUS_M = 6.5;
export const LENS_RADIUS_M = 0.3;

type Point = readonly [x: number, y: number, z: number];

/** Bundles GPU resources so `useDisposable` releases them together. */
export function own<T extends Readonly<Record<string, Disposable>>>(parts: T) {
  return {
    ...parts,
    dispose() {
      for (const part of Object.values(parts)) part.dispose();
    },
  };
}

/** Merges intermediate geometries into one draw call and disposes every source geometry immediately. */
export function mergeAndDispose(parts: readonly BufferGeometry[]): BufferGeometry {
  try {
    return mergeGeometries(parts as BufferGeometry[]);
  } finally {
    for (const part of parts) part.dispose();
  }
}

/** Converts an indexed geometry to non-indexed form and immediately disposes the indexed source. */
export function toNonIndexedAndDispose(geometry: BufferGeometry): BufferGeometry {
  if (geometry.index === null) return geometry;
  try {
    return geometry.toNonIndexed();
  } finally {
    geometry.dispose();
  }
}

/** Repeats a template geometry at every spot in one draw call, disposing both template and clones. */
function scatter(part: BufferGeometry, spots: readonly Point[]): BufferGeometry {
  const clones: BufferGeometry[] = [];
  try {
    for (const [x, y, z] of spots) {
      clones.push(part.clone().translate(x, y, z));
    }
    return mergeGeometries(clones);
  } finally {
    for (const clone of clones) clone.dispose();
    part.dispose();
  }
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
  const slab = projectUv(
    new ExtrudeGeometry(outline, {
      depth: slabHeightM - 2 * CROWN_BEVEL_M,
      bevelThickness: CROWN_BEVEL_M,
      bevelSize: CROWN_BEVEL_M,
      bevelOffset: -CROWN_BEVEL_M,
      bevelSegments: 1,
      curveSegments: 8,
    })
      .rotateX(-Math.PI / 2)
      .translate(0, heightM / 2 - slabHeightM + CROWN_BEVEL_M, 0),
    center,
    CONCRETE_TILE_M,
  );

  const isClear = ([x, , z]: Point) =>
    !obstacles.some(
      (other) =>
        other !== obstacle &&
        other.kind === "breakwater" &&
        Math.abs(center.x + x - other.x) < other.halfWidthM - 2 &&
        Math.abs(center.z + z - other.z) < other.halfLengthM - 2,
    );
  const spots = spotsAlongSides(2 * halfX, 2 * halfZ, 0.5, 6, heightM / 2).filter(isClear);
  if (spots.length === 0) return slab;

  const post = turnProfile(
    [0.25, 0.25, 0.18, 0.16, 0.2, 0.2, 0.13, 0],
    [0, 0.08, 0.14, 0.72, 0.78, 0.88, 0.96, 0.98],
    12,
    1.2,
  );
  const posts = toNonIndexedAndDispose(scatter(post, spots));
  return mergeAndDispose([slab, posts]);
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
export function createBreakwaterParts(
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

export function createPierParts(obstacle: HarborObstacleSpec) {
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
  const bollard = mergeAndDispose([
    turnProfile(
      [0.2, 0.2, 0.1, 0.085, 0.16, 0.16, 0.06, 0],
      [0, 0.035, 0.06, 0.29, 0.34, 0.39, 0.43, 0.43],
      14,
    ),
    (length >= width ? horn : horn.rotateY(Math.PI / 2)).translate(0, 0.2, 0),
  ]);
  return own({
    pontoon: tintTide(
      projectUv(pontoon.translate(0, -DECK_THICKNESS_M / 2, 0), center, CONCRETE_TILE_M),
      waterlineY,
    ),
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

export function createChannelPostParts(obstacle: HarborObstacleSpec) {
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
    cage: mergeAndDispose([
      cagePlate(lanternY - cageHalfHeight),
      cagePlate(lanternY + cageHalfHeight),
      scatter(cageBar, spotsOnRing(8, 0.5 * radius, lanternY)),
      staff.translate(0, markFootY - 0.15, 0),
    ]),
    can: turnProfile(
      [0, 0.36 * radius, 0.36 * radius, 0],
      [markFootY, markFootY, markTopY, markTopY],
      20,
    ),
    cone: turnProfile([0, 0.46 * radius, 0], [markFootY, markFootY, markTopY], 20),
  });
  return { ...parts, lanternY };
}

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

/** Lighthouse parts stand on the breakwater's crown at y = 0, and none reaches past its edge. */
export function createLighthouseGeometries(waterlineY: number) {
  const plinth = toNonIndexedAndDispose(
    turnProfile(
      [1.52, 1.49, 1.39, 1.35, 1],
      [-0.05, 0.72, 0.86, 1.1, 1.1],
      8,
      MASONRY_TILE_M,
    ).rotateY(Math.PI / 8),
  );
  plinth.computeVertexNormals();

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
  const ironwork = mergeAndDispose([
    turnProfile([0.9, 1, 1.38, 1.45, 1.45, 0.7], [7.92, 8.08, 8.28, 8.3, 8.42, 8.42], 32),
    scatter(bar(1), spotsOnRing(14, 1.38, 8.92)),
    rail(0.034, 9.42),
    rail(0.02, 8.94),
    turnProfile([0.76, 0.76, 0.66], [8.42, 8.8, 8.8], 24),
    scatter(bar(1.2), spotsOnRing(8, 0.7, LANTERN_ROOM_Y)),
    turnProfile([0.66, 0.8, 0.9, 0.9, 0.6], [9.98, 9.98, 10.06, 10.14, 10.14], 24),
  ]);
  const roof = new SphereGeometry(0.86, 24, 8, 0, 2 * Math.PI, 0, Math.PI / 2).scale(1, 0.66, 1);
  const dome = mergeAndDispose([
    roof.translate(0, 10.14, 0),
    turnProfile([0.16, 0.16, 0.22, 0.1, 0], [10.62, 10.82, 10.86, 10.95, 10.95], 16),
    new SphereGeometry(0.1, 12, 8).translate(0, 11.02, 0),
    new CylinderGeometry(0.012, 0.022, 1, 6).translate(0, 11.56, 0),
  ]);
  const glass = new CylinderGeometry(0.68, 0.68, 1.18, 24, 1, true).translate(0, 9.39, 0);

  const prismEdges = Array.from({ length: 19 }, (_, i) => MathUtils.lerp(-0.45, 0.45, i / 18));
  const lens = turnProfile(
    prismEdges.map((y, i) => (i % 2 ? 0.36 : 0.31) * Math.sqrt(1 - (y / 0.6) ** 2)),
    prismEdges,
    12,
  );
  const cone = new CylinderGeometry(BEAM_TIP_RADIUS_M, LENS_RADIUS_M, BEAM_LENGTH_M, 32, 1, true)
    .rotateX(Math.PI / 2)
    .translate(0, 0, BEAM_LENGTH_M / 2);
  const beam = mergeAndDispose([cone, cone.clone().rotateY(Math.PI)]);
  return { plinth: tintTide(plinth, waterlineY), tower, ironwork, dome, glass, lens, beam };
}
