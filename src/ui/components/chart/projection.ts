import {
  MPS_TO_KNOTS,
  type AppMode,
  type CanonicalTelemetryFrame,
  type ComparisonTrackConfig,
  type TelemetryDataset,
  type VesselPoseSnapshot,
} from "@/contracts";
import { headingToForwardXZ, type VoyageAnalyticsPoint } from "@/domain";
import { multiVesselChannel } from "@/store";
import { CHART_PALETTE, TRACK_COLOR_SCALE } from "../../palette";

export type ChartOrientation = "north-up" | "head-up";
export type ChartTrackColorMode = "sog" | "polar";

export interface ChartViewport {
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly pixelsPerMeter: number;
  readonly rotationRad: number;
}

export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

export interface ChartOverlayDataset {
  readonly id: string;
  readonly color: string;
  readonly frames: readonly CanonicalTelemetryFrame[];
}

const SCALE_CANDIDATES_M = [5, 10, 20, 50, 100, 200, 500, 1000] as const;
const LABEL_MARGIN_X = 8;
const LABEL_BOTTOM_CLEARANCE = 30;

/** Projects world ENU XZ (X east, Z south) into 2D canvas coordinates. */
export function worldToChartCanvas(worldX: number, worldZ: number, vp: ChartViewport): CanvasPoint {
  const dx = worldX - vp.centerX;
  const dz = worldZ - vp.centerZ;
  const cos = Math.cos(vp.rotationRad);
  const sin = Math.sin(vp.rotationRad);
  const rx = dx * cos - dz * sin;
  const rz = dx * sin + dz * cos;
  return {
    x: vp.width / 2 + rx * vp.pixelsPerMeter,
    y: vp.height / 2 + rz * vp.pixelsPerMeter,
  };
}

/** Finds the closest track timestamp to a canvas click within `hitRadiusPx`, or null if missed. */
export function findNearestTrackTimeSec(
  canvasX: number,
  canvasY: number,
  vp: ChartViewport,
  points: readonly Pick<VoyageAnalyticsPoint, "x" | "z" | "timestampSec">[],
  hitRadiusPx = 18,
): number | null {
  if (points.length === 0) return null;
  let bestDistSq = hitRadiusPx * hitRadiusPx;
  let bestTimeSec: number | null = null;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const c = worldToChartCanvas(p.x, p.z, vp);
    const dx = c.x - canvasX;
    const dy = c.y - canvasY;
    const dSq = dx * dx + dy * dy;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      bestTimeSec = p.timestampSec;
    }
  }
  return bestTimeSec;
}

/** Selects a clean nautical/metric scale bar length targeting ~64–110 CSS pixels. */
export function pickScaleBarMeters(pixelsPerMeter: number, targetPx = 80): number {
  const idealM = targetPx / Math.max(0.01, pixelsPerMeter);
  let best: number = SCALE_CANDIDATES_M[0];
  let bestErr = Math.abs(best - idealM);
  for (const candidate of SCALE_CANDIDATES_M) {
    const err = Math.abs(candidate - idealM);
    if (err < bestErr) {
      best = candidate;
      bestErr = err;
    }
  }
  return best;
}

/** Maps SOG (m/s) or %Polar to a Dark Maritime Glass track stroke color. */
export function colorForTrackValue(
  point: Pick<VoyageAnalyticsPoint, "sogMps" | "polarEfficiencyPct">,
  mode: ChartTrackColorMode,
): string {
  if (mode === "polar") {
    const pct = point.polarEfficiencyPct;
    if (pct === null) return TRACK_COLOR_SCALE.muted;
    if (pct >= 100) return TRACK_COLOR_SCALE.peak;
    if (pct >= 85) return TRACK_COLOR_SCALE.fast;
    if (pct >= 70) return TRACK_COLOR_SCALE.medium;
    return TRACK_COLOR_SCALE.slow;
  }
  const kn = point.sogMps * MPS_TO_KNOTS;
  if (kn >= 8) return TRACK_COLOR_SCALE.peak;
  if (kn >= 5.5) return TRACK_COLOR_SCALE.fast;
  if (kn >= 3) return TRACK_COLOR_SCALE.medium;
  return TRACK_COLOR_SCALE.drift;
}

