import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DEG_TO_RAD,
  MPS_TO_KNOTS,
  SHARED_UNIT_LABELS,
  normalizeLocale,
  resolveMarkLabel,
  type AppMode,
  type CanonicalTelemetryFrame,
  type ComparisonTrackConfig,
  type GeoCoord,
  type HarborObstacleSpec,
  type TelemetryDataset,
  type VesselPoseSnapshot,
} from "@/contracts";
import {
  computeLaylines,
  computeOptimalVmgAngles,
  computeVoyageAnalytics,
  createGeoProjector,
  getVesselProfile,
  headingToForwardXZ,
  shouldRenderHarborObstacles,
  type VoyageAnalyticsPoint,
} from "@/domain";
import { multiVesselChannel, telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatMeters } from "../format";
import { FOCUS_RING } from "./controls";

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

const MIN_PX_PER_M = 0.25;
const MAX_PX_PER_M = 12;
const DEFAULT_PX_PER_M = 1.6;
const SCALE_CANDIDATES_M = [5, 10, 20, 50, 100, 200, 500, 1000] as const;
const MAX_TILE_CACHE = 48;
const projector = createGeoProjector();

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

/** Inverse-projects canvas pixel coordinates back into world ENU XZ meters. */
export function chartCanvasToWorld(
  canvasX: number,
  canvasY: number,
  vp: ChartViewport,
): { readonly x: number; readonly z: number } {
  const rx = (canvasX - vp.width / 2) / vp.pixelsPerMeter;
  const rz = (canvasY - vp.height / 2) / vp.pixelsPerMeter;
  const cos = Math.cos(-vp.rotationRad);
  const sin = Math.sin(-vp.rotationRad);
  return {
    x: vp.centerX + rx * cos - rz * sin,
    z: vp.centerZ + rx * sin + rz * cos,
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
    if (pct === null) return "#64748b";
    if (pct >= 100) return "#34d399";
    if (pct >= 85) return "#22d3ee";
    if (pct >= 70) return "#38bdf8";
    return "#f59e0b";
  }
  const kn = point.sogMps * MPS_TO_KNOTS;
  if (kn >= 8) return "#34d399";
  if (kn >= 5.5) return "#22d3ee";
  if (kn >= 3) return "#38bdf8";
  return "#94a3b8";
}

