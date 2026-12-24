import type {
  EulerYXZ,
  GeoCoord,
  LocalTangentOrigin,
  SailboatPoseSnapshot,
  Vec3,
} from "@/contracts";

export interface GeoProjector {
  geoToLocal(geo: GeoCoord, origin: LocalTangentOrigin): Vec3;
  localToGeo(local: Vec3, origin: LocalTangentOrigin): GeoCoord;
}

export type Attitude = Pick<SailboatPoseSnapshot, "headingRad" | "pitchRad" | "rollRad">;

export interface AttitudeConverter {
  /** Signed components for Three.js Euler(x, y, z, order), ready to use directly. */
  toThreeEulerYXZ(attitude: Attitude): EulerYXZ;
  fromThreeEulerYXZ(euler: EulerYXZ): Attitude;
}
