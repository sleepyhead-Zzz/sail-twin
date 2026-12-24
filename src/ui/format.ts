import { MPS_TO_KNOTS, RAD_TO_DEG } from "@/contracts";

const MINUS = "\u2212";

export function formatKnots(mps: number): string {
  return (mps * MPS_TO_KNOTS).toFixed(1);
}

/** Compass bearing as 000–359; values that round up to 360 read as north. */
export function formatBearing(rad: number): string {
  const deg = Math.round(rad * RAD_TO_DEG) % 360;
  return String(deg < 0 ? deg + 360 : deg).padStart(3, "0");
}

export function formatSignedDeg(rad: number): string {
  const magnitude = Math.abs(rad * RAD_TO_DEG).toFixed(1);
  if (Number(magnitude) === 0) return magnitude;
  return `${rad < 0 ? MINUS : "+"}${magnitude}`;
}

export type BoatSide = "port" | "starboard" | "center";

/** Splits a boat-frame angle (starboard positive) into magnitude and side. */
export function formatSidedDeg(
  rad: number,
  fractionDigits = 1,
): { magnitude: string; side: BoatSide } {
  const magnitude = Math.abs(rad * RAD_TO_DEG).toFixed(fractionDigits);
  if (Number(magnitude) === 0) return { magnitude, side: "center" };
  return { magnitude, side: rad < 0 ? "port" : "starboard" };
}

/** mm:ss.t, truncated so the clock never shows a tenth that has not elapsed. */
export function formatClock(timeSec: number): string {
  // The epsilon keeps sampled values such as 0.3 (0.29999…) on their own tenth.
  const tenths = Math.floor(timeSec * 10 + 1e-6);
  const minutes = String(Math.floor(tenths / 600)).padStart(2, "0");
  const seconds = String(Math.floor((tenths % 600) / 10)).padStart(2, "0");
  return `${minutes}:${seconds}.${tenths % 10}`;
}

export function formatDuration(durationSec: number): string {
  return `${durationSec.toFixed(1)}s`;
}
