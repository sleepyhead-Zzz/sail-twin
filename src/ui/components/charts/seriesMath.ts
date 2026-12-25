import { RAD_TO_DEG, type AppLocale, type SpeedUnit } from "@/contracts";
import type { VoyageAnalyticsPoint } from "@/domain";
import { convertSpeedFromMps, speedUnitLabel } from "../../format";
import { ANALYTICS_CHANNEL_COLORS } from "../../palette";

export type AnalyticsChannelId = "sog" | "polar" | "vmg" | "heel" | "tws" | "rudder";

interface BaseChannelDef {
  readonly id: AnalyticsChannelId;
  readonly color: string;
  readonly extract: (pt: VoyageAnalyticsPoint, speedUnit: SpeedUnit) => number | null;
  readonly format: (value: number, speedUnit: SpeedUnit, locale: AppLocale) => string;
  readonly formatTick: (value: number) => string;
  readonly zeroLine?: boolean;
}

export type ChannelDef =
  | (BaseChannelDef & {
      readonly usesSpeedUnit: true;
      readonly labelKey: "analytics.chSog" | "analytics.chVmg" | "analytics.chTws";
    })
  | (BaseChannelDef & {
      readonly usesSpeedUnit?: false;
      readonly labelKey: "analytics.chPolar" | "analytics.chHeel" | "analytics.chRudder";
    });

