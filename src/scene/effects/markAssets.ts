import type { CourseMarkRole, CourseMarkSpec } from "@/contracts";
import { MODEL_ASSETS } from "../assets";

export const MARK_MODEL_URLS = {
  buoy: MODEL_ASSETS.buoyGlb,
  raceMark: MODEL_ASSETS.raceMarkGlb,
  committeeBoat: MODEL_ASSETS.committeeBoatGlb,
} as const;

export type MarkModelUrl = (typeof MARK_MODEL_URLS)[keyof typeof MARK_MODEL_URLS];

/** Small ballasted buoys lean briskly with wave slope; moored committee boats stay steadier. */
export const BUOY_WAVE_TILT_FOLLOW = 0.8;
export const COMMITTEE_BOAT_WAVE_TILT_FOLLOW = 0.35;

/**
 * Single source of truth routing each `CourseMarkRole` to its `.glb` asset:
 * - `start-committee` -> moored 9m race committee motorboat
 * - `windward` / `wing` / `leeward` -> tall inflatable orange racing mark
 * - `channel` / `start-pin` / `custom` -> steel harbor/channel buoy
 */
export function resolveMarkModelUrl(role: CourseMarkRole): MarkModelUrl {
  if (role === "start-committee") return MARK_MODEL_URLS.committeeBoat;
  if (role === "windward" || role === "wing" || role === "leeward") {
    return MARK_MODEL_URLS.raceMark;
  }
  return MARK_MODEL_URLS.buoy;
}

/** Returns wave-slope tilt damping factor (`0.35` for committee boats, `0.8` for circular marks). */
export function resolveMarkWaveTiltFollow(role: CourseMarkRole): number {
  return role === "start-committee" ? COMMITTEE_BOAT_WAVE_TILT_FOLLOW : BUOY_WAVE_TILT_FOLLOW;
}

/**
 * Returns the moored compass heading in radians clockwise from north (`-Z`).
 * Defaults to `0` (bow facing north / head-to-wind on standard start lines).
 */
export function resolveMarkHeadingRad(mark: Pick<CourseMarkSpec, "role" | "headingRad">): number {
  return mark.headingRad ?? 0;
}

/** Converts compass heading (`headingRad`) into Three.js Y-axis yaw (`-headingRad`). */
export function resolveMarkThreeYawRad(mark: Pick<CourseMarkSpec, "role" | "headingRad">): number {
  return -resolveMarkHeadingRad(mark);
}

/** Leans an upright object's +Y towards the water surface normal scaled by `tiltFollow`. */
export function applyMarkWaveTilt(
  rotation: { x: number; z: number },
  slope: { readonly slopeX: number; readonly slopeZ: number },
  tiltFollow: number,
): void {
  rotation.x = -Math.atan(slope.slopeZ) * tiltFollow;
  rotation.z = Math.atan(slope.slopeX) * tiltFollow;
}
