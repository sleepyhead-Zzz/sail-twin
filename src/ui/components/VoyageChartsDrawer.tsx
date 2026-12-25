import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RAD_TO_DEG, normalizeLocale, type AppLocale, type SpeedUnit } from "@/contracts";
import {
  computeVoyageAnalytics,
  getVesselProfile,
  type ManeuverEvent,
  type VoyageAnalyticsPoint,
} from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import {
  convertSpeedFromMps,
  formatClock,
  formatDistance,
  formatDuration,
  formatSpeed,
  speedUnitLabel,
} from "../format";
import { PolarDiagram } from "./PolarDiagram";
import { formatPolarEfficiency } from "./TelemetryHud";
import { ViewportPopover, type VirtualRect } from "./ViewportPopover";
import { FOCUS_RING } from "./controls";

export type AnalyticsChannelId = "sog" | "polar" | "vmg" | "heel" | "tws" | "rudder";

interface BaseChannelDef {
  readonly id: AnalyticsChannelId;
  readonly color: string;
  readonly extract: (pt: VoyageAnalyticsPoint, speedUnit: SpeedUnit) => number | null;
  readonly format: (value: number, speedUnit: SpeedUnit, locale: AppLocale) => string;
  readonly formatTick: (value: number) => string;
  readonly zeroLine?: boolean;
}

type ChannelDef =
  | (BaseChannelDef & {
      readonly usesSpeedUnit: true;
      readonly labelKey: "analytics.chSog" | "analytics.chVmg" | "analytics.chTws";
    })
  | (BaseChannelDef & {
      readonly usesSpeedUnit?: false;
      readonly labelKey: "analytics.chPolar" | "analytics.chHeel" | "analytics.chRudder";
    });

