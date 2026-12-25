import { useTranslation } from "react-i18next";
import {
  DEFAULT_SEA_STATE,
  TELEMETRY_FIELD_KEYS,
  normalizeLocale,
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
  formatSidedDeg,
  formatSignedDeg,
  formatSpeed,
  formatSpeedWithUnit,
  speedUnitLabel,
} from "../../format";
import { SHARED_UNIT_LABELS } from "../../i18n/sharedLabels";
import { DerivedBadge } from "../DerivedBadge";
import { GlossaryTerm } from "../GlossaryTerm";
import { Sparklines } from "../Sparklines";
import { MobileHudPill, ShowcaseTelemetryHud } from "./CompactHudViews";
import {
  Clinometer,
  CompassRose,
  FieldLabel,
  HudSection,
  HudUnit,
  MobileHudCollapseButton,
  RigReadout,
  SidedAngle,
  WindRow,
} from "./SvgInstruments";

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
  const polarText =
    polar.polarEfficiencyPct === null
      ? t("hud.polarNa")
      : formatPolarEfficiency(polar.polarEfficiencyPct);

  if (mobileCompact && !mobileExpanded) {
    return (
      <MobileHudPill
        frame={frame}
        speedUnit={speedUnit}
        unitLabel={unitLabel}
        magneticVariationRad={magneticVariationRad}
        locale={locale}
        visible={visible}
        onExpand={() => onMobileExpandedChange?.(true)}
      />
    );
  }

  if (viewMode === "showcase") {
    return (
      <ShowcaseTelemetryHud
        frame={frame}
        waveDirRad={seaState.waveDirRad}
        speedUnit={speedUnit}
        unitLabel={unitLabel}
        magneticVariationRad={magneticVariationRad}
        locale={locale}
        visible={visible}
        mobileCompact={mobileCompact}
        onCollapseMobile={() => onMobileExpandedChange?.(false)}
        showDerivedBadge={hasAnyDerivedField(mode, activeDataset)}
        polar={polar}
        polarText={polarText}
        polarToneClass={polarToneClass}
        polarBarClass={polarBarClass}
        polarPctClamped={polarPctClamped}
      />
    );
  }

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
            <MobileHudCollapseButton onClick={() => onMobileExpandedChange?.(false)} />
          )}
        </div>
      </header>

      <HudSection title={t("hud.navigation")}>
        <div className="flex items-center justify-between">
          <dl className="space-y-2">
            <div data-testid="hud-speed">
              <FieldLabel
                label={<GlossaryTerm term="sog">{t("hud.speed")}</GlossaryTerm>}
                field="sogMps"
              />
              <dd className="font-mono text-3xl leading-tight font-medium tabular-nums">
                {formatSpeed(frame.sogMps, speedUnit)}
                <HudUnit>{unitLabel}</HudUnit>
              </dd>
              <dd className="font-mono text-xs tabular-nums text-slate-400">
                {speedUnit === "mps"
                  ? formatSpeedWithUnit(frame.sogMps, "knots", 1, locale)
                  : formatSpeedWithUnit(frame.sogMps, "mps", 2, locale)}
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
              <HudUnit>{unitLabel}</HudUnit>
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
                {polarText}
              </span>
            </dd>
          </div>
        </dl>
      </HudSection>

      <HudSection title={t("hud.attitude")}>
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
      </HudSection>

      <HudSection title={t("hud.wind")}>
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
                <HudUnit>{units.distanceM}</HudUnit>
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
      </HudSection>

      <HudSection title={t("hud.rig")}>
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
      </HudSection>

      <HudSection title={t("hud.trends")}>
        <Sparklines frame={frame} />
      </HudSection>
    </aside>
  );
}
