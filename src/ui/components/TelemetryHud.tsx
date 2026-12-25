import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DEFAULT_SEA_STATE,
  RAD_TO_DEG,
  TELEMETRY_FIELD_KEYS,
  normalizeLocale,
  type AppLocale,
  type AppMode,
  type CanonicalTelemetryFrame,
  type SeaStateParams,
  type SpeedUnit,
  type TelemetryDataset,
  type TelemetryFieldKey,
} from "@/contracts";
import { computePointPolarMetrics, computeVmgMps, getVesselProfile } from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import {
  formatBearingWithRef,
  formatClock,
  formatKnots,
  formatSidedDeg,
  formatSignedDeg,
  formatSpeed,
  formatSpeedWithUnit,
  getCompassCardinals,
  speedUnitLabel,
} from "../format";
import { SHARED_UNIT_LABELS } from "../i18n/sharedLabels";
import { DerivedBadge } from "./DerivedBadge";
import { GlossaryTerm } from "./GlossaryTerm";
import { Sparklines } from "./Sparklines";
import { FOCUS_RING } from "./controls";

const MINUS = "\u2212";
const VMG_SOURCE_FIELDS: readonly TelemetryFieldKey[] = ["vx", "vz", "trueWindDirRad"];

export type VmgDirection = "upwind" | "downwind" | "neutral";

/** Formats %Polar efficiency, returning an em-dash when null (dead calm or no-go zone). */
export function formatPolarEfficiency(polarEfficiencyPct: number | null): string {
  if (polarEfficiencyPct === null || !Number.isFinite(polarEfficiencyPct)) return "—";
  return `${polarEfficiencyPct.toFixed(1)}%`;
}

/** Resolves the sea state displayed by the HUD and CompassRose for the current mode. */
export function resolveDisplayedSeaState(
  mode: AppMode,
  activeDataset: TelemetryDataset | null,
  simSeaState: SeaStateParams,
): SeaStateParams {
  if (mode === "replay") {
    const datasetSeaState = activeDataset?.meta.seaState ?? null;
    if (datasetSeaState !== null) return datasetSeaState;
    if (activeDataset?.meta.source === "builtin") return DEFAULT_SEA_STATE;
  }
  return simSeaState;
}

/** Formats velocity made good along the true wind axis into knots and upwind/downwind direction. */
export function formatVmgReadout(
  frame: Pick<CanonicalTelemetryFrame, "vx" | "vz" | "trueWindDirRad">,
): { readonly knots: string; readonly direction: VmgDirection } {
  const vmgMps = computeVmgMps(frame);
  const knots = formatKnots(Math.abs(vmgMps));
  if (Number(knots) === 0) return { knots, direction: "neutral" };
  return { knots, direction: vmgMps > 0 ? "upwind" : "downwind" };
}

/** Formats velocity made good in the active display speed unit. */
export function formatVmgInUnit(
  frame: Pick<CanonicalTelemetryFrame, "vx" | "vz" | "trueWindDirRad">,
  speedUnit: SpeedUnit,
): { readonly value: string; readonly direction: VmgDirection } {
  const vmgMps = computeVmgMps(frame);
  const value = formatSpeed(Math.abs(vmgMps), speedUnit);
  if (Number(value) === 0) return { value, direction: "neutral" };
  return { value, direction: vmgMps > 0 ? "upwind" : "downwind" };
}

function formatSignedMeters(meters: number): string {
  const magnitude = Math.abs(meters).toFixed(2);
  if (Number(magnitude) === 0) return magnitude;
  return `${meters < 0 ? MINUS : "+"}${magnitude}`;
}

function hasAnyDerivedField(mode: AppMode, dataset: TelemetryDataset | null): boolean {
  if (mode !== "replay" || dataset === null) return false;
  return TELEMETRY_FIELD_KEYS.some((key) => dataset.fieldProvenance[key] === "derived");
}

const COMPASS_TICKS = Array.from({ length: 36 }, (_, i) => i * 10);

