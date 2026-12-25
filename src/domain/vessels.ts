import {
  BOAT_RIG_DIMENSIONS,
  DEG_TO_RAD,
  type BoatRigDimensions,
  type PolarTable,
  type VesselProfile,
  type VesselProfileId,
} from "@/contracts";

export const VESSEL_PROFILE_IDS: readonly VesselProfileId[] = [
  "trainer-7m",
  "racer-11m",
  "cruiser-13m",
] as const;

export const DEFAULT_VESSEL_PROFILE_ID: VesselProfileId = "racer-11m";

const TWA_BREAKPOINTS_DEG = [0, 32, 40, 52, 70, 90, 115, 140, 165, 180] as const;
const TWA_BREAKPOINTS_RAD = TWA_BREAKPOINTS_DEG.map((deg) => deg * DEG_TO_RAD);
const TWS_BREAKPOINTS_MPS = [0, 3, 5, 7.5, 10, 13, 18, 25] as const;

const TRAINER_7M_DIMENSIONS: BoatRigDimensions = {
  loaM: 7.0,
  bowZ: -3.5,
  sternZ: 3.5,
  beamM: 2.3,
  draftM: 1.45,
  freeboardM: 0.78,
  waterlineY: 0,
  displacementKg: 1350,
  mastHeightM: 9.8,
  mastBaseZ: -0.3,
  boomLengthM: 3.1,
  boomHeightM: 1.35,
  rudderAxisZ: 3.15,
  rudderDepthM: 1.05,
  forestayTackZ: -3.35,
  forestayTopY: 9.0,
  buoyancyStations: [
    { id: "bow", x: 0, y: 0, z: -3.0, weight: 0.0625 },
    { id: "forwardPort", x: -0.62, y: 0, z: -1.75, weight: 0.125 },
    { id: "forwardStarboard", x: 0.62, y: 0, z: -1.75, weight: 0.125 },
    { id: "midshipPort", x: -0.98, y: 0, z: 0, weight: 0.1875 },
    { id: "midshipStarboard", x: 0.98, y: 0, z: 0, weight: 0.1875 },
    { id: "aftPort", x: -0.82, y: 0, z: 1.75, weight: 0.125 },
    { id: "aftStarboard", x: 0.82, y: 0, z: 1.75, weight: 0.125 },
    { id: "stern", x: 0, y: 0, z: 3.0, weight: 0.0625 },
  ],
};

const CRUISER_13M_DIMENSIONS: BoatRigDimensions = {
  loaM: 13.0,
  bowZ: -6.5,
  sternZ: 6.5,
  beamM: 4.15,
  draftM: 2.25,
  freeboardM: 1.45,
  waterlineY: 0,
  displacementKg: 10_800,
  mastHeightM: 17.5,
  mastBaseZ: -0.55,
  boomLengthM: 5.2,
  boomHeightM: 2.15,
  rudderAxisZ: 5.75,
  rudderDepthM: 1.65,
  forestayTackZ: -6.2,
  forestayTopY: 16.2,
  buoyancyStations: [
    { id: "bow", x: 0, y: 0, z: -5.6, weight: 0.0625 },
    { id: "forwardPort", x: -1.15, y: 0, z: -3.25, weight: 0.125 },
    { id: "forwardStarboard", x: 1.15, y: 0, z: -3.25, weight: 0.125 },
    { id: "midshipPort", x: -1.8, y: 0, z: 0, weight: 0.1875 },
    { id: "midshipStarboard", x: 1.8, y: 0, z: 0, weight: 0.1875 },
    { id: "aftPort", x: -1.48, y: 0, z: 3.25, weight: 0.125 },
    { id: "aftStarboard", x: 1.48, y: 0, z: 3.25, weight: 0.125 },
    { id: "stern", x: 0, y: 0, z: 5.6, weight: 0.0625 },
  ],
};

const TRAINER_7M_POLAR: PolarTable = {
  twsMps: TWS_BREAKPOINTS_MPS,
  twaRad: TWA_BREAKPOINTS_RAD,
  speedsMps: [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0.9, 1.45, 1.85, 2.15, 2.25, 2.15, 1.85, 1.45, 1.25],
    [0, 1.35, 2.1, 2.55, 2.9, 3.05, 2.95, 2.6, 2.05, 1.8],
    [0, 1.75, 2.6, 3.05, 3.45, 3.65, 3.65, 3.3, 2.65, 2.35],
    [0, 1.95, 2.85, 3.3, 3.75, 4.05, 4.2, 3.85, 3.15, 2.8],
    [0, 2.05, 2.95, 3.45, 3.95, 4.35, 4.65, 4.35, 3.6, 3.2],
    [0, 2.0, 2.9, 3.45, 4.05, 4.55, 5.0, 4.8, 4.0, 3.55],
    [0, 1.85, 2.75, 3.3, 3.95, 4.45, 4.95, 4.85, 4.1, 3.65],
  ],
};

