import {
  DEG_TO_RAD,
  MPS_TO_KNOTS,
  type AppLocale,
  type ComparisonTrackConfig,
  type TelemetryDataset,
  type VesselProfile,
} from "@/contracts";
import {
  computeOptimalVmgAngles,
  samplePolarSpeedMps,
  type OptimalVmgAngles,
  type VoyageAnalyticsPoint,
} from "@/domain";
import { resolveDatasetDisplayName } from "../../i18n/sharedLabels";
import { POLAR_PALETTE } from "../../palette";

export const SVG_RADIUS = 84;
export const REFERENCE_TWS_KNOTS = [6, 10, 15, 20] as const;
export const ANGLE_SPOKES_DEG = [0, 30, 60, 90, 120, 150, 180] as const;
export const MAX_SCATTER_POINTS = 220;

export interface PolarSvgPoint {
  readonly x: number;
  readonly y: number;
}

export interface ActiveWindPolarGeometry {
  readonly optimal: OptimalVmgAngles;
  readonly activeStbdCurve: string;
  readonly activePortCurve: string;
  readonly upStbd: PolarSvgPoint;
  readonly upPort: PolarSvgPoint;
  readonly downStbd: PolarSvgPoint;
  readonly downPort: PolarSvgPoint;
}

/**
 * Maps a signed true wind angle (`twaRad` in [-π, π], 0° at top/upwind, +starboard right)
 * and boat speed (`speedMps`) into SVG coordinates centered at (0, 0).
 */
export function polarPointToSvg(
  twaRad: number,
  speedMps: number,
  maxSpeedMps: number,
  radius = SVG_RADIUS,
): PolarSvgPoint {
  const safeMax = Math.max(1, maxSpeedMps);
  const r = (Math.max(0, Math.min(safeMax, speedMps)) / safeMax) * radius;
  return {
    x: r * Math.sin(twaRad),
    y: -r * Math.cos(twaRad),
  };
}

export function buildPolarCurvePath(
  vessel: VesselProfile,
  twsMps: number,
  maxSpeedMps: number,
  side: 1 | -1,
): string {
  const commands: string[] = [];
  for (let deg = 0; deg <= 180; deg += 4) {
    const twa = side * deg * DEG_TO_RAD;
    const speed = samplePolarSpeedMps(vessel, twsMps, twa);
    const pt = polarPointToSvg(twa, speed, maxSpeedMps);
    commands.push(`${deg === 0 ? "M" : "L"}${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`);
  }
  return commands.join(" ");
}

/** Builds a closed crimson wedge path covering ±noGoRad from upwind (0° at top). */
export function buildNoGoSectorPath(noGoRad: number, radius = SVG_RADIUS): string {
  const clamped = Math.max(0.05, Math.min(Math.PI * 0.48, noGoRad));
  const leftX = -Math.sin(clamped) * radius;
  const leftY = -Math.cos(clamped) * radius;
  const rightX = Math.sin(clamped) * radius;
  const rightY = -Math.cos(clamped) * radius;
  return `M0 0 L${leftX.toFixed(1)} ${leftY.toFixed(1)} A${radius} ${radius} 0 0 1 ${rightX.toFixed(1)} ${rightY.toFixed(1)} Z`;
}

export function maxVesselSpeedKnots(vessel: VesselProfile): number {
  let maxMps = 0;
  for (const row of vessel.polar.speedsMps) {
    for (const s of row) {
      if (s > maxMps) maxMps = s;
    }
  }
  const maxKn = Math.ceil((maxMps * MPS_TO_KNOTS) / 2) * 2;
  return Math.max(8, maxKn);
}

export function scatterColor(polarEfficiencyPct: number | null): string {
  if (polarEfficiencyPct === null) return POLAR_PALETTE.scatterNull;
  if (polarEfficiencyPct >= 95) return POLAR_PALETTE.scatterPeak;
  if (polarEfficiencyPct >= 75) return POLAR_PALETTE.scatterGood;
  return POLAR_PALETTE.scatterLow;
}

export function buildActiveWindGeometry(
  vessel: VesselProfile,
  quantizedTwsMps: number,
  maxSpeedMps: number,
): ActiveWindPolarGeometry {
  const optimal = computeOptimalVmgAngles(vessel, quantizedTwsMps);
  const activeStbdCurve =
    quantizedTwsMps >= 0.5 ? buildPolarCurvePath(vessel, quantizedTwsMps, maxSpeedMps, 1) : "";
  const activePortCurve =
    quantizedTwsMps >= 0.5 ? buildPolarCurvePath(vessel, quantizedTwsMps, maxSpeedMps, -1) : "";
  return {
    optimal,
    activeStbdCurve,
    activePortCurve,
    upStbd: polarPointToSvg(optimal.upwindTwaRad, optimal.upwindTargetSpeedMps, maxSpeedMps),
    upPort: polarPointToSvg(-optimal.upwindTwaRad, optimal.upwindTargetSpeedMps, maxSpeedMps),
    downStbd: polarPointToSvg(optimal.downwindTwaRad, optimal.downwindTargetSpeedMps, maxSpeedMps),
    downPort: polarPointToSvg(-optimal.downwindTwaRad, optimal.downwindTargetSpeedMps, maxSpeedMps),
  };
}

export function samplePolarScatter(
  points: readonly VoyageAnalyticsPoint[],
  maxSpeedMps: number,
  maxPoints = MAX_SCATTER_POINTS,
): readonly { readonly x: number; readonly y: number; readonly fill: string }[] {
  if (points.length === 0) return [];
  const stride = Math.max(1, Math.ceil(points.length / maxPoints));
  const sampled: { x: number; y: number; fill: string }[] = [];
  for (let i = 0; i < points.length; i += stride) {
    const p = points[i]!;
    const svgPt = polarPointToSvg(p.twaRad, p.sogMps, maxSpeedMps);
    sampled.push({ x: svgPt.x, y: svgPt.y, fill: scatterColor(p.polarEfficiencyPct) });
  }
  return sampled;
}

export function resolveComparisonDatasetLabel(
  comparisonDatasetId: string | undefined,
  comparisonLabel: string | undefined,
  datasetRegistry: readonly TelemetryDataset[],
  comparisonTracks: readonly ComparisonTrackConfig[],
  ghostDatasetId: string | null,
  locale: AppLocale,
): string | undefined {
  if (!comparisonDatasetId && !comparisonLabel) return undefined;
  let matched: TelemetryDataset | undefined;
  if (comparisonDatasetId) {
    matched = datasetRegistry.find((ds) => ds.meta.id === comparisonDatasetId);
  } else if (comparisonLabel) {
    const trackByLabel = comparisonTracks.find((tr) => tr.label === comparisonLabel);
    matched = trackByLabel
      ? datasetRegistry.find((ds) => ds.meta.id === trackByLabel.datasetId)
      : datasetRegistry.find((ds) => ds.meta.name === comparisonLabel);
    if (!matched && ghostDatasetId) {
      const ghost = datasetRegistry.find((ds) => ds.meta.id === ghostDatasetId);
      if (ghost && ghost.meta.name === comparisonLabel) matched = ghost;
    }
  }
  return matched ? resolveDatasetDisplayName(matched.meta, locale) : comparisonLabel;
}
