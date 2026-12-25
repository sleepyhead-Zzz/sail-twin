import { useTranslation } from "react-i18next";
import { RAD_TO_DEG, type AppLocale, type SpeedUnit } from "@/contracts";
import type { ManeuverEvent, VoyageSummary } from "@/domain";
import { formatClock, formatDistance, formatDuration, formatSpeed } from "../../format";
import { FOCUS_RING } from "../controls";
import { formatPolarEfficiency } from "../telemetry/TelemetryHud";

export function KpiCard({
  label,
  value,
  testId,
}: {
  label: string;
  value: string;
  testId?: string;
}) {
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

export function VoyageKpiStrip({
  summary,
  speedUnit,
  unitText,
  locale,
}: {
  summary: VoyageSummary;
  speedUnit: SpeedUnit;
  unitText: string;
  locale: AppLocale;
}) {
  const { t } = useTranslation();
  return (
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
  );
}

export function ManeuverList({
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
