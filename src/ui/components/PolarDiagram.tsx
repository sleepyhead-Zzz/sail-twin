import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DEG_TO_RAD,
  KNOTS_TO_MPS,
  MPS_TO_KNOTS,
  RAD_TO_DEG,
  normalizeLocale,
  type CanonicalTelemetryFrame,
  type VesselProfile,
} from "@/contracts";
import {
  computeOptimalVmgAngles,
  computePointPolarMetrics,
  samplePolarSpeedMps,
  type VoyageAnalyticsPoint,
} from "@/domain";
import { useAppStore } from "@/store";
import { formatSpeed, formatSpeedWithUnit, speedUnitLabel } from "../format";
import { resolveDatasetDisplayName } from "../i18n/sharedLabels";
import { GlossaryTerm } from "./GlossaryTerm";
import { formatPolarEfficiency } from "./TelemetryHud";
import { ViewportPopover } from "./ViewportPopover";

const SVG_RADIUS = 84;
const REFERENCE_TWS_KNOTS = [6, 10, 15, 20] as const;
const ANGLE_SPOKES_DEG = [0, 30, 60, 90, 120, 150, 180] as const;
const MAX_SCATTER_POINTS = 220;

export interface PolarSvgPoint {
  readonly x: number;
  readonly y: number;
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

function buildPolarCurvePath(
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

function maxVesselSpeedKnots(vessel: VesselProfile): number {
  let maxMps = 0;
  for (const row of vessel.polar.speedsMps) {
    for (const s of row) {
      if (s > maxMps) maxMps = s;
    }
  }
  const maxKn = Math.ceil((maxMps * MPS_TO_KNOTS) / 2) * 2;
  return Math.max(8, maxKn);
}

function scatterColor(polarEfficiencyPct: number | null): string {
  if (polarEfficiencyPct === null) return "rgba(148, 163, 184, 0.35)";
  if (polarEfficiencyPct >= 95) return "rgba(52, 211, 153, 0.72)";
  if (polarEfficiencyPct >= 75) return "rgba(34, 211, 238, 0.65)";
  return "rgba(251, 191, 36, 0.68)";
}

export function PolarDiagram({
  vessel,
  frame,
  points,
  comparisonPoints,
  comparisonColor = "#f59e0b",
  comparisonLabel,
  comparisonDatasetId,
  compact = false,
}: {
  vessel: VesselProfile;
  frame: CanonicalTelemetryFrame;
  points: readonly VoyageAnalyticsPoint[];
  comparisonPoints?: readonly VoyageAnalyticsPoint[];
  comparisonColor?: string;
  comparisonLabel?: string;
  comparisonDatasetId?: string;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const datasetRegistry = useAppStore((state) => state.datasetRegistry);
  const comparisonTracks = useAppStore((state) => state.comparisonTracks);
  const ghostDatasetId = useAppStore((state) => state.ghostDatasetId);
  const svgContainerRef = useRef<HTMLDivElement>(null);
  const [hoverTwaRad, setHoverTwaRad] = useState<number | null>(null);

  const resolvedComparisonLabel = useMemo(() => {
    if (!comparisonDatasetId && !comparisonLabel) return undefined;
    const matched = comparisonDatasetId
      ? datasetRegistry.find((ds) => ds.meta.id === comparisonDatasetId)
      : comparisonLabel
        ? (() => {
            const trackByLabel = comparisonTracks.find((tr) => tr.label === comparisonLabel);
            if (trackByLabel) {
              return datasetRegistry.find((ds) => ds.meta.id === trackByLabel.datasetId);
            }
            const byName = datasetRegistry.find((ds) => ds.meta.name === comparisonLabel);
            if (byName) return byName;
            if (ghostDatasetId) {
              const ghost = datasetRegistry.find((ds) => ds.meta.id === ghostDatasetId);
              if (ghost && ghost.meta.name === comparisonLabel) return ghost;
            }
            return undefined;
          })()
        : undefined;
    if (matched) {
      return resolveDatasetDisplayName(matched.meta, locale);
    }
    return comparisonLabel;
  }, [
    comparisonDatasetId,
    comparisonLabel,
    comparisonTracks,
    datasetRegistry,
    ghostDatasetId,
    locale,
  ]);

  const maxKn = useMemo(() => maxVesselSpeedKnots(vessel), [vessel]);
  const maxSpeedMps = maxKn * KNOTS_TO_MPS;
  const ringStepKn = maxKn > 12 ? 4 : 3;
  const ringsKn = useMemo(() => {
    const rings: number[] = [];
    for (let kn = ringStepKn; kn <= maxKn; kn += ringStepKn) rings.push(kn);
    return rings;
  }, [maxKn, ringStepKn]);

  const noGoPath = useMemo(() => buildNoGoSectorPath(vessel.noGoRad, SVG_RADIUS), [vessel.noGoRad]);
  const noGoDeg = Math.round(vessel.noGoRad * RAD_TO_DEG);

  const referenceCurves = useMemo(
    () =>
      REFERENCE_TWS_KNOTS.map((kn) => ({
        kn,
        stbd: buildPolarCurvePath(vessel, kn * KNOTS_TO_MPS, maxSpeedMps, 1),
        port: buildPolarCurvePath(vessel, kn * KNOTS_TO_MPS, maxSpeedMps, -1),
      })),
    [vessel, maxSpeedMps],
  );

  const scatter = useMemo(() => {
    if (points.length === 0) return [];
    const stride = Math.max(1, Math.ceil(points.length / MAX_SCATTER_POINTS));
    const sampled: { x: number; y: number; fill: string }[] = [];
    for (let i = 0; i < points.length; i += stride) {
      const p = points[i]!;
      const svgPt = polarPointToSvg(p.twaRad, p.sogMps, maxSpeedMps);
      sampled.push({ x: svgPt.x, y: svgPt.y, fill: scatterColor(p.polarEfficiencyPct) });
    }
    return sampled;
  }, [points, maxSpeedMps]);

  const comparisonScatter = useMemo(() => {
    if (!comparisonPoints || comparisonPoints.length === 0) return [];
    const stride = Math.max(1, Math.ceil(comparisonPoints.length / 160));
    const sampled: { x: number; y: number }[] = [];
    for (let i = 0; i < comparisonPoints.length; i += stride) {
      const p = comparisonPoints[i]!;
      const svgPt = polarPointToSvg(p.twaRad, p.sogMps, maxSpeedMps);
      sampled.push({ x: svgPt.x, y: svgPt.y });
    }
    return sampled;
  }, [comparisonPoints, maxSpeedMps]);

  const metrics = computePointPolarMetrics(frame, vessel);
  const optimal = computeOptimalVmgAngles(vessel, frame.trueWindSpeedMps);
  const hasWind = frame.trueWindSpeedMps >= 0.5;
  const activeStbdCurve = hasWind
    ? buildPolarCurvePath(vessel, frame.trueWindSpeedMps, maxSpeedMps, 1)
    : "";
  const activePortCurve = hasWind
    ? buildPolarCurvePath(vessel, frame.trueWindSpeedMps, maxSpeedMps, -1)
    : "";

  const livePt = polarPointToSvg(metrics.twaRad, frame.sogMps, maxSpeedMps);
  const targetPt = polarPointToSvg(metrics.twaRad, metrics.targetSpeedMps, maxSpeedMps);
  const upStbd = polarPointToSvg(optimal.upwindTwaRad, optimal.upwindTargetSpeedMps, maxSpeedMps);
  const upPort = polarPointToSvg(-optimal.upwindTwaRad, optimal.upwindTargetSpeedMps, maxSpeedMps);
  const downStbd = polarPointToSvg(
    optimal.downwindTwaRad,
    optimal.downwindTargetSpeedMps,
    maxSpeedMps,
  );
  const downPort = polarPointToSvg(
    -optimal.downwindTwaRad,
    optimal.downwindTargetSpeedMps,
    maxSpeedMps,
  );

  const hoverSpeedMps =
    hoverTwaRad !== null && hasWind
      ? samplePolarSpeedMps(vessel, frame.trueWindSpeedMps, hoverTwaRad)
      : null;
  const hoverPt =
    hoverTwaRad !== null && hoverSpeedMps !== null
      ? polarPointToSvg(hoverTwaRad, hoverSpeedMps, maxSpeedMps)
      : null;

  const effText =
    metrics.polarEfficiencyPct === null
      ? t("hud.polarNa")
      : formatPolarEfficiency(metrics.polarEfficiencyPct);

  function handleSvgPointerMove(event: React.MouseEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const nx = ((event.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 212;
    const ny = ((event.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 208;
    const dist = Math.hypot(nx, ny);
    if (dist < 6 || dist > SVG_RADIUS + 14) {
      setHoverTwaRad(null);
      return;
    }
    setHoverTwaRad(Math.atan2(nx, -ny));
  }

  return (
    <div
      data-testid="polar-diagram"
      className={`flex flex-col ${compact ? "gap-0.5" : "gap-1.5"} select-none`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <GlossaryTerm
          term="polar"
          preferredSide="top"
          className={
            compact
              ? "text-[10px] font-medium text-slate-300"
              : "text-[11px] font-medium text-slate-300"
          }
        >
          {t("polar.title")}
        </GlossaryTerm>
        <span
          data-testid="polar-efficiency-badge"
          className={`rounded border px-1.5 py-0 font-mono ${compact ? "text-[10px]" : "py-0.5 text-[11px]"} font-semibold tabular-nums ${
            metrics.polarEfficiencyPct === null
              ? "border-white/10 bg-white/5 text-slate-400"
              : metrics.polarEfficiencyPct >= 95
                ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
                : metrics.polarEfficiencyPct >= 75
                  ? "border-cyan-300/40 bg-cyan-400/15 text-cyan-100"
                  : "border-amber-400/40 bg-amber-500/15 text-amber-100"
          }`}
        >
          {effText}
        </span>
      </div>

      <div ref={svgContainerRef} className="relative">
        <svg
          viewBox="-106 -104 212 208"
          className={compact ? "mx-auto h-[106px] w-[106px]" : "mx-auto h-44 w-44"}
          role="img"
          aria-label={t("polar.title")}
          onMouseMove={handleSvgPointerMove}
          onMouseLeave={() => setHoverTwaRad(null)}
        >
          <circle r={SVG_RADIUS} className="fill-slate-900/75 stroke-white/15" strokeWidth="1" />

          {/* Crimson translucent No-Go Zone sector (±vessel.noGoRad) */}
          <path
            data-testid="polar-nogo-sector"
            d={noGoPath}
            fill="rgba(244, 63, 94, 0.22)"
            stroke="rgba(251, 113, 133, 0.55)"
            strokeWidth="0.9"
            strokeDasharray="3 2"
          />
          <text
            x="0"
            y={-SVG_RADIUS * 0.54}
            textAnchor="middle"
            className="fill-rose-300/90 font-sans font-semibold"
            fontSize="7.5"
          >
            {t("polar.noGoZone")} ±{noGoDeg}°
          </text>

          {ringsKn.map((kn) => {
            const r = (kn / maxKn) * SVG_RADIUS;
            return (
              <g key={kn}>
                <circle
                  r={r}
                  className="fill-none stroke-white/10"
                  strokeWidth="0.75"
                  strokeDasharray="2 3"
                />
                <text x="3" y={-r + 9} className="fill-slate-500 font-mono" fontSize="7.5">
                  {formatSpeed(kn * KNOTS_TO_MPS, speedUnit, 0)}
                  {speedUnitLabel(speedUnit, locale)}
                </text>
              </g>
            );
          })}

          {ANGLE_SPOKES_DEG.map((deg) => {
            const rad = deg * DEG_TO_RAD;
            const x = Math.sin(rad) * SVG_RADIUS;
            const y = -Math.cos(rad) * SVG_RADIUS;
            const lx = Math.sin(rad) * (SVG_RADIUS + 11);
            const ly = -Math.cos(rad) * (SVG_RADIUS + 11);
            return (
              <g key={deg}>
                <line x1="0" y1="0" x2={x} y2={y} className="stroke-white/10" strokeWidth="0.75" />
                {deg > 0 && deg < 180 && (
                  <line
                    x1="0"
                    y1="0"
                    x2={-x}
                    y2={y}
                    className="stroke-white/10"
                    strokeWidth="0.75"
                  />
                )}
                <text
                  x={lx}
                  y={ly + 3}
                  textAnchor="middle"
                  className="fill-slate-400 font-mono"
                  fontSize="7.5"
                >
                  {deg}°
                </text>
                {deg > 0 && deg < 180 && (
                  <text
                    x={-lx}
                    y={ly + 3}
                    textAnchor="middle"
                    className="fill-slate-500 font-mono"
                    fontSize="7.5"
                  >
                    {deg}°
                  </text>
                )}
              </g>
            );
          })}

          {referenceCurves.map(({ kn, stbd, port }) => (
            <g key={kn}>
              <path d={stbd} className="fill-none stroke-slate-500/35" strokeWidth="1" />
              <path d={port} className="fill-none stroke-slate-500/35" strokeWidth="1" />
            </g>
          ))}

          {hasWind && (
            <>
              <path
                d={activeStbdCurve}
                className="fill-none stroke-cyan-300/90"
                strokeWidth="1.75"
              />
              <path
                d={activePortCurve}
                className="fill-none stroke-cyan-300/90"
                strokeWidth="1.75"
              />

              <line
                x1="0"
                y1="0"
                x2={upStbd.x}
                y2={upStbd.y}
                className="stroke-amber-400/55"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <line
                x1="0"
                y1="0"
                x2={upPort.x}
                y2={upPort.y}
                className="stroke-amber-400/55"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <circle cx={upStbd.x} cy={upStbd.y} r="2.5" className="fill-amber-300" />
              <circle cx={upPort.x} cy={upPort.y} r="2.5" className="fill-amber-300" />

              <circle cx={downStbd.x} cy={downStbd.y} r="2.2" className="fill-sky-300" />
              <circle cx={downPort.x} cy={downPort.y} r="2.2" className="fill-sky-300" />
            </>
          )}

          {comparisonScatter.map((pt, index) => (
            <circle
              key={`cmp-${index}`}
              cx={pt.x}
              cy={pt.y}
              r="1.35"
              fill={comparisonColor}
              opacity="0.6"
            />
          ))}

          {scatter.map((pt, index) => (
            <circle key={index} cx={pt.x} cy={pt.y} r="1.4" fill={pt.fill} />
          ))}

          {hasWind && metrics.targetSpeedMps > 0 && (
            <circle
              cx={targetPt.x}
              cy={targetPt.y}
              r="3"
              className="fill-none stroke-cyan-200"
              strokeWidth="1.25"
            />
          )}

          {hoverPt && hoverTwaRad !== null && (
            <g data-testid="polar-hover-marker">
              <line
                x1="0"
                y1="0"
                x2={Math.sin(hoverTwaRad) * SVG_RADIUS}
                y2={-Math.cos(hoverTwaRad) * SVG_RADIUS}
                stroke="rgba(226, 232, 240, 0.35)"
                strokeWidth="0.9"
                strokeDasharray="2 2"
              />
              <circle
                cx={hoverPt.x}
                cy={hoverPt.y}
                r="3.2"
                className="fill-cyan-200 stroke-slate-950"
                strokeWidth="1"
              />
            </g>
          )}

          <line
            x1="0"
            y1="0"
            x2={livePt.x}
            y2={livePt.y}
            className="stroke-emerald-300/75"
            strokeWidth="1.25"
          />
          <circle
            data-testid="polar-live-dot"
            cx={livePt.x}
            cy={livePt.y}
            r="3.8"
            className="fill-emerald-300 stroke-slate-950"
            strokeWidth="1.25"
          />
        </svg>

        <ViewportPopover
          open={hoverTwaRad !== null && hoverSpeedMps !== null}
          anchorRef={svgContainerRef}
          preferredSide="top"
          preferredAlign="center"
          offset={4}
          padding={8}
          interactive={false}
          role="tooltip"
          data-testid="polar-hover-tooltip"
          className="glass-surface-3 rounded-md px-2 py-0.5 font-mono text-[10px] whitespace-nowrap tabular-nums text-cyan-100"
        >
          {hoverTwaRad !== null && hoverSpeedMps !== null
            ? t("polar.hoverReadout", {
                twa: Math.round(Math.abs(hoverTwaRad * RAD_TO_DEG)),
                speed: formatSpeedWithUnit(hoverSpeedMps, speedUnit, 1, locale),
              })
            : null}
        </ViewportPopover>
      </div>

      {/* Compact color legend */}
      <div
        data-testid="polar-legend"
        className={`flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0 ${compact ? "text-[8.5px] leading-tight" : "text-[9px]"} text-slate-400`}
      >
        <span className="inline-flex items-center gap-1">
          <span className="h-0.5 w-2.5 rounded-full bg-cyan-300" />
          {t("polar.legendCurve")}
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-emerald-300" />
          {t("polar.legendScatter")}
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="size-1.5 rounded-full bg-amber-300" />
          {t("polar.legendVmg")}
        </span>
      </div>

      <div
        className={`grid grid-cols-2 gap-x-2 ${compact ? "gap-y-0 text-[9px] leading-tight" : "gap-y-0.5 text-[10px]"} font-mono tabular-nums text-slate-300`}
      >
        <div className="flex justify-between">
          <span className="text-slate-400">{t("polar.target")}</span>
          <span>
            {hasWind
              ? formatSpeedWithUnit(metrics.targetSpeedMps, speedUnit, 1, locale)
              : t("polar.noWind")}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-400">{t("polar.actual")}</span>
          <span>{formatSpeedWithUnit(frame.sogMps, speedUnit, 1, locale)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-amber-300/90">{t("polar.upwindVmg")}</span>
          <span>{Math.round(optimal.upwindTwaRad * RAD_TO_DEG)}°</span>
        </div>
        <div className="flex justify-between">
          <span className="text-sky-300/90">{t("polar.downwindVmg")}</span>
          <span>{Math.round(optimal.downwindTwaRad * RAD_TO_DEG)}°</span>
        </div>
        {resolvedComparisonLabel && (
          <div
            data-testid="polar-comparison-legend"
            className="col-span-2 flex items-center gap-1.5 truncate pt-0.5 text-[10px] text-slate-300"
          >
            <span
              className="size-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: comparisonColor }}
            />
            <span className="truncate">
              {t("polar.comparison")}
              {t("common.colon")}
              {resolvedComparisonLabel}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
