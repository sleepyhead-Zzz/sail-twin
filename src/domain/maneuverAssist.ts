import { DEG_TO_RAD } from "@/contracts";
import { normalizeAngle2Pi, shortestAngleDelta } from "./coordinates";

export const MANEUVER_ASSIST_TOLERANCE_RAD = 4 * DEG_TO_RAD;
export const MANEUVER_ASSIST_MAX_YAW_RATE_RAD_S = 12 * DEG_TO_RAD;
export const MANEUVER_ASSIST_SETTLE_SEC = 1.2;
export const MANEUVER_ASSIST_TIMEOUT_SEC = 18;

const DEFAULT_UPWIND_TWA_RAD = 42 * DEG_TO_RAD;
const MIN_UPWIND_TWA_RAD = 25 * DEG_TO_RAD;
const MAX_UPWIND_TWA_RAD = 85 * DEG_TO_RAD;

const DEFAULT_DOWNWIND_TWA_RAD = 145 * DEG_TO_RAD;
const MIN_DOWNWIND_TWA_RAD = 95 * DEG_TO_RAD;
const MAX_DOWNWIND_TWA_RAD = 170 * DEG_TO_RAD;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sanitizeUpwindTwa(optimalUpwindTwaRad: number): number {
  if (!Number.isFinite(optimalUpwindTwaRad) || Math.abs(optimalUpwindTwaRad) < 1e-3) {
    return DEFAULT_UPWIND_TWA_RAD;
  }
  return clamp(Math.abs(optimalUpwindTwaRad), MIN_UPWIND_TWA_RAD, MAX_UPWIND_TWA_RAD);
}

function sanitizeDownwindTwa(optimalDownwindTwaRad: number): number {
  if (!Number.isFinite(optimalDownwindTwaRad) || Math.abs(optimalDownwindTwaRad) < 1e-3) {
    return DEFAULT_DOWNWIND_TWA_RAD;
  }
  return clamp(Math.abs(optimalDownwindTwaRad), MIN_DOWNWIND_TWA_RAD, MAX_DOWNWIND_TWA_RAD);
}

/**
 * Computes the opposite-tack upwind target heading in [0, 2π) for a one-click tack.
 *
 * Sign convention: `twa = shortestAngleDelta(headingRad, trueWindDirRad)`.
 * - Starboard tack (`twa >= 0`, wind from starboard) -> crosses bow through wind onto port tack (`twd + optTwa`).
 * - Port tack (`twa < 0`, wind from port) -> crosses bow through wind onto starboard tack (`twd - optTwa`).
 */
export function computeTackTargetHeading(
  headingRad: number,
  trueWindDirRad: number,
  optimalUpwindTwaRad: number,
): number {
  const optTwa = sanitizeUpwindTwa(optimalUpwindTwaRad);
  const twa = shortestAngleDelta(headingRad, trueWindDirRad);
  const target = twa >= 0 ? trueWindDirRad + optTwa : trueWindDirRad - optTwa;
  return normalizeAngle2Pi(target);
}

/**
 * Computes the opposite-tack downwind target heading in [0, 2π) for a one-click gybe.
 *
 * - Starboard tack (`twa >= 0`) -> crosses stern through downwind axis onto port tack (`twd + optDownwindTwa`).
 * - Port tack (`twa < 0`) -> crosses stern through downwind axis onto starboard tack (`twd - optDownwindTwa`).
 */
export function computeGybeTargetHeading(
  headingRad: number,
  trueWindDirRad: number,
  optimalDownwindTwaRad: number,
): number {
  const optTwa = sanitizeDownwindTwa(optimalDownwindTwaRad);
  const twa = shortestAngleDelta(headingRad, trueWindDirRad);
  const target = twa >= 0 ? trueWindDirRad + optTwa : trueWindDirRad - optTwa;
  return normalizeAngle2Pi(target);
}

/**
 * Returns true when heading error is within the ±4° completion band and yaw rate has settled.
 * Helpful for accumulating `settledSec` inside a 60fps helm controller.
 */
export function isWithinManeuverHeadingBand(
  headingRad: number,
  targetHeadingRad: number,
  yawRateRadPerSec: number,
): boolean {
  const headingErrRad = Math.abs(shortestAngleDelta(headingRad, targetHeadingRad));
  return (
    headingErrRad < MANEUVER_ASSIST_TOLERANCE_RAD &&
    Math.abs(yawRateRadPerSec) <= MANEUVER_ASSIST_MAX_YAW_RATE_RAD_S
  );
}

/**
 * Determines whether a one-click maneuver assist has converged or hit its safety timeout.
 * True when:
 * - `|err| < 4°`, `|yawRate| <= 12°/s`, and `settledSec >= 1.2s`; OR
 * - `elapsedSec >= 18s` (or `settledSec >= 18s` when called with 4 args as timeout check).
 */
export function isManeuverAssistComplete(
  headingRad: number,
  targetHeadingRad: number,
  yawRateRadPerSec: number,
  settledSec: number,
  elapsedSec = 0,
): boolean {
  if (elapsedSec >= MANEUVER_ASSIST_TIMEOUT_SEC || settledSec >= MANEUVER_ASSIST_TIMEOUT_SEC) {
    return true;
  }
  return (
    settledSec >= MANEUVER_ASSIST_SETTLE_SEC &&
    isWithinManeuverHeadingBand(headingRad, targetHeadingRad, yawRateRadPerSec)
  );
}