const RACER_11M_POLAR: PolarTable = {
  twsMps: TWS_BREAKPOINTS_MPS,
  twaRad: TWA_BREAKPOINTS_RAD,
  speedsMps: [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 1.15, 1.85, 2.3, 2.65, 2.75, 2.6, 2.25, 1.75, 1.5],
    [0, 1.75, 2.65, 3.15, 3.55, 3.7, 3.55, 3.15, 2.5, 2.15],
    [0, 2.25, 3.25, 3.75, 4.15, 4.35, 4.3, 3.9, 3.15, 2.75],
    [0, 2.5, 3.55, 4.05, 4.5, 4.8, 4.9, 4.55, 3.75, 3.3],
    [0, 2.6, 3.7, 4.2, 4.7, 5.1, 5.35, 5.05, 4.25, 3.75],
    [0, 2.55, 3.65, 4.2, 4.8, 5.25, 5.65, 5.45, 4.65, 4.15],
    [0, 2.35, 3.45, 4.05, 4.65, 5.15, 5.6, 5.5, 4.75, 4.25],
  ],
};

const CRUISER_13M_POLAR: PolarTable = {
  twsMps: TWS_BREAKPOINTS_MPS,
  twaRad: TWA_BREAKPOINTS_RAD,
  speedsMps: [
    [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0.95, 1.6, 2.1, 2.45, 2.6, 2.45, 2.1, 1.65, 1.4],
    [0, 1.5, 2.35, 2.95, 3.4, 3.6, 3.45, 3.05, 2.45, 2.1],
    [0, 2.0, 3.0, 3.6, 4.1, 4.35, 4.25, 3.85, 3.15, 2.75],
    [0, 2.3, 3.4, 4.0, 4.5, 4.8, 4.85, 4.45, 3.75, 3.3],
    [0, 2.45, 3.6, 4.2, 4.75, 5.1, 5.2, 4.9, 4.2, 3.75],
    [0, 2.4, 3.6, 4.25, 4.85, 5.25, 5.45, 5.2, 4.55, 4.1],
    [0, 2.25, 3.45, 4.1, 4.75, 5.15, 5.4, 5.25, 4.65, 4.2],
  ],
};

export const VESSEL_PROFILES: Readonly<Record<VesselProfileId, VesselProfile>> = {
  "trainer-7m": {
    id: "trainer-7m",
    name: "7m Sport Trainer",
    dimensions: TRAINER_7M_DIMENSIONS,
    inertiaDiagonal: { x: 7_200, y: 8_200, z: 1_900 },
    mainSailAreaM2: 16.5,
    jibSailAreaM2: 10.5,
    sailCeHeightM: 3.5,
    mainCeZM: 0.8,
    jibCeZM: -1.25,
    noGoRad: 0.58,
    hullSpeedMps: 2.75,
    hullDragScale: 0.34,
    keelAuthorityScale: 0.36,
    rudderAuthorityScale: 0.42,
    angularDampingScale: 0.25,
    stability: {
      gmM: 1.05,
      maxGzM: 0.72,
      maxGzAngleRad: 52 * DEG_TO_RAD,
      avsRad: 112 * DEG_TO_RAD,
    },
    polar: TRAINER_7M_POLAR,
    visualScale: 7 / 11,
  },
  "racer-11m": {
    id: "racer-11m",
    name: "11m Performance Sloop",
    dimensions: BOAT_RIG_DIMENSIONS,
    inertiaDiagonal: { x: 46_000, y: 51_000, z: 10_500 },
    mainSailAreaM2: 38,
    jibSailAreaM2: 27,
    sailCeHeightM: 5.2,
    mainCeZM: 1.25,
    jibCeZM: -1.9,
    noGoRad: 0.56,
    hullSpeedMps: 3.4,
    hullDragScale: 1.0,
    keelAuthorityScale: 1.0,
    rudderAuthorityScale: 1.0,
    angularDampingScale: 1.0,
    stability: {
      gmM: 1.35,
      maxGzM: 1.05,
      maxGzAngleRad: 58 * DEG_TO_RAD,
      avsRad: 122 * DEG_TO_RAD,
    },
    polar: RACER_11M_POLAR,
    visualScale: 1.0,
  },
  "cruiser-13m": {
    id: "cruiser-13m",
    name: "13m Offshore Cruiser",
    dimensions: CRUISER_13M_DIMENSIONS,
    inertiaDiagonal: { x: 115_000, y: 128_000, z: 26_500 },
    mainSailAreaM2: 46,
    jibSailAreaM2: 38,
    sailCeHeightM: 6.1,
    mainCeZM: 1.45,
    jibCeZM: -1.95,
    noGoRad: 0.62,
    hullSpeedMps: 3.75,
    hullDragScale: 1.38,
    keelAuthorityScale: 1.45,
    rudderAuthorityScale: 1.45,
    angularDampingScale: 1.85,
    stability: {
      gmM: 1.55,
      maxGzM: 1.18,
      maxGzAngleRad: 62 * DEG_TO_RAD,
      avsRad: 130 * DEG_TO_RAD,
    },
    polar: CRUISER_13M_POLAR,
    visualScale: 13 / 11,
  },
};

