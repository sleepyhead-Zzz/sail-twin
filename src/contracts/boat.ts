import type { Vec3 } from "./coordinates";

export interface BuoyancyStation extends Vec3 {
  readonly id: string;
  readonly weight: number;
}

export interface BoatRigDimensions {
  readonly loaM: number;
  readonly bowZ: number;
  readonly sternZ: number;
  readonly beamM: number;
  readonly draftM: number;
  readonly freeboardM: number;
  readonly waterlineY: number;
  readonly displacementKg: number;
  readonly mastHeightM: number;
  readonly mastBaseZ: number;
  readonly boomLengthM: number;
  readonly boomHeightM: number;
  readonly rudderAxisZ: number;
  readonly rudderDepthM: number;
  readonly forestayTackZ: number;
  readonly forestayTopY: number;
  readonly buoyancyStations: readonly BuoyancyStation[];
}

/** Boat-local metres, with the waterline at the origin and the bow along -Z. */
export const BOAT_RIG_DIMENSIONS = {
  loaM: 11,
  bowZ: -5.5,
  sternZ: 5.5,
  beamM: 3.5,
  draftM: 2.1,
  freeboardM: 1.15,
  waterlineY: 0,
  displacementKg: 5800,
  mastHeightM: 15,
  mastBaseZ: -0.45,
  boomLengthM: 4.6,
  boomHeightM: 1.85,
  rudderAxisZ: 4.85,
  rudderDepthM: 1.45,
  forestayTackZ: -5.25,
  forestayTopY: 13.8,
  buoyancyStations: [
    { id: "bow", x: 0, y: 0, z: -4.75, weight: 0.0625 },
    { id: "forwardPort", x: -0.95, y: 0, z: -2.75, weight: 0.125 },
    { id: "forwardStarboard", x: 0.95, y: 0, z: -2.75, weight: 0.125 },
    { id: "midshipPort", x: -1.5, y: 0, z: 0, weight: 0.1875 },
    { id: "midshipStarboard", x: 1.5, y: 0, z: 0, weight: 0.1875 },
    { id: "aftPort", x: -1.25, y: 0, z: 2.75, weight: 0.125 },
    { id: "aftStarboard", x: 1.25, y: 0, z: 2.75, weight: 0.125 },
    { id: "stern", x: 0, y: 0, z: 4.75, weight: 0.0625 },
  ],
} as const satisfies BoatRigDimensions;

export const BOAT_NODE_NAMES = {
  BoatRoot: "BoatRoot",
  HullSlot: "HullSlot",
  HullMesh: "HullMesh",
  DeckAndFittings: "DeckAndFittings",
  KeelMesh: "KeelMesh",
  RudderPivot: "RudderPivot",
  RudderBladeMesh: "RudderBladeMesh",
  MastGroup: "MastGroup",
  MastMesh: "MastMesh",
  BoomPivot: "BoomPivot",
  BoomMesh: "BoomMesh",
  MainSailMesh: "MainSailMesh",
  ForestayPivot: "ForestayPivot",
  JibSailMesh: "JibSailMesh",
} as const;