/** Converts WGS84 coordinates into slippy-map XYZ tile coordinates (OpenSeaMap / OSM). */
export function geoToTileCoords(
  latDeg: number,
  lonDeg: number,
  zoom: number,
): { readonly x: number; readonly y: number; readonly z: number } {
  const n = 2 ** zoom;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, latDeg));
  const latRad = clampedLat * DEG_TO_RAD;
  const x = Math.floor(((lonDeg + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { x: ((x % n) + n) % n, y: Math.max(0, Math.min(n - 1, y)), z: zoom };
}

function tileToGeoTopLeft(x: number, y: number, zoom: number): GeoCoord {
  const n = 2 ** zoom;
  const lonDeg = (x / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  return { latDeg: latRad / DEG_TO_RAD, lonDeg };
}

interface TileCacheEntry {
  readonly base: HTMLImageElement;
  readonly seamark: HTMLImageElement;
  baseReady: boolean;
  seamarkReady: boolean;
  failed: boolean;
}

/** Evicts failed tile cache entries so re-enabling SeaMap after regaining connectivity retries them. */
export function evictFailedTiles<T extends { readonly failed: boolean }>(
  cache: Map<string, T>,
): number {
  let removed = 0;
  for (const [key, entry] of cache) {
    if (entry.failed) {
      cache.delete(key);
      removed++;
    }
  }
  return removed;
}

const CHART_BTN = `h-5.5 shrink-0 cursor-pointer rounded-md px-1 text-[10px] font-medium whitespace-nowrap transition-colors ${FOCUS_RING}`;
const COLLAPSED_CANVAS_W = 308;
const EXPANDED_CANVAS_W = 430;
const COLLAPSED_MIN_H = 124;
const COLLAPSED_MAX_H = 188;
const COLLAPSED_DEFAULT_H = 180;
const EXPANDED_MIN_H = 200;
const EXPANDED_MAX_H = 320;
const EXPANDED_DEFAULT_H = 300;
const HARD_MIN_CANVAS_H = 84;
const LABEL_MARGIN_X = 8;
const LABEL_BOTTOM_CLEARANCE = 30;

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

export interface ChartOverlayDataset {
  readonly id: string;
  readonly color: string;
  readonly frames: readonly CanonicalTelemetryFrame[];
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
      overlays.push({ id: ghost.meta.id, color: "#38bdf8", frames: ghost.frames });
    }
  }
  return overlays;
}

function findPrimaryRival(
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

function drawHarborObstacle(
  ctx: CanvasRenderingContext2D,
  obstacle: HarborObstacleSpec,
  vp: ChartViewport,
) {
  const center = worldToChartCanvas(obstacle.x, obstacle.z, vp);
  const wPx = Math.max(3, obstacle.halfWidthM * 2 * vp.pixelsPerMeter);
  const lPx = Math.max(3, obstacle.halfLengthM * 2 * vp.pixelsPerMeter);
  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.rotate(obstacle.yawRad + vp.rotationRad);
  if (obstacle.kind === "channel-post") {
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(3, wPx * 0.5), 0, Math.PI * 2);
    ctx.fillStyle =
      obstacle.beaconColor === "red"
        ? "#ef4444"
        : obstacle.beaconColor === "green"
          ? "#22c55e"
          : "#e2e8f0";
    ctx.fill();
  } else {
    ctx.fillStyle =
      obstacle.kind === "breakwater" ? "rgba(100, 116, 139, 0.85)" : "rgba(180, 140, 96, 0.85)";
    ctx.strokeStyle = "rgba(226, 232, 240, 0.45)";
    ctx.lineWidth = 1;
    ctx.fillRect(-wPx / 2, -lPx / 2, wPx, lPx);
    ctx.strokeRect(-wPx / 2, -lPx / 2, wPx, lPx);
  }
  ctx.restore();
}

function drawBoatGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  headingRad: number,
  fillStyle = "#34d399",
  alpha = 1,
) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(headingRad);
  ctx.beginPath();
  ctx.moveTo(0, -10);
  ctx.quadraticCurveTo(5.5, -3, 4.5, 8);
  ctx.lineTo(-4.5, 8);
  ctx.quadraticCurveTo(-5.5, -3, 0, -10);
  ctx.closePath();
  ctx.fillStyle = fillStyle;
  ctx.strokeStyle = "#020617";
  ctx.lineWidth = 1.5;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawWindCompassArrow(
  ctx: CanvasRenderingContext2D,
  width: number,
  trueWindDirRad: number,
  rotationRad: number,
  northLabel: string,
) {
  const cx = width - 24;
  const cy = 24;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.arc(0, 0, 15, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(2, 6, 23, 0.72)";
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;
  ctx.fill();
  ctx.stroke();

  // North tick.
  ctx.save();
  ctx.rotate(rotationRad);
  ctx.fillStyle = "rgba(226, 232, 240, 0.8)";
  ctx.font = "600 8px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.fillText(northLabel, 0, -6.5);
  ctx.restore();

  // Wind arrow showing direction wind comes FROM -> blowing across circle.
  ctx.rotate(trueWindDirRad + rotationRad);
  ctx.beginPath();
  ctx.moveTo(0, -12);
  ctx.lineTo(4, -5);
  ctx.lineTo(-4, -5);
  ctx.closePath();
  ctx.fillStyle = "#f59e0b";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0, -5);
  ctx.lineTo(0, 10);
  ctx.strokeStyle = "rgba(245, 158, 11, 0.85)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

export function TacticalChart2D() {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const open = useAppStore((state) => state.tacticalChartOpen);
  const expanded = useAppStore((state) => state.tacticalChartExpanded);
  const setOpen = useAppStore((state) => state.setTacticalChartOpen);
  const setExpanded = useAppStore((state) => state.setTacticalChartExpanded);
  const setTrainingHudCollapsed = useAppStore((state) => state.setTrainingHudCollapsed);
  const tileOverlayEnabled = useAppStore((state) => state.chartTileOverlayEnabled);
  const setTileOverlayEnabled = useAppStore((state) => state.setChartTileOverlayEnabled);
  const mode = useAppStore((state) => state.mode);
  const activeDataset = useAppStore((state) => state.activeDataset);
  const datasetRegistry = useAppStore((state) => state.datasetRegistry);
  const comparisonTracks = useAppStore((state) => state.comparisonTracks);
  const ghostDatasetId = useAppStore((state) => state.ghostDatasetId);
  const activeCourse = useAppStore((state) => state.activeCourse);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const seekPlayback = useAppStore((state) => state.seekPlayback);

  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const vessel = useMemo(() => getVesselProfile(vesselProfileId), [vesselProfileId]);
  const analytics = useMemo(
    () => (activeDataset ? computeVoyageAnalytics(activeDataset, vessel) : null),
    [activeDataset, vessel],
  );
  const overlayDatasets = useMemo(
    () =>
      selectChartOverlayDatasets(
        mode,
        activeDataset?.meta.id ?? null,
        datasetRegistry,
        comparisonTracks,
        ghostDatasetId,
      ),
    [mode, activeDataset, comparisonTracks, ghostDatasetId, datasetRegistry],
  );

  const [orientation, setOrientation] = useState<ChartOrientation>("north-up");
  const [colorMode, setColorMode] = useState<ChartTrackColorMode>("sog");
  const [showLaylines, setShowLaylines] = useState(true);
  const [pixelsPerMeter, setPixelsPerMeter] = useState(DEFAULT_PX_PER_M);
  const [panOffset, setPanOffset] = useState<{ x: number; z: number }>({ x: 0, z: 0 });
  const [tilesOffline, setTilesOffline] = useState(false);
  const [tileTick, setTileTick] = useState(0);

  const sectionRef = useRef<HTMLElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tileCacheRef = useRef<Map<string, TileCacheEntry>>(new Map());
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origPanX: number;
    origPanZ: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, origPanX: 0, origPanZ: 0 });

  const width = expanded ? EXPANDED_CANVAS_W : COLLAPSED_CANVAS_W;
  const minH = expanded ? EXPANDED_MIN_H : COLLAPSED_MIN_H;
  const maxH = expanded ? EXPANDED_MAX_H : COLLAPSED_MAX_H;
  const defaultH = expanded ? EXPANDED_DEFAULT_H : COLLAPSED_DEFAULT_H;
  const [measuredAvailH, setMeasuredAvailH] = useState<number | null>(null);

  // Adapt canvas height smoothly to available stage height so 720p + Bottom Dock never overflows.
  useEffect(() => {
    if (!open || typeof window === "undefined") return;

    const findBoundedColumn = (el: HTMLElement): HTMLElement | null => {
      let cur: HTMLElement | null = el.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (cur.dataset.testid === "hud-right-column") return cur;
        if (typeof window.getComputedStyle === "function") {
          const pos = window.getComputedStyle(cur).position;
          if (pos === "absolute" || pos === "fixed") return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    };

    const recomputeHeight = () => {
      const sectionEl = sectionRef.current;
      if (!sectionEl) return;

      const headerH = headerRef.current?.getBoundingClientRect().height || 32;
      const stageCol = findBoundedColumn(sectionEl);

      if (stageCol && stageCol.clientHeight > 60 && stageCol.clientHeight < window.innerHeight) {
        const directChild =
          sectionEl.parentElement === stageCol ? sectionEl : sectionEl.parentElement;
        const firstChild = stageCol.firstElementChild;
        const hasUpperSibling =
          firstChild !== null &&
          firstChild !== directChild &&
          firstChild.childElementCount > 0 &&
          (mode === "simulation" || mode === "training");
        const upperReserve = hasUpperSibling ? 52 : 0;
        const avail = Math.floor(stageCol.clientHeight - headerH - upperReserve - 6);
        if (avail > 0) {
          setMeasuredAvailH((prev) => (prev === avail ? prev : avail));
          return;
        }
      }

      setMeasuredAvailH((prev) => (prev === null ? prev : null));
    };

    const rafId = window.requestAnimationFrame(recomputeHeight);
    window.addEventListener("resize", recomputeHeight);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && sectionRef.current) {
      observer = new ResizeObserver(recomputeHeight);
      const stageCol = findBoundedColumn(sectionRef.current);
      if (stageCol) {
        observer.observe(stageCol);
      } else if (canvasWrapRef.current) {
        observer.observe(canvasWrapRef.current);
      }
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", recomputeHeight);
      observer?.disconnect();
    };
  }, [open, expanded, mode]);

  const height =
    measuredAvailH === null
      ? defaultH
      : measuredAvailH < minH
        ? Math.max(HARD_MIN_CANVAS_H, measuredAvailH)
        : Math.min(maxH, Math.max(minH, measuredAvailH));

  const viewport = useMemo<ChartViewport>(
    () => ({
      width,
      height,
      centerX: frame.x + panOffset.x,
      centerZ: frame.z + panOffset.z,
      pixelsPerMeter,
      rotationRad: orientation === "head-up" ? -frame.headingRad : 0,
    }),
    [
      width,
      height,
      frame.x,
      frame.z,
      frame.headingRad,
      panOffset.x,
      panOffset.z,
      pixelsPerMeter,
      orientation,
    ],
  );

  // Non-passive native wheel listener avoids browser passive-listener preventDefault warnings.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !open) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.18 : 1 / 1.18;
      setPixelsPerMeter((cur) => Math.max(MIN_PX_PER_M, Math.min(MAX_PX_PER_M, cur * factor)));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Deep maritime dark canvas background.
    ctx.fillStyle = "#071321";
    ctx.fillRect(0, 0, width, height);

    // Optional OpenSeaMap / OSM tile overlay with graceful offline fallback.
    const originGeo = activeDataset?.meta.originGeo ?? null;
    if (tileOverlayEnabled && !tilesOffline && originGeo && typeof Image !== "undefined") {
      const ref = { originGeo, cosLat0: Math.cos(originGeo.latDeg * DEG_TO_RAD) };
      const centerGeo = projector.localToGeo(
        { x: viewport.centerX, y: 0, z: viewport.centerZ },
        ref,
      );
      const zoom = Math.max(12, Math.min(17, Math.round(14 + Math.log2(pixelsPerMeter))));
      const centerTile = geoToTileCoords(centerGeo.latDeg, centerGeo.lonDeg, zoom);
      const cache = tileCacheRef.current;

      ctx.save();
      ctx.globalAlpha = 0.36;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const tx = centerTile.x + dx;
          const ty = centerTile.y + dy;
          const key = `${zoom}/${tx}/${ty}`;
          let entry = cache.get(key);
          if (entry?.failed) {
            cache.delete(key);
            entry = undefined;
          }
          if (!entry) {
            if (cache.size >= MAX_TILE_CACHE) {
              const firstKey = cache.keys().next().value;
              if (firstKey !== undefined) cache.delete(firstKey);
            }
            const base = new Image();
            base.crossOrigin = "anonymous";
            const seamark = new Image();
            seamark.crossOrigin = "anonymous";
            entry = { base, seamark, baseReady: false, seamarkReady: false, failed: false };
            const currentEntry = entry;
            base.onload = () => {
              currentEntry.baseReady = true;
              setTileTick((tick) => tick + 1);
            };
            base.onerror = () => {
              currentEntry.failed = true;
              setTilesOffline(true);
            };
            seamark.onload = () => {
              currentEntry.seamarkReady = true;
              setTileTick((tick) => tick + 1);
            };
            seamark.onerror = () => {
              // Seamarks are optional overlays; ignore missing transparent tiles cleanly.
              currentEntry.seamarkReady = false;
            };
            base.src = `https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`;
            seamark.src = `https://tiles.openseamap.org/seamark/${zoom}/${tx}/${ty}.png`;
            cache.set(key, entry);
          }

          if (entry.baseReady || entry.seamarkReady) {
            const nw = projector.geoToLocal(tileToGeoTopLeft(tx, ty, zoom), ref);
            const se = projector.geoToLocal(tileToGeoTopLeft(tx + 1, ty + 1, zoom), ref);
            const pNW = worldToChartCanvas(nw.x, nw.z, viewport);
            const pSE = worldToChartCanvas(se.x, se.z, viewport);
            const tileW = Math.hypot(pSE.x - pNW.x, pSE.y - pNW.y) / Math.SQRT2;
            ctx.save();
            ctx.translate((pNW.x + pSE.x) / 2, (pNW.y + pSE.y) / 2);
            ctx.rotate(viewport.rotationRad);
            if (entry.baseReady) ctx.drawImage(entry.base, -tileW / 2, -tileW / 2, tileW, tileW);
            if (entry.seamarkReady) {
              ctx.globalAlpha = 0.85;
              ctx.drawImage(entry.seamark, -tileW / 2, -tileW / 2, tileW, tileW);
              ctx.globalAlpha = 0.36;
            }
            ctx.restore();
          }
        }
      }
      ctx.restore();
    }

    // Vector nautical grid (always crisp offline).
    const gridMeters = pickScaleBarMeters(pixelsPerMeter, 56);
    const minWorldX =
      Math.floor((viewport.centerX - width / pixelsPerMeter) / gridMeters) * gridMeters;
    const maxWorldX =
      Math.ceil((viewport.centerX + width / pixelsPerMeter) / gridMeters) * gridMeters;
    const minWorldZ =
      Math.floor((viewport.centerZ - height / pixelsPerMeter) / gridMeters) * gridMeters;
    const maxWorldZ =
      Math.ceil((viewport.centerZ + height / pixelsPerMeter) / gridMeters) * gridMeters;

    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = minWorldX; x <= maxWorldX; x += gridMeters) {
      const a = worldToChartCanvas(x, minWorldZ, viewport);
      const b = worldToChartCanvas(x, maxWorldZ, viewport);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    for (let z = minWorldZ; z <= maxWorldZ; z += gridMeters) {
      const a = worldToChartCanvas(minWorldX, z, viewport);
      const b = worldToChartCanvas(maxWorldX, z, viewport);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    // Course boundary circle, start/finish gates, and nearshore harbor obstacles.
    if (activeCourse.boundary || activeCourse.boundsRadiusM !== undefined) {
      const cx = activeCourse.boundary?.centerX ?? 0;
      const cz = activeCourse.boundary?.centerZ ?? 0;
      const radiusM = activeCourse.boundary?.radiusM ?? activeCourse.boundsRadiusM ?? 0;
      if (radiusM > 0) {
        const bc = worldToChartCanvas(cx, cz, viewport);
        ctx.save();
        ctx.setLineDash([6, 6]);
        ctx.strokeStyle = "rgba(251, 191, 36, 0.35)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(bc.x, bc.y, radiusM * viewport.pixelsPerMeter, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (activeCourse.startGate) {
      const pA = worldToChartCanvas(
        activeCourse.startGate.port.x,
        activeCourse.startGate.port.z,
        viewport,
      );
      const pB = worldToChartCanvas(
        activeCourse.startGate.starboard.x,
        activeCourse.startGate.starboard.z,
        viewport,
      );
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = "rgba(250, 204, 21, 0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.stroke();
      ctx.restore();
    }

    if (activeCourse.finishGate && activeCourse.finishGate !== activeCourse.startGate) {
      const pA = worldToChartCanvas(
        activeCourse.finishGate.port.x,
        activeCourse.finishGate.port.z,
        viewport,
      );
      const pB = worldToChartCanvas(
        activeCourse.finishGate.starboard.x,
        activeCourse.finishGate.starboard.z,
        viewport,
      );
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pA.x, pA.y);
      ctx.lineTo(pB.x, pB.y);
      ctx.stroke();
      ctx.restore();
    }

    if (
      shouldRenderHarborObstacles({
        mode,
        course: activeCourse,
        activeDatasetMeta: activeDataset?.meta ?? null,
      })
    ) {
      for (const obstacle of activeCourse.obstacles) {
        drawHarborObstacle(ctx, obstacle, viewport);
      }
    }

    // Comparison & ghost boat tracks overlaid beneath the primary track.
    for (const overlay of overlayDatasets) {
      const stride = Math.max(1, Math.floor(overlay.frames.length / 320));
      ctx.save();
      ctx.strokeStyle = overlay.color;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let i = 0; i < overlay.frames.length; i += stride) {
        const f = overlay.frames[i]!;
        const pt = worldToChartCanvas(f.x, f.z, viewport);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Laylines from course marks.
    if (showLaylines && activeCourse.marks.length > 0) {
      const optimal = computeOptimalVmgAngles(vessel, frame.trueWindSpeedMps);
      const laylineLen = Math.max(120, Math.min(400, (width / pixelsPerMeter) * 0.9));
      for (const mark of activeCourse.marks) {
        const twa = mark.role === "leeward" ? optimal.downwindTwaRad : optimal.upwindTwaRad;
        const pair = computeLaylines(
          { x: mark.anchorX, z: mark.anchorZ },
          frame.trueWindDirRad,
          twa,
          laylineLen,
        );
        const fromPt = worldToChartCanvas(pair.mark.x, pair.mark.z, viewport);
        const portTo = worldToChartCanvas(pair.port.to.x, pair.port.to.z, viewport);
        const stbdTo = worldToChartCanvas(pair.starboard.to.x, pair.starboard.to.z, viewport);

        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = "rgba(248, 113, 113, 0.65)";
        ctx.beginPath();
        ctx.moveTo(fromPt.x, fromPt.y);
        ctx.lineTo(portTo.x, portTo.y);
        ctx.stroke();

        ctx.strokeStyle = "rgba(52, 211, 153, 0.65)";
        ctx.beginPath();
        ctx.moveTo(fromPt.x, fromPt.y);
        ctx.lineTo(stbdTo.x, stbdTo.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Track polyline (replay active dataset, or live/sim telemetryChannel history).
    if (mode === "replay" && analytics && analytics.points.length > 1) {
      const pts = analytics.points;
      const stride = Math.max(1, Math.floor(pts.length / 450));
      ctx.lineWidth = 2.25;
      ctx.lineCap = "round";
      for (let i = stride; i < pts.length; i += stride) {
        const prev = pts[i - stride]!;
        const curr = pts[i]!;
        const a = worldToChartCanvas(prev.x, prev.z, viewport);
        const b = worldToChartCanvas(curr.x, curr.z, viewport);
        ctx.strokeStyle = colorForTrackValue(curr, colorMode);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }

      // Tack/Gybe maneuver diamonds on track.
      for (const m of analytics.maneuvers) {
        const mp = worldToChartCanvas(m.worldX, m.worldZ, viewport);
        ctx.fillStyle = m.kind === "tack" ? "#fbbf24" : "#38bdf8";
        ctx.beginPath();
        ctx.moveTo(mp.x, mp.y - 3.5);
        ctx.lineTo(mp.x + 3.5, mp.y);
        ctx.lineTo(mp.x, mp.y + 3.5);
        ctx.lineTo(mp.x - 3.5, mp.y);
        ctx.closePath();
        ctx.fill();
      }
    } else {
      // Live / Simulation trail from telemetryChannel history.
      ctx.strokeStyle = "rgba(34, 211, 238, 0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      telemetryChannel.forEachHistory((h: CanonicalTelemetryFrame) => {
        const pt = worldToChartCanvas(h.x, h.z, viewport);
        if (!started) {
          ctx.moveTo(pt.x, pt.y);
          started = true;
        } else {
          ctx.lineTo(pt.x, pt.y);
        }
      });
      if (started) ctx.stroke();
    }

    // Course marks (labels clamped inside canvas bounds and clear of bottom lead/lag badge).
    for (const mark of activeCourse.marks) {
      const mp = worldToChartCanvas(mark.anchorX, mark.anchorZ, viewport);
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = mark.color ?? "#f97316";
      ctx.strokeStyle = "#020617";
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();

      if (mp.x < -12 || mp.x > width + 12 || mp.y < -12 || mp.y > height + 12) continue;
      const markLabel = resolveMarkLabel(mark, locale);
      ctx.fillStyle = "rgba(226, 232, 240, 0.92)";
      ctx.font = "500 9px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "left";
      const measuredW = ctx.measureText ? ctx.measureText(markLabel).width : markLabel.length * 5.5;
      const labelPos = clampCanvasLabelPosition(mp.x, mp.y, measuredW, width, height);
      ctx.fillText(markLabel, labelPos.x, labelPos.y);
    }

    // Live ghost & comparison boat chevrons from multiVesselChannel.
    multiVesselChannel.forEachActive((slot) => {
      const gp = worldToChartCanvas(slot.pose.x, slot.pose.z, viewport);
      drawBoatGlyph(
        ctx,
        gp.x,
        gp.y,
        slot.pose.headingRad + viewport.rotationRad,
        slot.color,
        slot.isGhost ? 0.65 : 0.9,
      );
    });

    // Live boat position & velocity vector.
    const boatPt = worldToChartCanvas(frame.x, frame.z, viewport);
    const velEnd = worldToChartCanvas(frame.x + frame.vx * 3, frame.z + frame.vz * 3, viewport);
    ctx.strokeStyle = "rgba(52, 211, 153, 0.65)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(boatPt.x, boatPt.y);
    ctx.lineTo(velEnd.x, velEnd.y);
    ctx.stroke();

    drawBoatGlyph(ctx, boatPt.x, boatPt.y, frame.headingRad + viewport.rotationRad);
    drawWindCompassArrow(
      ctx,
      width,
      frame.trueWindDirRad,
      viewport.rotationRad,
      SHARED_UNIT_LABELS[locale].cardinals.N,
    );

    // Dynamic scale bar in bottom-left corner.
    const barM = pickScaleBarMeters(pixelsPerMeter);
    const barPx = barM * pixelsPerMeter;
    const bx = 10;
    const by = height - 10;
    ctx.strokeStyle = "rgba(226, 232, 240, 0.78)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx, by - 4);
    ctx.lineTo(bx, by);
    ctx.lineTo(bx + barPx, by);
    ctx.lineTo(bx + barPx, by - 4);
    ctx.stroke();
    ctx.fillStyle = "rgba(226, 232, 240, 0.85)";
    ctx.font = "500 9px ui-monospace, monospace";
    ctx.fillText(formatMeters(barM, locale), bx + 2, by - 6);
  }, [
    open,
    width,
    height,
    viewport,
    activeDataset,
    activeCourse,
    analytics,
    overlayDatasets,
    colorMode,
    frame,
    locale,
    mode,
    pixelsPerMeter,
    showLaylines,
    tileOverlayEnabled,
    tilesOffline,
    tileTick,
    vessel,
  ]);

  if (!open) return null;

  const tileUnavailable = tileOverlayEnabled && (tilesOffline || !activeDataset?.meta.originGeo);
  const rivalBadge = findPrimaryRival(frame);

  function handleCanvasClick(event: React.MouseEvent<HTMLCanvasElement>) {
    if (dragRef.current.moved) return;
    if (mode !== "replay" || !analytics || analytics.points.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const cx = event.clientX - rect.left;
    const cy = event.clientY - rect.top;
    const targetSec = findNearestTrackTimeSec(cx, cy, viewport, analytics.points);
    if (targetSec !== null) seekPlayback(targetSec);
  }

  return (
    <section
      ref={sectionRef}
      data-testid="tactical-chart-panel"
      data-expanded={expanded ? "true" : "false"}
      aria-label={t("chart.title")}
      className={`pointer-events-auto flex min-h-0 max-h-full flex-col overflow-hidden rounded-xl border border-white/10 bg-slate-950/78 text-slate-100 shadow-2xl backdrop-blur-md ${
        expanded ? "w-[432px]" : "w-[310px]"
      }`}
    >
      <header
        ref={headerRef}
        className="flex shrink-0 items-center justify-between gap-1 border-b border-white/10 px-2 py-1"
      >
        <span className="min-w-0 truncate text-[10px] font-medium text-slate-200">
          {t("chart.title")}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            data-testid="btn-chart-orientation"
            aria-pressed={orientation === "head-up"}
            onClick={() => setOrientation((cur) => (cur === "north-up" ? "head-up" : "north-up"))}
            className={`${CHART_BTN} ${
              orientation === "head-up"
                ? "bg-cyan-300/20 text-cyan-100"
                : "bg-white/5 text-slate-300 hover:bg-white/10"
            }`}
          >
            {t(orientation === "head-up" ? "chart.headUp" : "chart.northUp")}
          </button>
          <button
            type="button"
            data-testid="btn-chart-color-mode"
            aria-pressed={colorMode === "polar"}
            onClick={() => setColorMode((cur) => (cur === "sog" ? "polar" : "sog"))}
            className={`${CHART_BTN} ${
              colorMode === "polar"
                ? "bg-cyan-300/20 text-cyan-100"
                : "bg-white/5 text-slate-300 hover:bg-white/10"
            }`}
          >
            {t(colorMode === "polar" ? "chart.colorPolar" : "chart.colorSog")}
          </button>
          <button
            type="button"
            data-testid="btn-chart-laylines"
            aria-pressed={showLaylines}
            onClick={() => setShowLaylines((v) => !v)}
            className={`${CHART_BTN} ${
              showLaylines
                ? "bg-cyan-300/20 text-cyan-100"
                : "bg-white/5 text-slate-400 hover:bg-white/10"
            }`}
          >
            {t("chart.laylines")}
          </button>
          <button
            type="button"
            data-testid="btn-chart-seamap"
            aria-pressed={tileOverlayEnabled}
            onClick={() => {
              const next = !tileOverlayEnabled;
              if (next) evictFailedTiles(tileCacheRef.current);
              setTilesOffline(false);
              setTileOverlayEnabled(next);
            }}
            className={`${CHART_BTN} ${
              tileOverlayEnabled
                ? tileUnavailable
                  ? "bg-amber-400/20 text-amber-200"
                  : "bg-cyan-300/20 text-cyan-100"
                : "bg-white/5 text-slate-400 hover:bg-white/10"
            }`}
          >
            {tileUnavailable ? t("chart.seaMapFallback") : t("chart.seaMap")}
          </button>
          <button
            type="button"
            data-testid="btn-chart-expand"
            aria-label={t(expanded ? "chart.collapse" : "chart.expand")}
            title={t(expanded ? "chart.collapse" : "chart.expand")}
            onClick={() => {
              const next = !expanded;
              setExpanded(next);
              if (next && mode === "training") {
                setTrainingHudCollapsed(true);
              }
            }}
            className={`${CHART_BTN} bg-white/5 text-slate-300 hover:bg-white/10`}
          >
            {expanded ? "⤡" : "⤢"}
          </button>
          <button
            type="button"
            data-testid="btn-chart-hide"
            aria-label={t("chart.hide")}
            title={t("chart.hide")}
            onClick={() => setOpen(false)}
            className={`${CHART_BTN} bg-white/5 text-slate-400 hover:bg-white/10 hover:text-white`}
          >
            ×
          </button>
        </div>
      </header>

      <div ref={canvasWrapRef} className="relative min-h-0 flex-1 overflow-hidden">
        <canvas
          ref={canvasRef}
          data-testid="tactical-chart-canvas"
          style={{ width, height }}
          className="block w-full cursor-crosshair touch-none"
          onClick={handleCanvasClick}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            dragRef.current = {
              active: true,
              moved: false,
              startX: event.clientX,
              startY: event.clientY,
              origPanX: panOffset.x,
              origPanZ: panOffset.z,
            };
          }}
          onPointerMove={(event) => {
            if (!dragRef.current.active) return;
            const dx = event.clientX - dragRef.current.startX;
            const dy = event.clientY - dragRef.current.startY;
            if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
            const cos = Math.cos(-viewport.rotationRad);
            const sin = Math.sin(-viewport.rotationRad);
            const wx = (-dx * cos + dy * sin) / pixelsPerMeter;
            const wz = (-dx * sin - dy * cos) / pixelsPerMeter;
            setPanOffset({
              x: dragRef.current.origPanX + wx,
              z: dragRef.current.origPanZ + wz,
            });
          }}
          onPointerUp={(event) => {
            dragRef.current.active = false;
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
          }}
        />
        {(panOffset.x !== 0 || panOffset.z !== 0) && (
          <button
            type="button"
            data-testid="btn-chart-center"
            onClick={() => setPanOffset({ x: 0, z: 0 })}
            className={`absolute right-2 bottom-2 h-6 cursor-pointer rounded-md border border-white/15 bg-slate-950/85 px-2 text-[10px] font-medium text-cyan-200 hover:text-white ${FOCUS_RING}`}
          >
            {t("chart.resetView")}
          </button>
        )}
        {mode === "replay" && (
          <span className="pointer-events-none absolute top-1.5 left-2 rounded bg-slate-950/70 px-1.5 py-0.5 text-[9px] text-slate-400">
            {t("chart.clickToSeek")}
          </span>
        )}
        {rivalBadge && (
          <div
            data-testid="chart-lead-lag"
            className="pointer-events-none absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/85 px-2.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-100"
          >
            <span className="size-1.5 rounded-full" style={{ backgroundColor: rivalBadge.color }} />
            <span>
              {rivalBadge.deltaMeters >= 0
                ? t("chart.aheadDelta", {
                    meters: Math.abs(rivalBadge.deltaMeters).toFixed(0),
                    sec: Math.abs(rivalBadge.deltaSec).toFixed(1),
                  })
                : t("chart.behindDelta", {
                    meters: Math.abs(rivalBadge.deltaMeters).toFixed(0),
                    sec: Math.abs(rivalBadge.deltaSec).toFixed(1),
                  })}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
