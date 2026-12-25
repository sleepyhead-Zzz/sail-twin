import {
  METERS_PER_NM,
  MPS_TO_KMH,
  MPS_TO_KNOTS,
  RAD_TO_DEG,
  normalizeLocale,
  type AppLocale,
  type SpeedUnit,
} from "@/contracts";
import { getActiveLocale } from "./i18n";
import { SHARED_UNIT_LABELS } from "./i18n/sharedLabels";

const MINUS = "\u2212";

export const SPEED_UNIT_LABELS: Readonly<Record<SpeedUnit, string>> = SHARED_UNIT_LABELS.en.speed;

function resolveLocale(locale?: string): AppLocale {
  return locale === undefined ? getActiveLocale() : normalizeLocale(locale);
}

export function speedUnitLabel(unit: SpeedUnit, locale?: string): string {
  return SHARED_UNIT_LABELS[resolveLocale(locale)].speed[unit];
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
  locale?: string,
): string {
  return `${formatSpeed(mps, unit, fractionDigits)} ${speedUnitLabel(unit, locale)}`;
}

export function formatKnots(mps: number): string {
  return (mps * MPS_TO_KNOTS).toFixed(1);
}

/**
 * Compass bearing as 000–359; values that round up to 360 read as north.
 * When `magneticVariationRad` is non-zero (+East / -West), converts True -> Magnetic (`M = T - var`).
 */
export function formatBearing(rad: number, magneticVariationRad = 0): string {
  const deg = Math.round((rad - magneticVariationRad) * RAD_TO_DEG) % 360;
  return String(deg < 0 ? deg + 360 : deg).padStart(3, "0");
}

/** Formats bearing with `°` for true north (variation === 0) or localized magnetic suffix (`°M` / `°磁`). */
export function formatBearingWithRef(
  rad: number,
  magneticVariationRad = 0,
  locale?: string,
): string {
  const value = formatBearing(rad, magneticVariationRad);
  if (magneticVariationRad === 0) return `${value}°`;
  return `${value}${SHARED_UNIT_LABELS[resolveLocale(locale)].magSuffix}`;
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

export function formatDuration(durationSec: number, locale?: string): string {
  const loc = resolveLocale(locale);
  const value = durationSec.toFixed(1);
  return loc === "zh-CN"
    ? `${value} ${SHARED_UNIT_LABELS[loc].seconds}`
    : `${value}${SHARED_UNIT_LABELS[loc].seconds}`;
}

export function formatMeters(meters: number, locale?: string, fractionDigits = 0): string {
  const loc = resolveLocale(locale);
  return `${meters.toFixed(fractionDigits)} ${SHARED_UNIT_LABELS[loc].distanceM}`;
}

export function formatDistance(meters: number, locale?: string): string {
  const loc = resolveLocale(locale);
  if (meters >= METERS_PER_NM) {
    return `${(meters / METERS_PER_NM).toFixed(2)} ${SHARED_UNIT_LABELS[loc].distanceNm}`;
  }
  return formatMeters(meters, loc, 0);
}

export interface CompassCardinal {
  readonly label: string;
  readonly deg: number;
}

const COMPASS_CARDINALS: Readonly<Record<AppLocale, readonly CompassCardinal[]>> = {
  en: [
    { label: SHARED_UNIT_LABELS.en.cardinals.N, deg: 0 },
    { label: SHARED_UNIT_LABELS.en.cardinals.E, deg: 90 },
    { label: SHARED_UNIT_LABELS.en.cardinals.S, deg: 180 },
    { label: SHARED_UNIT_LABELS.en.cardinals.W, deg: 270 },
  ],
  "zh-CN": [
    { label: SHARED_UNIT_LABELS["zh-CN"].cardinals.N, deg: 0 },
    { label: SHARED_UNIT_LABELS["zh-CN"].cardinals.E, deg: 90 },
    { label: SHARED_UNIT_LABELS["zh-CN"].cardinals.S, deg: 180 },
    { label: SHARED_UNIT_LABELS["zh-CN"].cardinals.W, deg: 270 },
  ],
};

export function getCompassCardinals(locale?: string): readonly CompassCardinal[] {
  return COMPASS_CARDINALS[resolveLocale(locale)];
}