export function getVesselProfile(id: VesselProfileId): VesselProfile {
  return VESSEL_PROFILES[id];
}

function findBracket(axis: readonly number[], value: number): [number, number, number] {
  const last = axis.length - 1;
  if (last <= 0 || value <= axis[0]!) return [0, 0, 0];
  if (value >= axis[last]!) return [last, last, 0];
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (axis[mid]! <= value) lo = mid;
    else hi = mid;
  }
  const span = axis[hi]! - axis[lo]!;
  return [lo, hi, span > 0 ? (value - axis[lo]!) / span : 0];
}

function isVesselProfile(value: VesselProfile | PolarTable): value is VesselProfile {
  return "polar" in value;
}

/**
 * Bilinear interpolation of target boat speed (m/s) on the vessel's polar table.
 * Clamps twsMps to [0, 25] and |twaRad| to [0, π]. Returns 0 below 0.5 m/s wind or inside no-go.
 */
export function samplePolarSpeedMps(
  vesselOrPolar: VesselProfile | PolarTable,
  twsMps: number,
  twaRad: number,
): number {
  if (!Number.isFinite(twsMps) || !Number.isFinite(twaRad) || twsMps < 0.5) return 0;
  const absTwa = Math.min(Math.PI, Math.abs(twaRad));
  const polar = isVesselProfile(vesselOrPolar) ? vesselOrPolar.polar : vesselOrPolar;
  if (isVesselProfile(vesselOrPolar) && absTwa < vesselOrPolar.noGoRad) return 0;

  const clampedTws = Math.min(25, Math.max(0, twsMps));
  const [w0, w1, wt] = findBracket(polar.twsMps, clampedTws);
  const [a0, a1, at] = findBracket(polar.twaRad, absTwa);

  const row0 = polar.speedsMps[w0]!;
  const row1 = polar.speedsMps[w1]!;
  const s00 = row0[a0]!;
  const s01 = row0[a1]!;
  const s10 = row1[a0]!;
  const s11 = row1[a1]!;

  const s0 = s00 + (s01 - s00) * at;
  const s1 = s10 + (s11 - s10) * at;
  return Math.max(0, s0 + (s1 - s0) * wt);
}

export interface OptimalVmgAngles {
  readonly upwindTwaRad: number;
  readonly upwindTargetSpeedMps: number;
  readonly upwindVmgMps: number;
  readonly downwindTwaRad: number;
  readonly downwindTargetSpeedMps: number;
  readonly downwindVmgMps: number;
}

const DEFAULT_UPWIND_TWA_RAD = 45 * DEG_TO_RAD;
const DEFAULT_DOWNWIND_TWA_RAD = 145 * DEG_TO_RAD;

/**
 * Computes optimal upwind and downwind true wind angles (rad) maximizing VMG
 * by scanning [noGoRad, π/2] and [π/2, π] at 1° resolution.
 */
export function computeOptimalVmgAngles(vessel: VesselProfile, twsMps: number): OptimalVmgAngles {
  if (!Number.isFinite(twsMps) || twsMps < 0.5) {
    return {
      upwindTwaRad: DEFAULT_UPWIND_TWA_RAD,
      upwindTargetSpeedMps: 0,
      upwindVmgMps: 0,
      downwindTwaRad: DEFAULT_DOWNWIND_TWA_RAD,
      downwindTargetSpeedMps: 0,
      downwindVmgMps: 0,
    };
  }

  let bestUpTwa = DEFAULT_UPWIND_TWA_RAD;
  let bestUpSpeed = 0;
  let bestUpVmg = -1;
  const startUpDeg = Math.ceil(vessel.noGoRad / DEG_TO_RAD);
  for (let deg = startUpDeg; deg <= 90; deg++) {
    const twa = deg * DEG_TO_RAD;
    const speed = samplePolarSpeedMps(vessel, twsMps, twa);
    const vmg = speed * Math.cos(twa);
    if (vmg > bestUpVmg) {
      bestUpVmg = vmg;
      bestUpTwa = twa;
      bestUpSpeed = speed;
    }
  }

  let bestDownTwa = DEFAULT_DOWNWIND_TWA_RAD;
  let bestDownSpeed = 0;
  let bestDownVmg = -1;
  for (let deg = 90; deg <= 180; deg++) {
    const twa = deg * DEG_TO_RAD;
    const speed = samplePolarSpeedMps(vessel, twsMps, twa);
    const vmg = speed * Math.abs(Math.cos(twa));
    if (vmg > bestDownVmg) {
      bestDownVmg = vmg;
      bestDownTwa = twa;
      bestDownSpeed = speed;
    }
  }

  return {
    upwindTwaRad: bestUpTwa,
    upwindTargetSpeedMps: bestUpSpeed,
    upwindVmgMps: Math.max(0, bestUpVmg),
    downwindTwaRad: bestDownTwa,
    downwindTargetSpeedMps: bestDownSpeed,
    downwindVmgMps: Math.max(0, bestDownVmg),
  };
}
