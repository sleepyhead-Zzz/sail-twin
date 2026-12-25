import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEG_TO_RAD, MPS_TO_KNOTS, type CanonicalTelemetryFrame, type GeoCoord } from "@/contracts";
import {
  computeLaylines,
  computeOptimalVmgAngles,
  computeVoyageAnalytics,
  createGeoProjector,
  getVesselProfile,
  type VoyageAnalyticsPoint,
} from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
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

const CHART_BTN = `h-6 cursor-pointer rounded-md px-1.5 text-[10px] font-medium transition-colors ${FOCUS_RING}`;

function drawBoatGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, headingRad: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(headingRad);
  ctx.beginPath();
  ctx.moveTo(0, -10);
  ctx.quadraticCurveTo(5.5, -3, 4.5, 8);
  ctx.lineTo(-4.5, 8);
  ctx.quadraticCurveTo(-5.5, -3, 0, -10);
  ctx.closePath();
  ctx.fillStyle = "#34d399";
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
  ctx.fillText("N", 0, -6.5);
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
  const { t } = useTranslation();
  const open = useAppStore((state) => state.tacticalChartOpen);
  const expanded = useAppStore((state) => state.tacticalChartExpanded);
  const setOpen = useAppStore((state) => state.setTacticalChartOpen);
  const setExpanded = useAppStore((state) => state.setTacticalChartExpanded);
  const tileOverlayEnabled = useAppStore((state) => state.chartTileOverlayEnabled);
  const setTileOverlayEnabled = useAppStore((state) => state.setChartTileOverlayEnabled);
  const mode = useAppStore((state) => state.mode);
  const activeDataset = useAppStore((state) => state.activeDataset);
  const activeCourse = useAppStore((state) => state.activeCourse);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const seekPlayback = useAppStore((state) => state.seekPlayback);

  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const vessel = useMemo(() => getVesselProfile(vesselProfileId), [vesselProfileId]);
  const analytics = useMemo(
    () => (activeDataset ? computeVoyageAnalytics(activeDataset, vessel) : null),
    [activeDataset, vessel],
  );

  const [orientation, setOrientation] = useState<ChartOrientation>("north-up");
  const [colorMode, setColorMode] = useState<ChartTrackColorMode>("sog");
  const [showLaylines, setShowLaylines] = useState(true);
  const [pixelsPerMeter, setPixelsPerMeter] = useState(DEFAULT_PX_PER_M);
  const [panOffset, setPanOffset] = useState<{ x: number; z: number }>({ x: 0, z: 0 });
  const [tilesOffline, setTilesOffline] = useState(false);
  const [tileTick, setTileTick] = useState(0);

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

  const width = expanded ? 430 : 272;
  const height = expanded ? 320 : 196;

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

    // Course marks.
    for (const mark of activeCourse.marks) {
      const mp = worldToChartCanvas(mark.anchorX, mark.anchorZ, viewport);
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = mark.color ?? "#f97316";
      ctx.strokeStyle = "#020617";
      ctx.lineWidth = 1.5;
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "rgba(226, 232, 240, 0.9)";
      ctx.font = "500 9px ui-sans-serif, system-ui, sans-serif";
      ctx.fillText(mark.label, mp.x + 7, mp.y + 3);
    }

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
    drawWindCompassArrow(ctx, width, frame.trueWindDirRad, viewport.rotationRad);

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
    ctx.fillText(`${barM} m`, bx + 2, by - 6);
  }, [
    open,
    width,
    height,
    viewport,
    activeDataset,
    activeCourse,
    analytics,
    colorMode,
    frame,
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
      data-testid="tactical-chart-panel"
      data-expanded={expanded ? "true" : "false"}
      aria-label={t("chart.title")}
      className="pointer-events-auto flex flex-col overflow-hidden rounded-xl border border-white/10 bg-slate-950/78 text-slate-100 shadow-2xl backdrop-blur-md"
    >
      <header className="flex items-center justify-between gap-1.5 border-b border-white/10 px-2.5 py-1.5">
        <span className="text-[11px] font-medium text-slate-200">{t("chart.title")}</span>
        <div className="flex items-center gap-1">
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
            onClick={() => setExpanded(!expanded)}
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

      <div className="relative">
        <canvas
          ref={canvasRef}
          data-testid="tactical-chart-canvas"
          style={{ width, height }}
          className="block cursor-crosshair touch-none"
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
      </div>
    </section>
  );
}