const HEEL_LIMIT_DEG = 45;
const HEEL_TICKS = [-45, -30, -15, 0, 15, 30, 45];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-white/10 px-4 py-3">
      <h2 className="mb-2 text-[11px] font-medium text-slate-400">{title}</h2>
      {children}
    </section>
  );
}

function Unit({ children }: { children: ReactNode }) {
  return <span className="ml-1 text-xs text-slate-400">{children}</span>;
}

/** Heading-up card: the bow stays at 12 o'clock, so wind and wave ticks read relative to the boat. */
function CompassRose({
  frame,
  waveDirRad,
  locale,
  compact = false,
}: {
  frame: CanonicalTelemetryFrame;
  waveDirRad: number;
  locale: AppLocale;
  compact?: boolean;
}) {
  const headingDeg = frame.headingRad * RAD_TO_DEG;
  const trueWindDeg = frame.trueWindDirRad * RAD_TO_DEG - headingDeg;
  const apparentWindDeg = frame.apparentWindAngleRad * RAD_TO_DEG;
  const waveDeg = waveDirRad * RAD_TO_DEG - headingDeg;
  const cardinals = getCompassCardinals(locale);
  return (
    <svg
      viewBox="-50 -50 100 100"
      className={compact ? "size-20 shrink-0" : "size-28 shrink-0"}
      aria-hidden="true"
    >
      <circle r="47" className="fill-slate-900/60 stroke-white/15" strokeWidth="1" />
      <g transform={`rotate(${-headingDeg})`}>
        {COMPASS_TICKS.map((deg) => (
          <line
            key={deg}
            y1="-36"
            y2={deg % 30 === 0 ? "-31.5" : "-34"}
            transform={`rotate(${deg})`}
            className={deg % 30 === 0 ? "stroke-slate-300" : "stroke-slate-600"}
            strokeWidth="1"
          />
        ))}
        {cardinals.map(({ label, deg }) => (
          <text
            key={deg}
            y="-21"
            transform={`rotate(${deg})`}
            textAnchor="middle"
            className={deg === 0 ? "fill-slate-50" : "fill-slate-400"}
            fontSize="9"
            fontWeight="600"
          >
            {label}
          </text>
        ))}
      </g>
      <path d="M0 -14 C5 -7 6 2 4.5 12 H-4.5 C-6 2 -5 -7 0 -14 Z" className="fill-emerald-300" />
      <path
        d="M-4.5 -46 H4.5 L0 -37.5 Z"
        transform={`rotate(${trueWindDeg})`}
        className="fill-amber-500"
      />
      <path
        d="M-4.5 -46 H4.5 L0 -37.5 Z"
        transform={`rotate(${apparentWindDeg})`}
        className="fill-sky-400"
      />
      <path
        data-testid="compass-wave-marker"
        d="M-6.5 -43.5 L0 -36.5 L6.5 -43.5"
        transform={`rotate(${waveDeg})`}
        className="fill-none stroke-teal-400"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Seen from astern: the needle is the mast, leaning right when heeled to starboard. */
function Clinometer({ rollRad, compact = false }: { rollRad: number; compact?: boolean }) {
  const needleDeg = Math.max(-HEEL_LIMIT_DEG, Math.min(HEEL_LIMIT_DEG, rollRad * RAD_TO_DEG));
  return (
    <svg
      viewBox="-40 -50 80 54"
      className={compact ? "h-11 w-16 shrink-0" : "h-16 w-24 shrink-0"}
      aria-hidden="true"
    >
      <path
        d="M-32.53 -32.53 A46 46 0 0 1 32.53 -32.53"
        className="fill-none stroke-white/20"
        strokeWidth="1.2"
      />
      {HEEL_TICKS.map((deg) => (
        <line
          key={deg}
          y1="-46"
          y2={deg === 0 ? "-38" : "-41"}
          transform={`rotate(${deg})`}
          className={deg === 0 ? "stroke-slate-200" : "stroke-slate-500"}
          strokeWidth="1"
        />
      ))}
      <g transform={`rotate(${needleDeg})`}>
        <line y2="-37" className="stroke-emerald-300" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M-11 -3 H11 C9 2 5 3.5 0 3.5 C-5 3.5 -9 2 -11 -3 Z" className="fill-emerald-300" />
      </g>
    </svg>
  );
}

/** Magnitude and side of a boat-frame angle, such as 32° P. */
function SidedAngle({ rad, fractionDigits }: { rad: number; fractionDigits?: number }) {
  const { t } = useTranslation();
  const { magnitude, side } = formatSidedDeg(rad, fractionDigits);
  return (
    <>
      {magnitude}°<Unit>{side === "center" ? "" : t(`side.${side}Short`)}</Unit>
    </>
  );
}

/** A small field name with its provenance beside it. */
function FieldLabel({ label, field }: { label: ReactNode; field: TelemetryFieldKey }) {
  return (
    <dt className="flex items-baseline gap-1.5 text-xs text-slate-300">
      {label}
      <DerivedBadge field={field} />
    </dt>
  );
}

function WindRow({
  label,
  swatchClass,
  speedMps,
  speedUnit,
  locale,
  speedField,
  directionField,
  children,
}: {
  label: string;
  swatchClass: string;
  speedMps: number;
  speedUnit: SpeedUnit;
  locale: AppLocale;
  speedField: TelemetryFieldKey;
  directionField: TelemetryFieldKey;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[1fr_auto_4.5rem] items-baseline gap-x-2">
      <dt className="flex items-center gap-2 text-xs text-slate-300">
        <span className={`size-2 rounded-full ${swatchClass}`} />
        {label}
      </dt>
      <dd className="flex flex-col items-end font-mono text-base leading-5">
        <span>
          {formatSpeed(speedMps, speedUnit)}
          <Unit>{speedUnitLabel(speedUnit, locale)}</Unit>
        </span>
        <DerivedBadge field={speedField} />
      </dd>
      <dd className="flex flex-col items-end font-mono text-base leading-5">
        <span>{children}</span>
        <DerivedBadge field={directionField} />
      </dd>
    </div>
  );
}

function RigReadout({
  label,
  angleRad,
  field,
}: {
  label: string;
  angleRad: number;
  field: TelemetryFieldKey;
}) {
  return (
    <div>
      <dt className="text-xs text-slate-300">{label}</dt>
      <dd className="flex flex-col items-start font-mono text-base leading-5 whitespace-nowrap">
        <span>
          <SidedAngle rad={angleRad} />
        </span>
        <DerivedBadge field={field} />
      </dd>
    </div>
  );
}

export interface TelemetryHudProps {
  readonly mobileCompact?: boolean;
  readonly mobileExpanded?: boolean;
  readonly onMobileExpandedChange?: (expanded: boolean) => void;
}

export function TelemetryHud({
  mobileCompact = false,
  mobileExpanded = false,
  onMobileExpandedChange,
}: TelemetryHudProps = {}) {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const units = SHARED_UNIT_LABELS[locale];
  const visible = useAppStore((state) => state.layers.hud);
  const viewMode = useAppStore((state) => state.viewMode);
  const mode = useAppStore((state) => state.mode);
  const activeDataset = useAppStore((state) => state.activeDataset);
  const simSeaState = useAppStore((state) => state.seaState);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const magneticVariationRad = useAppStore((state) => state.magneticVariationRad);
  const seaState = resolveDisplayedSeaState(mode, activeDataset, simSeaState);
  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const heel = formatSidedDeg(frame.rollRad);
  const vmg = formatVmgInUnit(frame, speedUnit);
  const unitLabel = speedUnitLabel(speedUnit, locale);
  const polar = computePointPolarMetrics(frame, getVesselProfile(vesselProfileId));
  const polarPctClamped =
    polar.polarEfficiencyPct === null ? 0 : Math.max(0, Math.min(115, polar.polarEfficiencyPct));
  const polarToneClass =
    polar.polarEfficiencyPct === null
      ? "text-slate-400"
      : polar.polarEfficiencyPct >= 95
        ? "text-emerald-300"
        : polar.polarEfficiencyPct >= 75
          ? "text-cyan-300"
          : "text-amber-300";
  const polarBarClass =
    polar.polarEfficiencyPct === null
      ? "bg-slate-600"
      : polar.polarEfficiencyPct >= 95
        ? "bg-gradient-to-r from-cyan-400 to-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.55)]"
        : polar.polarEfficiencyPct >= 75
          ? "bg-gradient-to-r from-sky-400 to-cyan-300 shadow-[0_0_10px_rgba(34,211,238,0.45)]"
          : "bg-gradient-to-r from-amber-500 to-amber-300";

  const showShowcaseDerivedBadge = hasAnyDerivedField(mode, activeDataset);

  // Mobile collapsed 3-metric top-left pill (SOG / HDG / TWS) — tap to expand full HUD.
  if (mobileCompact && !mobileExpanded) {
    return (
      <button
        type="button"
        data-testid="hud-mobile-pill"
        aria-expanded={false}
        aria-label={t("hud.expandMobile")}
        inert={!visible}
        onClick={() => onMobileExpandedChange?.(true)}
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

  // Showcase (Broadcast) Tier: sleek compact SailGP 4-KPI card with zero `derived` spam.
  if (viewMode === "showcase") {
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
            {showShowcaseDerivedBadge && (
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
            {mobileCompact && (
              <button
                type="button"
                data-testid="btn-collapse-mobile-hud"
                aria-label={t("hud.collapseMobile")}
                onClick={() => onMobileExpandedChange?.(false)}
                className={`grid size-6 cursor-pointer place-items-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
              >
                <svg
                  viewBox="0 0 16 16"
                  className="size-3.5 fill-none stroke-current"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4.5 9.5 8 6l3.5 3.5" />
                </svg>
              </button>
            )}
          </div>
        </header>

        {/* 1. Hero Speed + Heading + Compact Compass Rose */}
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
          <div className="min-w-0 space-y-1.5">
            <div data-testid="hud-speed">
              <div className="text-[11px] text-slate-400">
                <GlossaryTerm term="sog">{t("hud.speed")}</GlossaryTerm>
              </div>
              <div className="font-mono text-3xl leading-tight font-semibold tabular-nums text-white">
                {formatSpeed(frame.sogMps, speedUnit)}
                <Unit>{unitLabel}</Unit>
              </div>
            </div>
            <div data-testid="hud-heading" className="flex items-baseline gap-1.5 text-xs">
              <span className="text-slate-400">{t("hud.heading")}</span>
              <span className="font-mono font-medium tabular-nums text-slate-100">
                {formatBearingWithRef(frame.headingRad, magneticVariationRad, locale)}
              </span>
            </div>
          </div>
          <CompassRose frame={frame} waveDirRad={seaState.waveDirRad} locale={locale} compact />
        </div>

        {/* 2. Wind Speed & Direction */}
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

        {/* 3. Heel Angle with Compact Clinometer Arc */}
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

        {/* 4. Polar Efficiency Glowing Progress Bar */}
        <div data-testid="hud-polar" className="border-t border-white/10 px-3.5 py-2.5">
          <div className="flex items-baseline justify-between gap-2">
            <GlossaryTerm term="polar" className="text-[11px] text-slate-400">
              {t("hud.polarEff")}
            </GlossaryTerm>
            <span
              data-testid="hud-polar-value"
              className={`font-mono text-sm font-semibold tabular-nums ${polarToneClass}`}
            >
              {polar.polarEfficiencyPct === null
                ? t("hud.polarNa")
                : formatPolarEfficiency(polar.polarEfficiencyPct)}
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

  // Pro Workbench Tier: full 20-field telemetry stack with per-field DerivedBadge formulas + Sparklines.
  return (
    <aside
      data-testid="hud-panel"
      data-view-mode="pro"
      aria-label={t("hud.title")}
      inert={!visible}
      className={`glass-surface-2 animate-panel-in pointer-events-auto max-h-full overflow-y-auto rounded-xl text-slate-100 transition-[opacity,translate,visibility] duration-200 ease-out motion-reduce:transition-none ${
        mobileCompact ? "w-[min(18rem,calc(100vw-1.5rem))]" : "w-72"
      } ${visible ? "" : "invisible -translate-x-3 opacity-0"}`}
    >
      <header className="flex items-center justify-between px-4 py-2.5">
        <span className="text-xs font-medium text-slate-300">{t("hud.title")}</span>
        <div className="flex items-center gap-1.5">
          <span data-testid="hud-time" className="font-mono text-xs tabular-nums text-slate-300">
            {formatClock(frame.timestampSec)}
          </span>
          {mobileCompact && (
            <button
              type="button"
              data-testid="btn-collapse-mobile-hud"
              aria-label={t("hud.collapseMobile")}
              onClick={() => onMobileExpandedChange?.(false)}
              className={`grid size-6 cursor-pointer place-items-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
            >
              <svg
                viewBox="0 0 16 16"
                className="size-3.5 fill-none stroke-current"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4.5 9.5 8 6l3.5 3.5" />
              </svg>
            </button>
          )}
        </div>
      </header>

      <Section title={t("hud.navigation")}>
        <div className="flex items-center justify-between">
          <dl className="space-y-2">
            <div data-testid="hud-speed">
              <FieldLabel
                label={<GlossaryTerm term="sog">{t("hud.speed")}</GlossaryTerm>}
                field="sogMps"
              />
              <dd className="font-mono text-3xl leading-tight font-medium tabular-nums">
                {formatSpeed(frame.sogMps, speedUnit)}
                <Unit>{unitLabel}</Unit>
              </dd>
              <dd className="font-mono text-xs tabular-nums text-slate-400">
                {speedUnit === "mps"
                  ? formatSpeedWithUnit(frame.sogMps, "knots", 1, locale)
                  : `${frame.sogMps.toFixed(2)} m/s`}
              </dd>
            </div>
            <div data-testid="hud-heading">
              <FieldLabel label={t("hud.heading")} field="headingRad" />
              <dd className="font-mono text-2xl leading-tight font-medium tabular-nums">
                {formatBearingWithRef(frame.headingRad, magneticVariationRad, locale)}
              </dd>
            </div>
          </dl>
          <CompassRose frame={frame} waveDirRad={seaState.waveDirRad} locale={locale} />
        </div>
        <dl className="mt-2 border-t border-white/5 pt-1.5">
          <div data-testid="hud-vmg" className="flex items-baseline justify-between">
            <dt className="flex items-baseline gap-1.5 text-xs text-slate-300">
              <GlossaryTerm term="vmg">{t("hud.vmg")}</GlossaryTerm>
              <DerivedBadge
                id="vmg"
                fields={VMG_SOURCE_FIELDS}
                formula={t("hud.vmgDerivedFormula")}
              />
            </dt>
            <dd className="font-mono text-sm leading-tight font-medium tabular-nums">
              {vmg.direction !== "neutral" && (
                <span
                  aria-label={t(vmg.direction === "upwind" ? "hud.vmgUpwind" : "hud.vmgDownwind")}
                  className={
                    vmg.direction === "upwind" ? "mr-1 text-emerald-300" : "mr-1 text-sky-300"
                  }
                >
                  {vmg.direction === "upwind" ? "↑" : "↓"}
                </span>
              )}
              {vmg.value}
              <Unit>{unitLabel}</Unit>
            </dd>
          </div>
          <div data-testid="hud-polar" className="mt-1 flex items-baseline justify-between">
            <dt className="flex items-baseline gap-1 text-xs text-slate-300">
              <GlossaryTerm term="polar">{t("hud.polarEff")}</GlossaryTerm>
              <span className="font-mono text-[10px] text-slate-500">{t("hud.polarSubtitle")}</span>
            </dt>
            <dd className="flex items-baseline gap-1.5 font-mono text-sm leading-tight font-medium tabular-nums">
              {polar.targetSpeedMps >= 0.25 && (
                <span className="text-[10px] font-normal text-slate-400">
                  {t("hud.polarTarget", {
                    speed: formatSpeedWithUnit(polar.targetSpeedMps, speedUnit, 1, locale),
                  })}
                </span>
              )}
              <span data-testid="hud-polar-value" className={polarToneClass}>
                {polar.polarEfficiencyPct === null
                  ? t("hud.polarNa")
                  : formatPolarEfficiency(polar.polarEfficiencyPct)}
              </span>
            </dd>
          </div>
        </dl>
      </Section>

      <Section title={t("hud.attitude")}>
        <div className="flex items-center justify-between">
          <dl className="flex gap-5">
            <div data-testid="hud-roll">
              <FieldLabel
                label={<GlossaryTerm term="heel">{t("hud.heel")}</GlossaryTerm>}
                field="rollRad"
              />
              <dd className="font-mono text-xl leading-tight">{heel.magnitude}°</dd>
              <dd className="font-mono text-xs text-slate-400">{t(`side.${heel.side}`)}</dd>
            </div>
            <div data-testid="hud-pitch">
              <FieldLabel label={t("hud.pitch")} field="pitchRad" />
              <dd className="font-mono text-xl leading-tight">
                {formatSignedDeg(frame.pitchRad)}°
              </dd>
            </div>
          </dl>
          <Clinometer rollRad={frame.rollRad} />
        </div>
      </Section>

      <Section title={t("hud.wind")}>
        <dl className="space-y-1.5" data-testid="hud-wind">
          <WindRow
            label={t("hud.trueWind")}
            speedField="trueWindSpeedMps"
            directionField="trueWindDirRad"
            swatchClass="bg-amber-500"
            speedMps={frame.trueWindSpeedMps}
            speedUnit={speedUnit}
            locale={locale}
          >
            {formatBearingWithRef(frame.trueWindDirRad, magneticVariationRad, locale)}
          </WindRow>
          <WindRow
            label={t("hud.apparentWind")}
            speedField="apparentWindSpeedMps"
            directionField="apparentWindAngleRad"
            swatchClass="bg-sky-400"
            speedMps={frame.apparentWindSpeedMps}
            speedUnit={speedUnit}
            locale={locale}
          >
            <SidedAngle rad={frame.apparentWindAngleRad} fractionDigits={0} />
          </WindRow>
          <div
            data-testid="hud-sea"
            className="grid grid-cols-[1fr_auto_4.5rem] items-baseline gap-x-2 border-t border-white/5 pt-1.5"
          >
            <dt className="flex items-center gap-2 text-xs text-slate-300">
              <span className="size-2 rounded-full bg-teal-400" />
              {t("hud.wave")}
            </dt>
            <dd className="flex flex-col items-end font-mono text-base leading-5">
              <span>
                {seaState.waveHeightM.toFixed(2)}
                <Unit>{units.distanceM}</Unit>
              </span>
              <span className="font-mono text-[10px] leading-tight text-slate-400">
                {formatSignedMeters(frame.waveHeightM)} {units.distanceM}
              </span>
              <DerivedBadge field="waveHeightM" />
            </dd>
            <dd className="flex flex-col items-end font-mono text-base leading-5">
              <span>{formatBearingWithRef(seaState.waveDirRad, magneticVariationRad, locale)}</span>
              <span className="font-mono text-[10px] leading-tight text-slate-400">
                {seaState.wavePeriodSec.toFixed(1)} {units.seconds}
              </span>
            </dd>
          </div>
        </dl>
      </Section>

      <Section title={t("hud.rig")}>
        <dl className="grid grid-cols-3 gap-2" data-testid="hud-rig">
          <RigReadout
            label={t("hud.main")}
            field="mainSailAngleRad"
            angleRad={frame.mainSailAngleRad}
          />
          <RigReadout
            label={t("hud.jib")}
            field="jibSailAngleRad"
            angleRad={frame.jibSailAngleRad}
          />
          <RigReadout
            label={t("hud.rudder")}
            field="rudderAngleRad"
            angleRad={frame.rudderAngleRad}
          />
        </dl>
      </Section>

      <Section title={t("hud.trends")}>
        <Sparklines frame={frame} />
      </Section>
    </aside>
  );
}
