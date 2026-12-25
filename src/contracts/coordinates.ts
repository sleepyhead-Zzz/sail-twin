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
export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;
export const KNOTS_TO_MPS = 0.5144444444444445;
export const MPS_TO_KNOTS = 1 / KNOTS_TO_MPS;
export const MAX_RUDDER_RAD = 35 * (Math.PI / 180);
