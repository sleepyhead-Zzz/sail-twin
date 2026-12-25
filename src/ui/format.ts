import { MPS_TO_KNOTS, RAD_TO_DEG, type SpeedUnit } from "@/contracts";

const MINUS = "\u2212";
const MPS_TO_KMH = 3.6;

export const SPEED_UNIT_LABELS: Readonly<Record<SpeedUnit, string>> = {
  knots: "kn",
  mps: "m/s",
  kmh: "km/h",
};

export function speedUnitLabel(unit: SpeedUnit): string {
  return SPEED_UNIT_LABELS[unit];
}

export function convertSpeedFromMps(mps: number, unit: SpeedUnit = "knots"): number {
  switch (unit) {
    case "mps":
      return mps;
    case "kmh":
      return mps * MPS_TO_KMH;
    default:
      return mps * MPS_TO_KNOTS;
  }
}

export function formatSpeed(mps: number, unit: SpeedUnit = "knots", fractionDigits = 1): string {
  return convertSpeedFromMps(mps, unit).toFixed(fractionDigits);
}

export function formatSpeedWithUnit(
  mps: number,
  unit: SpeedUnit = "knots",
  fractionDigits = 1,
): string {
  return `${formatSpeed(mps, unit, fractionDigits)} ${SPEED_UNIT_LABELS[unit]}`;
}

export function formatKnots(mps: number): string {
  return (mps * MPS_TO_KNOTS).toFixed(1);
}

/**
 * Compass bearing as 000–359; values that round up to 360 read as north.
 * When `magneticVariationDeg` is non-zero (+East / -West), converts True -> Magnetic (`M = T - var`).
 */
export function formatBearing(rad: number, magneticVariationDeg = 0): string {
  const deg = Math.round(rad * RAD_TO_DEG - magneticVariationDeg) % 360;
  return String(deg < 0 ? deg + 360 : deg).padStart(3, "0");
}

/** Formats bearing with `°` for true north (variation === 0) or `°M` when magnetic variation is set. */
export function formatBearingWithRef(rad: number, magneticVariationDeg = 0): string {
  const value = formatBearing(rad, magneticVariationDeg);
  return magneticVariationDeg === 0 ? `${value}°` : `${value}°M`;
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