export const ANALYTICS_CHANNELS: readonly ChannelDef[] = [
  {
    id: "sog",
    labelKey: "analytics.chSog",
    color: ANALYTICS_CHANNEL_COLORS.sog,
    extract: (p, u) => convertSpeedFromMps(p.sogMps, u),
    format: (v, u, locale) => `${v.toFixed(1)} ${speedUnitLabel(u, locale)}`,
    formatTick: (v) => v.toFixed(1),
    usesSpeedUnit: true,
  },
  {
    id: "polar",
    labelKey: "analytics.chPolar",
    color: ANALYTICS_CHANNEL_COLORS.polar,
    extract: (p) => p.polarEfficiencyPct,
    format: (v) => `${v.toFixed(1)}%`,
    formatTick: (v) => `${Math.round(v)}%`,
  },
  {
    id: "vmg",
    labelKey: "analytics.chVmg",
    color: ANALYTICS_CHANNEL_COLORS.vmg,
    extract: (p, u) => convertSpeedFromMps(p.vmgMps, u),
    format: (v, u, locale) => `${v >= 0 ? "+" : ""}${v.toFixed(1)} ${speedUnitLabel(u, locale)}`,
    formatTick: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`,
    usesSpeedUnit: true,
    zeroLine: true,
  },
  {
    id: "heel",
    labelKey: "analytics.chHeel",
    color: ANALYTICS_CHANNEL_COLORS.heel,
    extract: (p) => p.rollRad * RAD_TO_DEG,
    format: (v) => `${v.toFixed(1)}°`,
    formatTick: (v) => `${Math.round(v)}°`,
    zeroLine: true,
  },
  {
    id: "tws",
    labelKey: "analytics.chTws",
    color: ANALYTICS_CHANNEL_COLORS.tws,
    extract: (p, u) => convertSpeedFromMps(p.twsMps, u),
    format: (v, u, locale) => `${v.toFixed(1)} ${speedUnitLabel(u, locale)}`,
    formatTick: (v) => v.toFixed(1),
    usesSpeedUnit: true,
  },
  {
    id: "rudder",
    labelKey: "analytics.chRudder",
    color: ANALYTICS_CHANNEL_COLORS.rudder,
    extract: (p) => p.rudderAngleRad * RAD_TO_DEG,
    format: (v) => `${v.toFixed(1)}°`,
    formatTick: (v) => `${Math.round(v)}°`,
    zeroLine: true,
  },
];

export const CHART_W = 540;
export const CHART_H = 42;
export const PAD_X = 6;
export const PAD_Y = 5;
const MAX_POLY_POINTS = 180;

export interface SeriesBounds {
  readonly minVal: number;
  readonly maxVal: number;
  readonly hasValues: boolean;
}

export interface SeriesPathResult {
  readonly pathD: string;
  readonly areaD: string;
  readonly minVal: number;
  readonly maxVal: number;
}

/** Computes a shared [minVal, maxVal] across one or more analytics series in [startSec, endSec]. */
export function computeSeriesBounds(
  seriesList: readonly (readonly VoyageAnalyticsPoint[])[],
  extract: (pt: VoyageAnalyticsPoint) => number | null,
  startSec: number,
  endSec: number,
): SeriesBounds {
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const points of seriesList) {
    for (let i = 0; i < points.length; i++) {
      const pt = points[i]!;
      if (pt.timestampSec < startSec || pt.timestampSec > endSec) continue;
      const v = extract(pt);
      if (v !== null && Number.isFinite(v)) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
  }
  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    return { minVal: 0, maxVal: 1, hasValues: false };
  }
  if (Math.abs(maxVal - minVal) < 0.5) {
    minVal -= 0.5;
    maxVal += 0.5;
  }
  return { minVal, maxVal, hasValues: true };
}

/** Computes polyline SVG stroke & gradient area paths (splitting cleanly on null values). */
export function buildSeriesPaths(
  points: readonly VoyageAnalyticsPoint[],
  extract: (pt: VoyageAnalyticsPoint) => number | null,
  startSec: number,
  endSec: number,
  boundsOverride?: SeriesBounds,
): SeriesPathResult {
  const spanSec = Math.max(1e-3, endSec - startSec);
  const inWindow: { t: number; v: number | null }[] = [];
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i]!;
    if (pt.timestampSec < startSec || pt.timestampSec > endSec) continue;
    const v = extract(pt);
    inWindow.push({ t: pt.timestampSec, v });
    if (v !== null && Number.isFinite(v)) {
      if (v < minVal) minVal = v;
      if (v > maxVal) maxVal = v;
    }
  }

  if (boundsOverride?.hasValues) {
    minVal = boundsOverride.minVal;
    maxVal = boundsOverride.maxVal;
  } else {
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
      return { pathD: "", areaD: "", minVal: 0, maxVal: 1 };
    }
    if (Math.abs(maxVal - minVal) < 0.5) {
      minVal -= 0.5;
      maxVal += 0.5;
    }
  }

  const stride = Math.max(1, Math.ceil(inWindow.length / MAX_POLY_POINTS));
  const commands: string[] = [];
  const areaSegments: string[] = [];
  let penDown = false;
  let segStartX = 0;
  let lastX = 0;
  let segCmds: string[] = [];
  const baseY = (CHART_H - PAD_Y).toFixed(1);

  const flushSegment = () => {
    if (segCmds.length > 1) {
      areaSegments.push(
        `${segCmds.join(" ")} L${lastX.toFixed(1)} ${baseY} L${segStartX.toFixed(1)} ${baseY} Z`,
      );
    }
    segCmds = [];
  };

  for (let i = 0; i < inWindow.length; i += stride) {
    const sample = inWindow[i]!;
    if (sample.v === null || !Number.isFinite(sample.v)) {
      if (penDown) flushSegment();
      penDown = false;
      continue;
    }
    const x = PAD_X + ((sample.t - startSec) / spanSec) * (CHART_W - 2 * PAD_X);
    const y = CHART_H - PAD_Y - ((sample.v - minVal) / (maxVal - minVal)) * (CHART_H - 2 * PAD_Y);
    const cmd = `${penDown ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
    commands.push(cmd);
    if (!penDown) {
      segStartX = x;
      segCmds = [`M${x.toFixed(1)} ${y.toFixed(1)}`];
    } else {
      segCmds.push(`L${x.toFixed(1)} ${y.toFixed(1)}`);
    }
    lastX = x;
    penDown = true;
  }
  if (penDown) flushSegment();

  return { pathD: commands.join(" "), areaD: areaSegments.join(" "), minVal, maxVal };
}

export function findPointAtTime(
  points: readonly VoyageAnalyticsPoint[],
  timeSec: number,
): VoyageAnalyticsPoint | null {
  if (points.length === 0) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.timestampSec <= timeSec) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!;
  const b = points[hi]!;
  return Math.abs(a.timestampSec - timeSec) <= Math.abs(b.timestampSec - timeSec) ? a : b;
}

export interface ComputedChannelSeries {
  readonly channel: ChannelDef;
  readonly primary: SeriesPathResult;
  readonly comparisonPathD: string;
}

export function buildChannelSeriesList(
  visibleChannels: readonly ChannelDef[],
  points: readonly VoyageAnalyticsPoint[],
  comparisonPoints: readonly VoyageAnalyticsPoint[] | null,
  speedUnit: SpeedUnit,
  startSec: number,
  endSec: number,
): readonly ComputedChannelSeries[] {
  return visibleChannels.map((ch) => {
    const extract = (pt: VoyageAnalyticsPoint) => ch.extract(pt, speedUnit);
    const sharedSogBounds =
      ch.id === "sog" && comparisonPoints
        ? computeSeriesBounds([points, comparisonPoints], extract, startSec, endSec)
        : undefined;
    const primary = buildSeriesPaths(points, extract, startSec, endSec, sharedSogBounds);
    const comparisonPathD =
      ch.id === "sog" && comparisonPoints
        ? buildSeriesPaths(comparisonPoints, extract, startSec, endSec, sharedSogBounds).pathD
        : "";
    return { channel: ch, primary, comparisonPathD };
  });
}