const CHANNELS: readonly ChannelDef[] = [
  {
    id: "sog",
    labelKey: "analytics.chSog",
    color: "#22d3ee",
    extract: (p, u) => convertSpeedFromMps(p.sogMps, u),
    format: (v, u, locale) => `${v.toFixed(1)} ${speedUnitLabel(u, locale)}`,
    formatTick: (v) => v.toFixed(1),
    usesSpeedUnit: true,
  },
  {
    id: "polar",
    labelKey: "analytics.chPolar",
    color: "#34d399",
    extract: (p) => p.polarEfficiencyPct,
    format: (v) => `${v.toFixed(1)}%`,
    formatTick: (v) => `${Math.round(v)}%`,
  },
  {
    id: "vmg",
    labelKey: "analytics.chVmg",
    color: "#38bdf8",
    extract: (p, u) => convertSpeedFromMps(p.vmgMps, u),
    format: (v, u, locale) => `${v >= 0 ? "+" : ""}${v.toFixed(1)} ${speedUnitLabel(u, locale)}`,
    formatTick: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(1)}`,
    usesSpeedUnit: true,
    zeroLine: true,
  },
  {
    id: "heel",
    labelKey: "analytics.chHeel",
    color: "#fbbf24",
    extract: (p) => p.rollRad * RAD_TO_DEG,
    format: (v) => `${v.toFixed(1)}°`,
    formatTick: (v) => `${Math.round(v)}°`,
    zeroLine: true,
  },
  {
    id: "tws",
    labelKey: "analytics.chTws",
    color: "#a78bfa",
    extract: (p, u) => convertSpeedFromMps(p.twsMps, u),
    format: (v, u, locale) => `${v.toFixed(1)} ${speedUnitLabel(u, locale)}`,
    formatTick: (v) => v.toFixed(1),
    usesSpeedUnit: true,
  },
  {
    id: "rudder",
    labelKey: "analytics.chRudder",
    color: "#fb7185",
    extract: (p) => p.rudderAngleRad * RAD_TO_DEG,
    format: (v) => `${v.toFixed(1)}°`,
    formatTick: (v) => `${Math.round(v)}°`,
    zeroLine: true,
  },
];

const CHART_W = 540;
const CHART_H = 42;
const PAD_X = 6;
const PAD_Y = 5;
const MAX_POLY_POINTS = 180;

export interface SeriesBounds {
  readonly minVal: number;
  readonly maxVal: number;
  readonly hasValues: boolean;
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
): {
  readonly pathD: string;
  readonly areaD: string;
  readonly minVal: number;
  readonly maxVal: number;
} {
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

function findPointAtTime(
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

function KpiCard({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div
      data-testid={testId}
      className="flex flex-col rounded-lg border border-white/10 bg-white/[0.04] px-2 py-0.5"
    >
      <span className="text-[9px] text-slate-400">{label}</span>
      <span className="font-mono text-[11px] font-medium tabular-nums text-slate-100">{value}</span>
    </div>
  );
}

function ManeuverList({
  maneuvers,
  onSelect,
}: {
  maneuvers: readonly ManeuverEvent[];
  onSelect: (timeSec: number) => void;
}) {
  const { t } = useTranslation();
  if (maneuvers.length === 0) {
    return (
      <div className="grid h-full place-items-center text-xs text-slate-400">
        {t("analytics.noManeuvers")}
      </div>
    );
  }
  return (
    <ul data-testid="analytics-maneuver-list" className="space-y-1 overflow-y-auto pr-1">
      {maneuvers.map((m) => (
        <li key={m.id}>
          <button
            type="button"
            data-testid={`btn-maneuver-${m.id}`}
            onClick={() => onSelect(Math.max(0, m.timestampSec - 2))}
            className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1 text-left text-xs transition-colors hover:border-cyan-300/35 hover:bg-white/[0.07] ${FOCUS_RING}`}
          >
            <div className="flex items-center gap-2">
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                  m.kind === "tack"
                    ? "bg-amber-500/20 text-amber-200"
                    : "bg-sky-500/20 text-sky-200"
                }`}
              >
                {t(m.kind === "tack" ? "analytics.maneuverTack" : "analytics.maneuverGybe")}
              </span>
              <span className="font-mono text-slate-200 tabular-nums">
                {formatClock(m.timestampSec)}
              </span>
              <span className="text-[11px] text-slate-400">
                {t(`side.${m.fromTack}Short`)} → {t(`side.${m.toTack}Short`)}
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
              <span className="text-amber-200">
                {t("analytics.maneuverLoss", { pct: m.speedLossPct.toFixed(1) })}
              </span>
              <span className={m.status === "pending" ? "text-amber-300" : "text-slate-300"}>
                {m.status === "pending" || m.recoverySec === null
                  ? t("analytics.maneuverPending")
                  : t("analytics.maneuverRecovery", { sec: m.recoverySec.toFixed(1) })}
              </span>
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}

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
      color: firstTrack?.color ?? "#f59e0b",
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

  const visibleChannels = CHANNELS.filter((c) => selectedChannels.includes(c.id));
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
          <div className="hidden flex-wrap items-center gap-1.5 lg:flex">
            <KpiCard
              testId="kpi-distance"
              label={t("analytics.kpiDistance")}
              value={formatDistance(summary.distanceM, locale)}
            />
            <KpiCard
              testId="kpi-duration"
              label={t("analytics.kpiDuration")}
              value={formatDuration(summary.durationSec, locale)}
            />
            <KpiCard
              testId="kpi-sog"
              label={t("analytics.kpiAvgSog")}
              value={`${formatSpeed(summary.meanSogMps, speedUnit)} / ${formatSpeed(summary.maxSogMps, speedUnit)} ${unitText}`}
            />
            <KpiCard
              testId="kpi-heel"
              label={t("analytics.kpiMaxHeel")}
              value={`${(summary.maxAbsRollRad * RAD_TO_DEG).toFixed(1)}°`}
            />
            <KpiCard
              testId="kpi-polar"
              label={t("analytics.kpiAvgPolar")}
              value={
                summary.meanPolarEfficiencyPct === null
                  ? t("hud.polarNa")
                  : formatPolarEfficiency(summary.meanPolarEfficiencyPct)
              }
            />
            <KpiCard
              testId="kpi-tacks"
              label={t("analytics.kpiTackSplit")}
              value={`${Math.round(summary.portTackPct)}% / ${Math.round(summary.starboardTackPct)}%`}
            />
          </div>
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
                    {CHANNELS.map((ch) => {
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

                {/* Floating multi-channel crosshair tooltip rendered via ViewportPopover (zero edge clipping) */}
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
                  {visibleChannels.map((ch) => {
                    const extract = (pt: VoyageAnalyticsPoint) => ch.extract(pt, speedUnit);
                    const sharedSogBounds =
                      ch.id === "sog" && primaryComparison
                        ? computeSeriesBounds(
                            [analytics.points, primaryComparison.analytics.points],
                            extract,
                            windowStartSec,
                            windowEndSec,
                          )
                        : undefined;
                    const { pathD, areaD, minVal, maxVal } = buildSeriesPaths(
                      analytics.points,
                      extract,
                      windowStartSec,
                      windowEndSec,
                      sharedSogBounds,
                    );
                    const comparisonPathD =
                      ch.id === "sog" && primaryComparison
                        ? buildSeriesPaths(
                            primaryComparison.analytics.points,
                            extract,
                            windowStartSec,
                            windowEndSec,
                            sharedSogBounds,
                          ).pathD
                        : "";
                    const inspected = hoverPoint ?? findPointAtTime(analytics.points, anchorSec);
                    const inspectedVal = inspected ? extract(inspected) : null;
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
