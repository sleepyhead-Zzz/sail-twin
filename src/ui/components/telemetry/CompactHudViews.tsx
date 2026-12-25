import { useTranslation } from "react-i18next";
import type { AppLocale, CanonicalTelemetryFrame, SpeedUnit } from "@/contracts";
import type { PointPolarMetrics } from "@/domain";
import {
  formatBearingWithRef,
  formatClock,
  formatSidedDeg,
  formatSpeed,
  formatSpeedWithUnit,
} from "../../format";
import { GlossaryTerm } from "../GlossaryTerm";
import { FOCUS_RING } from "../controls";
import {
  Clinometer,
  CompassRose,
  HudUnit,
  MobileHudCollapseButton,
  SidedAngle,
} from "./SvgInstruments";

export function MobileHudPill({
  frame,
  speedUnit,
  unitLabel,
  magneticVariationRad,
  locale,
  visible,
  onExpand,
}: {
  frame: CanonicalTelemetryFrame;
  speedUnit: SpeedUnit;
  unitLabel: string;
  magneticVariationRad: number;
  locale: AppLocale;
  visible: boolean;
  onExpand?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-testid="hud-mobile-pill"
      aria-expanded={false}
      aria-label={t("hud.expandMobile")}
      inert={!visible}
      onClick={onExpand}
      className={`glass-surface-1 animate-panel-in pointer-events-auto inline-flex max-w-[calc(100vw-1.5rem)] cursor-pointer items-center gap-2.5 rounded-full px-3 py-1.5 text-left text-slate-100 transition-[opacity,translate,visibility] duration-200 ease-out hover:border-cyan-300/40 motion-reduce:transition-none ${FOCUS_RING} ${
        visible ? "" : "invisible -translate-x-3 opacity-0"
      }`}
    >
      <span className="flex items-baseline gap-1 font-mono text-xs tabular-nums">
        <span className="font-sans text-[10px] text-slate-400">{t("hud.sogShort")}</span>
        <span className="font-semibold text-white">{formatSpeed(frame.sogMps, speedUnit)}</span>
        <span className="text-[10px] text-slate-400">{unitLabel}</span>
      </span>
      <span aria-hidden="true" className="h-3 w-px bg-white/15" />
      <span className="flex items-baseline gap-1 font-mono text-xs tabular-nums">
        <span className="font-sans text-[10px] text-slate-400">{t("hud.hdgShort")}</span>
        <span className="font-medium text-slate-100">
          {formatBearingWithRef(frame.headingRad, magneticVariationRad, locale)}
        </span>
      </span>
      <span aria-hidden="true" className="h-3 w-px bg-white/15" />
      <span className="flex items-baseline gap-1 font-mono text-xs tabular-nums">
        <span className="font-sans text-[10px] text-amber-300/90">{t("hud.twsShort")}</span>
        <span className="font-medium text-slate-100">
          {formatSpeed(frame.trueWindSpeedMps, speedUnit)}
        </span>
        <span className="text-[10px] text-slate-400">{unitLabel}</span>
      </span>
      <svg
        viewBox="0 0 16 16"
        className="size-3.5 shrink-0 fill-none stroke-cyan-300"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4.5 6.5 8 10l3.5-3.5" />
      </svg>
    </button>
  );
}

