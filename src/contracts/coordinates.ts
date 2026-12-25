/** Right-handed horizontal plane coordinates: east (X), south (Z) in metres. */
export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

/** Right-handed world coordinates: east, up, south. */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Mutable world-space vector for zero-allocation hot-path force and wave buffers. */
export interface MutableVec3 {
  x: number;
  y: number;
  z: number;
}

export interface GeoCoord {
  readonly latDeg: number;
  readonly lonDeg: number;
}

export interface LocalTangentOrigin {
  readonly originGeo: GeoCoord;
  readonly cosLat0: number;
}

/** Three.js Euler components in radians, applied in intrinsic YXZ order. */
export interface EulerYXZ {
  /** +pitchRad */
  readonly x: number;
  /** -headingRad */
  readonly y: number;
  /** -rollRad */
  readonly z: number;
  readonly order: "YXZ";
}

export const EARTH_RADIUS_M = 6_371_008.8;
export const METERS_PER_NM = 1852;
export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;
export const KNOTS_TO_MPS = 0.5144444444444445;
export const MPS_TO_KNOTS = 1 / KNOTS_TO_MPS;
export const MPS_TO_KMH = 3.6;
export const MAX_RUDDER_RAD = 35 * (Math.PI / 180);

const TAU = 2 * Math.PI;

/** Wraps an angle in radians into [0, 2π), collapsing -0 and 2π rounding edges to 0. */
export function normalizeAngle2Pi(rad: number): number {
  const remainder = rad % TAU;
  const angle = remainder < 0 ? remainder + TAU : remainder;
  // Adding a sub-ulp negative remainder can round all the way up to 2π.
  return angle === TAU || angle === 0 ? 0 : angle;
}

/** Wraps an angle in radians into [-π, π], collapsing -0 to 0. */
export function normalizeAnglePi(rad: number): number {
  const angle = rad % TAU;
  if (angle > Math.PI) return angle - TAU;
  if (angle < -Math.PI) return angle + TAU;
  return angle === 0 ? 0 : angle;
}

/** Signed shortest angular difference (`toRad - fromRad`) in [-π, π]. */
export function shortestAngleDelta(fromRad: number, toRad: number): number {
  return normalizeAnglePi(toRad - fromRad);
}
