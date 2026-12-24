import type { ControlInputs, Vec3, WindParams } from "@/contracts";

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