export function ShowcaseTelemetryHud({
  frame,
  waveDirRad,
  speedUnit,
  unitLabel,
  magneticVariationRad,
  locale,
  visible,
  mobileCompact,
  onCollapseMobile,
  showDerivedBadge,
  polar,
  polarText,
  polarToneClass,
  polarBarClass,
  polarPctClamped,
}: {
  frame: CanonicalTelemetryFrame;
  waveDirRad: number;
  speedUnit: SpeedUnit;
  unitLabel: string;
  magneticVariationRad: number;
  locale: AppLocale;
  visible: boolean;
  mobileCompact: boolean;
  onCollapseMobile?: () => void;
  showDerivedBadge: boolean;
  polar: PointPolarMetrics;
  polarText: string;
  polarToneClass: string;
  polarBarClass: string;
  polarPctClamped: number;
}) {
  const { t } = useTranslation();
  const heel = formatSidedDeg(frame.rollRad);

  return (
    <aside
      data-testid="hud-panel"
      data-view-mode="showcase"
      aria-label={t("hud.title")}
      inert={!visible}
      className={`glass-surface-1 animate-panel-in pointer-events-auto max-h-full overflow-y-auto rounded-2xl text-slate-100 transition-[opacity,translate,visibility] duration-200 ease-out motion-reduce:transition-none ${
        mobileCompact ? "w-[min(17.5rem,calc(100vw-1.5rem))]" : "w-64"
      } ${visible ? "" : "invisible -translate-x-3 opacity-0"}`}
    >
      <header className="flex items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-semibold tracking-wide text-slate-200">
            {t("hud.title")}
          </span>
          {showDerivedBadge && (
            <span
              data-testid="hud-derived-summary"
              title={t("hud.derivedSummaryHint")}
              className="rounded border border-white/15 bg-white/5 px-1.5 py-0.5 text-[9px] font-medium text-slate-300"
            >
              {t("hud.derivedSummary")}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <span
            data-testid="hud-time"
            className="font-mono text-[11px] tabular-nums text-slate-400"
          >
            {formatClock(frame.timestampSec)}
          </span>
          {mobileCompact && <MobileHudCollapseButton onClick={onCollapseMobile} />}
        </div>
      </header>

      <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
        <div className="min-w-0 space-y-1.5">
          <div data-testid="hud-speed">
            <div className="text-[11px] text-slate-400">
              <GlossaryTerm term="sog">{t("hud.speed")}</GlossaryTerm>
            </div>
            <div className="font-mono text-3xl leading-tight font-semibold tabular-nums text-white">
              {formatSpeed(frame.sogMps, speedUnit)}
              <HudUnit>{unitLabel}</HudUnit>
            </div>
          </div>
          <div data-testid="hud-heading" className="flex items-baseline gap-1.5 text-xs">
            <span className="text-slate-400">{t("hud.heading")}</span>
            <span className="font-mono font-medium tabular-nums text-slate-100">
              {formatBearingWithRef(frame.headingRad, magneticVariationRad, locale)}
            </span>
          </div>
        </div>
        <CompassRose frame={frame} waveDirRad={waveDirRad} locale={locale} compact />
      </div>

      <div data-testid="hud-wind" className="border-t border-white/10 px-3.5 py-2 text-xs">
        <div className="mb-1 text-[11px] text-slate-400">
          <GlossaryTerm term="wind">{t("hud.windShort")}</GlossaryTerm>
        </div>
        <div className="grid grid-cols-2 gap-2 font-mono tabular-nums">
          <div className="rounded-lg bg-white/[0.04] px-2 py-1">
            <div className="flex items-center gap-1 font-sans text-[10px] text-amber-300/90">
              <span className="size-1.5 rounded-full bg-amber-400" />
              {t("hud.trueWind")}
            </div>
            <div className="text-sm font-medium text-slate-100">
              {formatSpeed(frame.trueWindSpeedMps, speedUnit)}
              <span className="ml-0.5 text-[10px] text-slate-400">{unitLabel}</span>
            </div>
            <div className="text-[10px] text-slate-400">
              {formatBearingWithRef(frame.trueWindDirRad, magneticVariationRad, locale)}
            </div>
          </div>
          <div className="rounded-lg bg-white/[0.04] px-2 py-1">
            <div className="flex items-center gap-1 font-sans text-[10px] text-sky-300/90">
              <span className="size-1.5 rounded-full bg-sky-400" />
              {t("hud.apparentWind")}
            </div>
            <div className="text-sm font-medium text-slate-100">
              {formatSpeed(frame.apparentWindSpeedMps, speedUnit)}
              <span className="ml-0.5 text-[10px] text-slate-400">{unitLabel}</span>
            </div>
            <div className="text-[10px] text-slate-400">
              <SidedAngle rad={frame.apparentWindAngleRad} fractionDigits={0} />
            </div>
          </div>
        </div>
      </div>

      <div
        data-testid="hud-roll"
        className="flex items-center justify-between border-t border-white/10 px-3.5 py-2"
      >
        <div>
          <div className="text-[11px] text-slate-400">
            <GlossaryTerm term="heel">{t("hud.heel")}</GlossaryTerm>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="font-mono text-xl font-medium tabular-nums text-slate-50">
              {heel.magnitude}°
            </span>
            <span className="font-mono text-[11px] text-slate-400">{t(`side.${heel.side}`)}</span>
          </div>
        </div>
        <Clinometer rollRad={frame.rollRad} compact />
      </div>

      <div data-testid="hud-polar" className="border-t border-white/10 px-3.5 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <GlossaryTerm term="polar" className="text-[11px] text-slate-400">
            {t("hud.polarEff")}
          </GlossaryTerm>
          <span
            data-testid="hud-polar-value"
            className={`font-mono text-sm font-semibold tabular-nums ${polarToneClass}`}
          >
            {polarText}
          </span>
        </div>
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full transition-all duration-300 ${polarBarClass}`}
            style={{ width: `${Math.min(100, polarPctClamped)}%` }}
          />
        </div>
        {polar.targetSpeedMps >= 0.25 && (
          <div className="mt-1 flex justify-end font-mono text-[10px] tabular-nums text-slate-400">
            {t("hud.polarTarget", {
              speed: formatSpeedWithUnit(polar.targetSpeedMps, speedUnit, 1, locale),
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
