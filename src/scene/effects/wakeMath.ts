import { normalizeAnglePi } from "@/domain";
import type { CanonicalTelemetryFrame, Vec3 } from "@/contracts";

const SPRAY_MIN_SOG_MPS = 0.1;
export const MAX_SPRAY_RATE_HZ = 180;

/** Droplets per second thrown off the bow. Speed drives it; seas and a plunging bow add to it. */
export function computeSprayEmissionRate(
  sogMps: number,
  waveHeightM: number,
  pitchRad: number,
): number {
  if (sogMps <= SPRAY_MIN_SOG_MPS) return 0;
  const drive = 1 - Math.exp(-(((sogMps - SPRAY_MIN_SOG_MPS) / 3) ** 2));
  const sea = 1 - Math.exp(-Math.abs(waveHeightM) / 0.4);
  const plunge = 1 - Math.exp(-Math.max(0, -pitchRad) / 0.06);
  return MAX_SPRAY_RATE_HZ * drive * (0.4 + 0.3 * sea + 0.3 * plunge);
}

export interface WindArrowTransforms {
  /** Rotation about +Y for an arrow modelled pointing along -Z, like the boat. */
  trueYawRad: number;
  trueLengthM: number;
  apparentYawRad: number;
  apparentLengthM: number;
}

function arrowLengthM(speedMps: number): number {
  return 6.5 * (1 - Math.exp(-speedMps / 16));
}

/** Telemetry says where the wind comes FROM, so each arrow flies the opposite way, downwind. */
export function computeWindArrowTransforms(
  frame: CanonicalTelemetryFrame,
  out: WindArrowTransforms = {
    trueYawRad: 0,
    trueLengthM: 0,
    apparentYawRad: 0,
    apparentLengthM: 0,
  },
): WindArrowTransforms {
  const apparentFromRad = frame.headingRad + frame.apparentWindAngleRad;
  out.trueYawRad = normalizeAnglePi(-(frame.trueWindDirRad + Math.PI));
  out.trueLengthM = arrowLengthM(frame.trueWindSpeedMps);
  out.apparentYawRad = normalizeAnglePi(-(apparentFromRad + Math.PI));
  out.apparentLengthM = arrowLengthM(frame.apparentWindSpeedMps);
  return out;
}

/** World XZ inside the built-in track's two turns: the upwind tack and the mark rounding. */
export const COURSE_MARK_POSITIONS: readonly Pick<Vec3, "x" | "z">[] = [
  { x: -9.5, z: -23.5 },
  { x: 91, z: -37.5 },
];

/** A ballasted mark leans with the slope without lying flat on it. */
const TILT_FOLLOW = 0.8;

/** Leans an upright object's +Y towards the water's surface normal, (-slopeX, 1, -slopeZ). */
export function leanOnWater(
  rotation: { x: number; z: number },
  { slopeX, slopeZ }: { readonly slopeX: number; readonly slopeZ: number },
): void {
  rotation.x = -Math.atan(slopeZ) * TILT_FOLLOW;
  rotation.z = Math.atan(slopeX) * TILT_FOLLOW;
}
