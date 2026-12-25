import type { CanonicalTelemetryFrame, ControlInputs, Vec3, WindParams } from "@/contracts";

export interface ApparentWindResult {
  readonly apparentWindSpeedMps: number;
  /** Coming from starboard is positive. */
  readonly apparentWindAngleRad: number;
}

export interface MutableApparentWindResult {
  apparentWindSpeedMps: number;
  apparentWindAngleRad: number;
}

export interface MutableSailTrimResult {
  mainSailAngleRad: number;
  jibSailAngleRad: number;
}

export interface WindModel {
  computeApparentWind(
    wind: WindParams,
    velocityMps: Vec3,
    headingRad: number,
    out?: MutableApparentWindResult,
  ): ApparentWindResult;
  computeAutoSailTrim(
    apparentWindAngleRad: number,
    out?: MutableSailTrimResult,
  ): Pick<ControlInputs, "mainSailAngleRad" | "jibSailAngleRad">;
}

/**
 * Velocity made good along the true wind axis (m/s).
 * Positive = upwind progress toward the incoming wind bearing; negative = downwind.
 */
export function computeVmgMps(
  frame: Pick<CanonicalTelemetryFrame, "vx" | "vz" | "trueWindDirRad">,
): number {
  return frame.vx * Math.sin(frame.trueWindDirRad) - frame.vz * Math.cos(frame.trueWindDirRad);
}

export function createWindModel(): WindModel {
  return {
    computeApparentWind(
      { trueWindSpeedMps, trueWindDirRad },
      velocityMps,
      headingRad,
      out: MutableApparentWindResult = { apparentWindSpeedMps: 0, apparentWindAngleRad: 0 },
    ) {
      // Negate the relative air velocity to obtain the incoming direction.
      const x = trueWindSpeedMps * Math.sin(trueWindDirRad) + velocityMps.x;
      const z = -trueWindSpeedMps * Math.cos(trueWindDirRad) + velocityMps.z;
      const sinH = Math.sin(headingRad);
      const cosH = Math.cos(headingRad);
      const apparentWindSpeedMps = Math.hypot(x, z);
      const along = x * sinH - z * cosH;
      const across = x * cosH + z * sinH;
      out.apparentWindSpeedMps = apparentWindSpeedMps;
      out.apparentWindAngleRad = apparentWindSpeedMps === 0 ? 0 : Math.atan2(across, along);
      return out;
    },
    computeAutoSailTrim(
      apparentWindAngleRad,
      out: MutableSailTrimResult = { mainSailAngleRad: 0, jibSailAngleRad: 0 },
    ) {
      if (apparentWindAngleRad === 0) {
        out.mainSailAngleRad = 0;
        out.jibSailAngleRad = 0;
        return out;
      }
      // Smoothstep from head to wind to dead downwind, keeping the jib slightly tighter.
      const t = Math.abs(apparentWindAngleRad) / Math.PI;
      const mainSailAngleRad = -0.5 * apparentWindAngleRad * t * (3 - 2 * t);
      out.mainSailAngleRad = mainSailAngleRad;
      out.jibSailAngleRad = mainSailAngleRad * 0.88;
      return out;
    },
  };
}
