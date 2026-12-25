import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeLocale } from "@/contracts";
import { computeVoyageAnalytics, getVesselProfile } from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatClock, speedUnitLabel } from "../../format";
import { CHART_PALETTE } from "../../palette";
import { ViewportPopover, type VirtualRect } from "../ViewportPopover";
import { FOCUS_RING } from "../controls";
import { PolarDiagram } from "../polar/PolarDiagram";
import { ManeuverList, VoyageKpiStrip } from "./ManeuverList";
import {
  ANALYTICS_CHANNELS,
  CHART_H,
  CHART_W,
  PAD_X,
  PAD_Y,
  buildChannelSeriesList,
  findPointAtTime,
  type AnalyticsChannelId,
} from "./seriesMath";

export function VoyageChartsDrawer() {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const mode = useAppStore((state) => state.mode);
  const open = useAppStore((state) => state.analyticsDrawerOpen);
  const setOpen = useAppStore((state) => state.setAnalyticsDrawerOpen);
  const activeDataset = useAppStore((state) => state.activeDataset);
  const datasetRegistry = useAppStore((state) => state.datasetRegistry);
  const comparisonTracks = useAppStore((state) => state.comparisonTracks);
  const ghostDatasetId = useAppStore((state) => state.ghostDatasetId);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const seekPlayback = useAppStore((state) => state.seekPlayback);
  const unitText = speedUnitLabel(speedUnit, locale);

  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const vessel = useMemo(() => getVesselProfile(vesselProfileId), [vesselProfileId]);
  const analytics = useMemo(
    () => (activeDataset ? computeVoyageAnalytics(activeDataset, vessel) : null),
    [activeDataset, vessel],
  );
  const primaryComparison = useMemo(() => {
    const firstTrack = comparisonTracks[0];
    const targetId = firstTrack?.datasetId ?? ghostDatasetId;
    if (!targetId || targetId === activeDataset?.meta.id) return null;
    const ds = datasetRegistry.find((d) => d.meta.id === targetId);
    if (!ds || ds.frames.length === 0) return null;
    return {
      datasetId: ds.meta.id,
      label: firstTrack?.label ?? ds.meta.name,
      color: firstTrack?.color ?? CHART_PALETTE.comparisonDefault,
      analytics: computeVoyageAnalytics(ds, vessel),
    };
  }, [comparisonTracks, ghostDatasetId, activeDataset, datasetRegistry, vessel]);

  const [tab, setTab] = useState<"charts" | "maneuvers">("charts");
  const [selectedChannels, setSelectedChannels] = useState<readonly AnalyticsChannelId[]>([
    "sog",
    "polar",
    "heel",
  ]);
  const [zoomFactor, setZoomFactor] = useState(1);
  const [hoverTimeSec, setHoverTimeSec] = useState<number | null>(null);
  const [hoverAnchor, setHoverAnchor] = useState<VirtualRect | null>(null);
  const chartsListRef = useRef<HTMLDivElement>(null);

  const visibleChannels = useMemo(
    () => ANALYTICS_CHANNELS.filter((c) => selectedChannels.includes(c.id)),
    [selectedChannels],
  );

  // Cache full-voyage SVG paths when zoomFactor === 1 so 12Hz playhead ticks do zero path math.
  const fullWindowSeries = useMemo(() => {
    if (!analytics || analytics.summary.empty) return [];
    return buildChannelSeriesList(
      visibleChannels,
      analytics.points,
      primaryComparison?.analytics.points ?? null,
      speedUnit,
      0,
      analytics.summary.durationSec,
    );
  }, [visibleChannels, analytics, primaryComparison, speedUnit]);

  if (!open || mode !== "replay") return null;

  const durationSec = analytics?.summary.durationSec ?? 0;
  const halfWindow = durationSec > 0 ? durationSec / (2 * zoomFactor) : 0;
  const anchorSec = Math.min(durationSec, Math.max(0, frame.timestampSec));
  const windowStartSec =
    zoomFactor <= 1
      ? 0
      : Math.max(0, Math.min(durationSec - 2 * halfWindow, anchorSec - halfWindow));
  const windowEndSec =
    zoomFactor <= 1 ? durationSec : Math.min(durationSec, windowStartSec + 2 * halfWindow);
  const spanSec = Math.max(1e-3, windowEndSec - windowStartSec);

  const channelSeries =
    !analytics || analytics.summary.empty
      ? []
      : zoomFactor <= 1
        ? fullWindowSeries
        : buildChannelSeriesList(
            visibleChannels,
            analytics.points,
            primaryComparison?.analytics.points ?? null,
            speedUnit,
            windowStartSec,
            windowEndSec,
          );

  const hoverPoint =
    hoverTimeSec !== null && analytics ? findPointAtTime(analytics.points, hoverTimeSec) : null;

  function toggleChannel(id: AnalyticsChannelId) {
    setSelectedChannels((current) => {
      if (current.includes(id)) {
        return current.length > 1 ? current.filter((item) => item !== id) : current;
      }
      return [...current, id];
    });
  }

  function cursorX(sec: number): number {
    return PAD_X + ((sec - windowStartSec) / spanSec) * (CHART_W - 2 * PAD_X);
  }

  const summary = analytics?.summary;

  return (
    <section
      data-testid="analytics-drawer"
      aria-label={t("analytics.title")}
      className="glass-surface-2 animate-panel-in pointer-events-auto flex max-h-52 w-full max-w-5xl flex-col overflow-hidden rounded-xl text-slate-100"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-1">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-100">{t("analytics.title")}</span>
          <div className="flex rounded-lg bg-white/5 p-0.5">
            <button
              type="button"
              data-testid="btn-analytics-tab-charts"
              aria-pressed={tab === "charts"}
              onClick={() => setTab("charts")}
              className={`h-5 cursor-pointer rounded-md px-2 text-[10px] font-medium transition-colors ${FOCUS_RING} ${
                tab === "charts" ? "bg-white/15 text-slate-50" : "text-slate-400 hover:text-white"
              }`}
            >
              {t("analytics.tabCharts")}
            </button>
            <button
              type="button"
              data-testid="btn-analytics-tab-maneuvers"
              aria-pressed={tab === "maneuvers"}
              onClick={() => setTab("maneuvers")}
              className={`h-5 cursor-pointer rounded-md px-2 text-[10px] font-medium transition-colors ${FOCUS_RING} ${
                tab === "maneuvers"
                  ? "bg-white/15 text-slate-50"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              {t("analytics.tabManeuvers", { count: analytics?.maneuvers.length ?? 0 })}
            </button>
          </div>
        </div>

        {summary && !summary.empty && (
          <VoyageKpiStrip
            summary={summary}
            speedUnit={speedUnit}
            unitText={unitText}
            locale={locale}
          />
        )}

        <button
          type="button"
          data-testid="btn-close-analytics"
          aria-label={t("analytics.close")}
          onClick={() => setOpen(false)}
          className={`grid size-6 cursor-pointer place-items-center rounded-md text-slate-400 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
        >
          ×
        </button>
      </header>

      {!analytics || analytics.summary.empty ? (
        <div className="grid h-36 place-items-center text-xs text-slate-400">
          {t("analytics.emptyVoyage")}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-3 overflow-hidden px-3 py-1.5">
          <div className="w-48 shrink-0 overflow-y-auto border-r border-white/10 pr-2.5">
            <PolarDiagram
              vessel={vessel}
              frame={frame}
              points={analytics.points}
              {...(primaryComparison
                ? {
                    comparisonPoints: primaryComparison.analytics.points,
                    comparisonColor: primaryComparison.color,
                    comparisonDatasetId: primaryComparison.datasetId,
                    comparisonLabel: primaryComparison.label,
                  }
                : {})}
              compact
            />
          </div>

          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-1">
            {tab === "charts" ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1">
                    {ANALYTICS_CHANNELS.map((ch) => {
                      const active = selectedChannels.includes(ch.id);
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          data-testid={`btn-channel-${ch.id}`}
                          aria-pressed={active}
                          onClick={() => toggleChannel(ch.id)}
                          className={`inline-flex h-5 cursor-pointer items-center gap-1 rounded px-1.5 text-[10px] font-medium transition-colors ${FOCUS_RING} ${
                            active
                              ? "bg-white/15 text-slate-100"
                              : "bg-white/5 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          <span
                            className="size-1.5 rounded-full"
                            style={{ backgroundColor: ch.color }}
                          />
                          {ch.usesSpeedUnit ? t(ch.labelKey, { unit: unitText }) : t(ch.labelKey)}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-1 font-mono text-[10px] text-slate-400">
                    <button
                      type="button"
                      data-testid="btn-analytics-zoom-out"
                      aria-label={t("analytics.zoomOut")}
                      onClick={() => setZoomFactor((z) => Math.max(1, z / 2))}
                      className={`h-5 cursor-pointer rounded bg-white/5 px-1.5 text-slate-300 hover:bg-white/10 ${FOCUS_RING}`}
                    >
                      −
                    </button>
                    <span className="tabular-nums">{zoomFactor}x</span>
                    <button
                      type="button"
                      data-testid="btn-analytics-zoom-in"
                      aria-label={t("analytics.zoomIn")}
                      onClick={() => setZoomFactor((z) => Math.min(8, z * 2))}
                      className={`h-5 cursor-pointer rounded bg-white/5 px-1.5 text-slate-300 hover:bg-white/10 ${FOCUS_RING}`}
                    >
                      +
                    </button>
                    {zoomFactor > 1 && (
                      <button
                        type="button"
                        data-testid="btn-analytics-zoom-reset"
                        onClick={() => setZoomFactor(1)}
                        className={`h-5 cursor-pointer rounded bg-white/5 px-1.5 text-slate-300 hover:bg-white/10 ${FOCUS_RING}`}
                      >
                        {t("analytics.zoomReset")}
                      </button>
                    )}
                  </div>
                </div>

                <ViewportPopover
                  open={hoverPoint !== null && hoverAnchor !== null}
                  virtualRect={hoverAnchor}
                  preferredSide="top"
                  preferredAlign="center"
                  offset={6}
                  padding={8}
                  interactive={false}
                  role="tooltip"
                  data-testid="analytics-hover-tooltip"
                  className="glass-surface-3 flex items-center gap-2 rounded-lg px-2 py-1 font-mono text-[10px] whitespace-nowrap tabular-nums text-slate-100"
                >
                  {hoverPoint && (
                    <>
                      <span className="font-semibold text-cyan-200">
                        {formatClock(hoverPoint.timestampSec)}
                      </span>
                      {visibleChannels.map((ch) => {
                        const val = ch.extract(hoverPoint, speedUnit);
                        return (
                          <span key={ch.id} className="inline-flex items-center gap-1">
                            <span
                              className="size-1.5 rounded-full"
                              style={{ backgroundColor: ch.color }}
                            />
                            <span>
                              {val === null ? t("hud.polarNa") : ch.format(val, speedUnit, locale)}
                            </span>
                          </span>
                        );
                      })}
                    </>
                  )}
                </ViewportPopover>

                <div ref={chartsListRef} className="min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
                  {channelSeries.map(({ channel: ch, primary, comparisonPathD }) => {
                    const { pathD, areaD, minVal, maxVal } = primary;
                    const inspected = hoverPoint ?? findPointAtTime(analytics.points, anchorSec);
                    const inspectedVal = inspected ? ch.extract(inspected, speedUnit) : null;
                    const playX = cursorX(anchorSec);
                    const zeroY =
                      ch.zeroLine && minVal < 0 && maxVal > 0
                        ? CHART_H -
                          PAD_Y -
                          ((0 - minVal) / (maxVal - minVal)) * (CHART_H - 2 * PAD_Y)
                        : null;
                    const gradId = `vela-grad-${ch.id}`;
                    return (
                      <div
                        key={ch.id}
                        data-testid={`series-chart-${ch.id}`}
                        className="grid grid-cols-[5.25rem_2.25rem_1fr_3.75rem] items-center gap-1.5 rounded-lg border border-white/5 bg-white/[0.02] px-2 py-0.5"
                      >
                        <span className="truncate text-[10px] font-medium text-slate-300">
                          {ch.usesSpeedUnit ? t(ch.labelKey, { unit: unitText }) : t(ch.labelKey)}
                        </span>
                        <div className="flex h-9 flex-col justify-between text-right font-mono text-[8px] leading-none tabular-nums text-slate-500">
                          <span>{ch.formatTick(maxVal)}</span>
                          <span>{ch.formatTick(minVal)}</span>
                        </div>
                        <svg
                          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
                          preserveAspectRatio="none"
                          className="h-9 w-full cursor-pointer"
                          onMouseMove={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            const ratio = Math.max(
                              0,
                              Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)),
                            );
                            const anchorTop =
                              chartsListRef.current?.getBoundingClientRect().top ?? rect.top;
                            setHoverAnchor({
                              left: rect.left + ratio * rect.width,
                              top: anchorTop,
                              width: 0,
                              height: 0,
                            });
                            setHoverTimeSec(windowStartSec + ratio * spanSec);
                          }}
                          onMouseLeave={() => {
                            setHoverTimeSec(null);
                            setHoverAnchor(null);
                          }}
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            const ratio = Math.max(
                              0,
                              Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)),
                            );
                            seekPlayback(windowStartSec + ratio * spanSec);
                          }}
                        >
                          <defs>
                            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor={ch.color} stopOpacity="0.28" />
                              <stop offset="100%" stopColor={ch.color} stopOpacity="0.01" />
                            </linearGradient>
                          </defs>
                          {zeroY !== null && (
                            <line
                              x1={PAD_X}
                              x2={CHART_W - PAD_X}
                              y1={zeroY}
                              y2={zeroY}
                              stroke="rgba(255,255,255,0.18)"
                              strokeDasharray="3 3"
                              strokeWidth="1"
                            />
                          )}
                          {areaD && <path d={areaD} fill={`url(#${gradId})`} />}
                          {comparisonPathD && primaryComparison && (
                            <path
                              data-testid="series-comparison-sog"
                              d={comparisonPathD}
                              fill="none"
                              stroke={primaryComparison.color}
                              strokeDasharray="4 3"
                              strokeWidth="1.25"
                              opacity="0.85"
                            />
                          )}
                          {pathD && (
                            <path
                              d={pathD}
                              fill="none"
                              stroke={ch.color}
                              strokeWidth="1.6"
                              strokeLinejoin="round"
                              strokeLinecap="round"
                            />
                          )}
                          <line
                            x1={playX}
                            x2={playX}
                            y1={0}
                            y2={CHART_H}
                            stroke="rgba(248,250,252,0.7)"
                            strokeWidth="1"
                          />
                          {hoverTimeSec !== null && (
                            <line
                              x1={cursorX(hoverTimeSec)}
                              x2={cursorX(hoverTimeSec)}
                              y1={0}
                              y2={CHART_H}
                              stroke="rgba(103,232,249,0.65)"
                              strokeDasharray="2 2"
                              strokeWidth="1"
                            />
                          )}
                        </svg>
                        <span className="text-right font-mono text-[10px] tabular-nums text-slate-200">
                          {inspectedVal === null
                            ? t("hud.polarNa")
                            : ch.format(inspectedVal, speedUnit, locale)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </>
            ) : (
              <ManeuverList maneuvers={analytics.maneuvers} onSelect={(sec) => seekPlayback(sec)} />
            )}
          </div>
        </div>
      )}
    </section>
  );
}