/**
 * Clamps a 2D canvas mark label inside `[8, width - labelWidth - 8]` horizontally
 * and keeps it clear of the top edge and bottom lead/lag badge (`y <= height - 30`).
 */
export function clampCanvasLabelPosition(
  anchorX: number,
  anchorY: number,
  labelWidth: number,
  canvasWidth: number,
  canvasHeight: number,
): CanvasPoint {
  const safeLabelW = Number.isFinite(labelWidth) ? Math.max(0, labelWidth) : 0;
  let x = anchorX + 7;
  if (x + safeLabelW > canvasWidth - LABEL_MARGIN_X) {
    x = anchorX - 7 - safeLabelW;
  }
  const maxX = Math.max(LABEL_MARGIN_X, canvasWidth - safeLabelW - LABEL_MARGIN_X);
  x = Math.min(Math.max(x, LABEL_MARGIN_X), maxX);

  const maxY = Math.max(12, canvasHeight - LABEL_BOTTOM_CLEARANCE);
  const y = Math.min(Math.max(anchorY + 3, 12), maxY);
  return { x, y };
}

/** Selects dashed comparison/ghost polylines for 2D chart rendering (none in Live; skips active Replay track). */
export function selectChartOverlayDatasets(
  mode: AppMode,
  activeDatasetId: string | null,
  datasetRegistry: readonly TelemetryDataset[],
  comparisonTracks: readonly ComparisonTrackConfig[],
  ghostDatasetId: string | null,
): readonly ChartOverlayDataset[] {
  if (mode === "live") return [];
  const skipId = mode === "replay" ? activeDatasetId : null;
  const overlays: ChartOverlayDataset[] = [];
  for (const track of comparisonTracks) {
    if (skipId !== null && track.datasetId === skipId) continue;
    const ds = datasetRegistry.find((d) => d.meta.id === track.datasetId);
    if (ds && ds.frames.length > 1) {
      overlays.push({ id: ds.meta.id, color: track.color, frames: ds.frames });
    }
  }
  if (
    ghostDatasetId &&
    ghostDatasetId !== skipId &&
    !overlays.some((o) => o.id === ghostDatasetId)
  ) {
    const ghost = datasetRegistry.find((d) => d.meta.id === ghostDatasetId);
    if (ghost && ghost.frames.length > 1) {
      overlays.push({ id: ghost.meta.id, color: CHART_PALETTE.ghostBoat, frames: ghost.frames });
    }
  }
  return overlays;
}

/** Computes along-heading lead/lag distance (m) and time (s) relative to a ghost/comparison boat. */
export function computeLeadLagDelta(
  primary: Pick<CanonicalTelemetryFrame, "x" | "z" | "headingRad" | "sogMps">,
  rival: Pick<VesselPoseSnapshot, "x" | "z" | "sogMps">,
): { readonly deltaMeters: number; readonly deltaSec: number } {
  const fwd = headingToForwardXZ(primary.headingRad);
  const dx = primary.x - rival.x;
  const dz = primary.z - rival.z;
  const deltaMeters = dx * fwd.x + dz * fwd.z;
  const refSpeed = Math.max(0.5, (primary.sogMps + rival.sogMps) * 0.5);
  return { deltaMeters, deltaSec: deltaMeters / refSpeed };
}

export function findPrimaryRival(
  frame: Pick<CanonicalTelemetryFrame, "x" | "z" | "headingRad" | "sogMps">,
): { readonly color: string; readonly deltaMeters: number; readonly deltaSec: number } | null {
  let found: {
    readonly color: string;
    readonly deltaMeters: number;
    readonly deltaSec: number;
  } | null = null;
  multiVesselChannel.forEachActive((slot) => {
    if (found !== null) return;
    const delta = computeLeadLagDelta(frame, slot.pose);
    found = {
      color: slot.color,
      deltaMeters: delta.deltaMeters,
      deltaSec: delta.deltaSec,
    };
  });
  return found;
}
