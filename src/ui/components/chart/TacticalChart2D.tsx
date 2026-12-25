import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeLocale } from "@/contracts";
import { computeVoyageAnalytics, getVesselProfile } from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { FOCUS_RING } from "../controls";
import { renderTacticalChartCanvas } from "./canvasRenderer";
import {
  findNearestTrackTimeSec,
  findPrimaryRival,
  selectChartOverlayDatasets,
  type ChartOrientation,
  type ChartTrackColorMode,
  type ChartViewport,
} from "./projection";
import { clearTileCache, evictFailedTiles, type TileCacheEntry } from "./tileCache";

const MIN_PX_PER_M = 0.25;
const MAX_PX_PER_M = 12;
const DEFAULT_PX_PER_M = 1.6;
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
  const mountedRef = useRef(true);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origPanX: number;
    origPanZ: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, origPanX: 0, origPanZ: 0 });

  useEffect(() => {
    mountedRef.current = true;
    const cache = tileCacheRef.current;
    return () => {
      mountedRef.current = false;
      clearTileCache(cache);
    };
  }, []);

  const width = expanded ? EXPANDED_CANVAS_W : COLLAPSED_CANVAS_W;
  const minH = expanded ? EXPANDED_MIN_H : COLLAPSED_MIN_H;
  const maxH = expanded ? EXPANDED_MAX_H : COLLAPSED_MAX_H;
  const defaultH = expanded ? EXPANDED_DEFAULT_H : COLLAPSED_DEFAULT_H;
  const [measuredAvailH, setMeasuredAvailH] = useState<number | null>(null);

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
      if (stageCol) observer.observe(stageCol);
      else if (canvasWrapRef.current) observer.observe(canvasWrapRef.current);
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

    renderTacticalChartCanvas({
      ctx,
      viewport,
      activeDataset,
      activeCourse,
      analytics,
      overlayDatasets,
      colorMode,
      frame,
      locale,
      mode,
      showLaylines,
      tileOverlayEnabled,
      tilesOffline,
      tileCache: tileCacheRef.current,
      isCancelled: () => !mountedRef.current,
      onTileReady: () => setTileTick((tick) => tick + 1),
      onTileFailed: () => setTilesOffline(true),
      vessel,
    });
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
      className={`glass-surface-2 pointer-events-auto flex min-h-0 max-h-full flex-col overflow-hidden rounded-xl text-slate-100 ${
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
              if (next && mode === "training") setTrainingHudCollapsed(true);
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
            setPanOffset({ x: dragRef.current.origPanX + wx, z: dragRef.current.origPanZ + wz });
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
