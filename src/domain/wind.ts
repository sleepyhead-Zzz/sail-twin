import type { CanonicalTelemetryFrame, ControlInputs, Vec3, WindParams } from "@/contracts";
import { headingToForwardXZ, headingToStarboardXZ } from "./coordinates";

export interface ApparentWindResult {
  readonly apparentWindSpeedMps: number;
  /** Coming from starboard is positive. */
  readonly apparentWindAngleRad: number;
}

export interface WindModel {
  computeApparentWind(wind: WindParams, velocityMps: Vec3, headingRad: number): ApparentWindResult;
  computeAutoSailTrim(
    apparentWindAngleRad: number,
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
    computeApparentWind({ trueWindSpeedMps, trueWindDirRad }, velocityMps, headingRad) {
      // Negate the relative air velocity to obtain the incoming direction.
      const x = trueWindSpeedMps * Math.sin(trueWindDirRad) + velocityMps.x;
      const z = -trueWindSpeedMps * Math.cos(trueWindDirRad) + velocityMps.z;
      const forward = headingToForwardXZ(headingRad);
      const starboard = headingToStarboardXZ(headingRad);
      const apparentWindSpeedMps = Math.hypot(x, z);
      const along = x * forward.x + z * forward.z;
      const across = x * starboard.x + z * starboard.z;
      return {
        apparentWindSpeedMps,
        apparentWindAngleRad: apparentWindSpeedMps === 0 ? 0 : Math.atan2(across, along),
      };
    },
    computeAutoSailTrim(apparentWindAngleRad) {
      if (apparentWindAngleRad === 0) return { mainSailAngleRad: 0, jibSailAngleRad: 0 };
      // Smoothstep from head to wind to dead downwind, keeping the jib slightly tighter.
      const t = Math.abs(apparentWindAngleRad) / Math.PI;
      const mainSailAngleRad = -0.5 * apparentWindAngleRad * t * (3 - 2 * t);
      return { mainSailAngleRad, jibSailAngleRad: mainSailAngleRad * 0.88 };
    },
  };
}
