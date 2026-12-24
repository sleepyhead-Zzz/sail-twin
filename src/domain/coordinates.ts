import {
  DEG_TO_RAD,
  EARTH_RADIUS_M,
  type EulerYXZ,
  type GeoCoord,
  type LocalTangentOrigin,
  type SailboatPoseSnapshot,
  type Vec3,
} from "@/contracts";

export interface GeoProjector {
  geoToLocal(geo: GeoCoord, origin: LocalTangentOrigin): Vec3;
  localToGeo(local: Vec3, origin: LocalTangentOrigin): GeoCoord;
}

export type Attitude = Pick<SailboatPoseSnapshot, "headingRad" | "pitchRad" | "rollRad">;

export type MutableEulerYXZ = { -readonly [Key in keyof EulerYXZ]: EulerYXZ[Key] };

export interface AttitudeConverter {
  /** Signed components for Three.js Euler(x, y, z, order), ready to use directly. */
  toThreeEulerYXZ(attitude: Attitude): EulerYXZ;
  fromThreeEulerYXZ(euler: EulerYXZ): Attitude;
  /** Pass a target to reuse it, as per-frame callers must. */
  toEulerYXZ(attitude: Attitude, out?: MutableEulerYXZ): EulerYXZ;
  fromEulerYXZ(euler: EulerYXZ): Attitude;
}

const TAU = 2 * Math.PI;

export function normalizeAngle2Pi(rad: number): number {
  const remainder = rad % TAU;
  const angle = remainder < 0 ? remainder + TAU : remainder;
  // Adding a sub-ulp negative remainder can round all the way up to 2π.
  return angle === TAU || angle === 0 ? 0 : angle;
}

export function normalizeAnglePi(rad: number): number {
  const angle = rad % TAU;
  if (angle > Math.PI) return angle - TAU;
  if (angle < -Math.PI) return angle + TAU;
  return angle === 0 ? 0 : angle;
}

export function shortestAngleDelta(fromRad: number, toRad: number): number {
  return normalizeAnglePi(toRad - fromRad);
}

export function headingToForwardXZ(headingRad: number): Pick<Vec3, "x" | "z"> {
  return { x: Math.sin(headingRad), z: -Math.cos(headingRad) };
}

export function headingToStarboardXZ(headingRad: number): Pick<Vec3, "x" | "z"> {
  return { x: Math.cos(headingRad), z: Math.sin(headingRad) };
}

export function createAttitudeConverter(): AttitudeConverter {
  function toEulerYXZ(
    { headingRad, pitchRad, rollRad }: Attitude,
    out: MutableEulerYXZ = { x: 0, y: 0, z: 0, order: "YXZ" },
  ): EulerYXZ {
    out.x = pitchRad;
    out.y = -headingRad;
    out.z = -rollRad;
    return out;
  }
  function fromEulerYXZ({ x, y, z }: EulerYXZ): Attitude {
    return { headingRad: -y, pitchRad: x, rollRad: -z };
  }
  return {
    toEulerYXZ,
    fromEulerYXZ,
    toThreeEulerYXZ: (attitude) => toEulerYXZ(attitude),
    fromThreeEulerYXZ: fromEulerYXZ,
  };
}

export function createGeoProjector(): GeoProjector {
  const metresPerDegree = EARTH_RADIUS_M * DEG_TO_RAD;
  return {
    geoToLocal(geo, { originGeo, cosLat0 }) {
      return {
        x: (geo.lonDeg - originGeo.lonDeg) * metresPerDegree * cosLat0,
        y: 0,
        z: (originGeo.latDeg - geo.latDeg) * metresPerDegree,
      };
    },
    localToGeo({ x, z }, { originGeo, cosLat0 }) {
      return {
        latDeg: originGeo.latDeg - z / metresPerDegree,
        lonDeg: originGeo.lonDeg + x / (metresPerDegree * cosLat0),
      };
    },
  };
}
