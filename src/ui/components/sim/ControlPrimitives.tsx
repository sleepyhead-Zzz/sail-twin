import type { CSSProperties, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  type AppLocale,
  type AutopilotMode,
  type AutopilotState,
  type ReefLevel,
  type VesselProfileId,
} from "@/contracts";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatBearingWithRef, formatSidedDeg } from "../../format";
import { MAX_RUDDER_DEG, applyManualRudder, clampRad } from "../../helmControls";
import { FOCUS_RING } from "../controls";

export const SECONDARY_BUTTON = `cursor-pointer rounded-lg bg-white/5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`;

export const VESSEL_PROFILES: readonly {
  readonly id: VesselProfileId;
  readonly lengthLabel: string;
  readonly labelKey: "sim.vesselTrainer" | "sim.vesselRacer" | "sim.vesselCruiser";
  readonly titleKey: "sim.vesselTrainerTitle" | "sim.vesselRacerTitle" | "sim.vesselCruiserTitle";
}[] = [
  {
    id: "trainer-7m",
    lengthLabel: "7m",
    labelKey: "sim.vesselTrainer",
    titleKey: "sim.vesselTrainerTitle",
  },
  {
    id: "racer-11m",
    lengthLabel: "11m",
    labelKey: "sim.vesselRacer",
    titleKey: "sim.vesselRacerTitle",
  },
  {
    id: "cruiser-13m",
    lengthLabel: "13m",
    labelKey: "sim.vesselCruiser",
    titleKey: "sim.vesselCruiserTitle",
  },
];

export const REEF_LEVELS: readonly {
  readonly value: ReefLevel;
  readonly labelKey: "sim.reefFull" | "sim.reef1" | "sim.reef2";
}[] = [
  { value: 0, labelKey: "sim.reefFull" },
  { value: 1, labelKey: "sim.reef1" },
  { value: 2, labelKey: "sim.reef2" },
];

export const PRESET_KEYS = {
  calm: { label: "sim.presetCalm", title: "sim.presetCalmTitle" },
  moderate: { label: "sim.presetModerate", title: "sim.presetModerateTitle" },
  fresh: { label: "sim.presetFresh", title: "sim.presetFreshTitle" },
  storm: { label: "sim.presetStorm", title: "sim.presetStormTitle" },
} as const;

export const AUTOPILOT_MODES: readonly AutopilotMode[] = ["off", "heading", "awa"];
export const AUTOPILOT_KEYS = {
  off: "sim.apOff",
  heading: "sim.apHeading",
  awa: "sim.apAwa",
} as const;
export const AP_NUDGE_STEPS = [-5, -1, 1, 5] as const;

/** Fills between two positions, so signed values can grow out of the middle of the track. */
function trackFill(fromPct: number, toPct: number): CSSProperties {
  const dim = "rgb(255 255 255 / 0.16)";
  return {
    "--track": `linear-gradient(to right, ${dim} ${fromPct}%, #67e8f9 ${fromPct}%, #67e8f9 ${toPct}%, ${dim} ${toPct}%)`,
  } as CSSProperties;
}

export function SliderRow({
  label,
  testId,
  value,
  min,
  max,
  step,
  valueText,
  fillFrom,
  onChange,
  children,
}: {
  label: string;
  testId: string;
  value: number;
  min: number;
  max: number;
  step: number;
  valueText: string;
  /** Value the fill starts from; omitted for bearings, where a filled length means nothing. */
  fillFrom?: number;
  onChange: (value: number) => void;
  children?: ReactNode;
}) {
  const toPct = (at: number) => Math.max(0, Math.min(100, ((at - min) / (max - min)) * 100));
  const origin = toPct(fillFrom ?? value);
  const current = toPct(value);
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-xs text-slate-300">{label}</span>
        <span className="font-mono text-xs text-slate-50">{valueText}</span>
      </div>
      <input
        type="range"
        data-testid={testId}
        aria-label={label}
        aria-valuetext={valueText}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
        // The keyboard helm ignores keys aimed at inputs, so a finished drag gives focus back.
        onPointerUp={(event) => event.currentTarget.blur()}
        className="timeline-range block w-full"
        style={trackFill(Math.min(origin, current), Math.max(origin, current))}
      />
      {children}
    </div>
  );
}

/** A slider in degrees around a centered zero, bound to a value in radians. */
export function AngleSlider({
  label,
  testId,
  angleRad,
  limitDeg,
  onChange,
  children,
}: {
  label: string;
  testId: string;
  angleRad: number;
  limitDeg: number;
  onChange: (angleRad: number) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { magnitude, side } = formatSidedDeg(angleRad, 0);
  return (
    <SliderRow
      label={label}
      testId={testId}
      value={Math.round(angleRad * RAD_TO_DEG)}
      min={-limitDeg}
      max={limitDeg}
      step={1}
      fillFrom={0}
      valueText={side === "center" ? `${magnitude}°` : `${magnitude}° ${t(`side.${side}Short`)}`}
      onChange={(deg) => onChange(deg * DEG_TO_RAD)}
    >
      {children}
    </SliderRow>
  );
}

export function ToggleSwitch({
  label,
  testId,
  checked,
  onToggle,
}: {
  label: string;
  testId: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-testid={testId}
      onClick={onToggle}
      className={`flex h-6 w-full cursor-pointer items-center justify-between rounded-md text-xs text-slate-300 ${FOCUS_RING}`}
    >
      {label}
      <span
        className={`flex h-4.5 w-8 rounded-full p-0.5 transition-colors ${
          checked ? "bg-cyan-300" : "bg-white/20"
        }`}
      >
        <span
          className={`size-3.5 rounded-full transition-[translate,background-color] motion-reduce:transition-none ${
            checked ? "translate-x-3.5 bg-slate-950" : "bg-slate-100"
          }`}
        />
      </span>
    </button>
  );
}

export function AutopilotTargetReadout({
  autopilot,
  magVarRad,
  locale,
}: {
  autopilot: AutopilotState;
  magVarRad: number;
  locale: AppLocale;
}) {
  const { t } = useTranslation();
  if (autopilot.mode === "heading") {
    return (
      <span data-testid="ap-target-readout" className="font-mono text-xs text-cyan-200">
        {formatBearingWithRef(autopilot.targetRad, magVarRad, locale)}
      </span>
    );
  }
  const { magnitude, side } = formatSidedDeg(autopilot.targetRad, 0);
  return (
    <span data-testid="ap-target-readout" className="font-mono text-xs text-cyan-200">
      {side === "center" ? `${magnitude}°` : `${magnitude}° ${t(`side.${side}Short`)}`}
    </span>
  );
}

/** Isolated rudder slider so 12Hz autopilot telemetry tracking never re-renders the rest of the panel. */
export function RudderControl({ autopilotEngaged }: { autopilotEngaged: boolean }) {
  const { t } = useTranslation();
  const manualRudderRad = useAppStore((state) => state.controls.rudderAngleRad);
  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const angleRad = autopilotEngaged
    ? clampRad(frame.rudderAngleRad, MAX_RUDDER_DEG)
    : manualRudderRad;
  return (
    <AngleSlider
      label={t("sim.rudder")}
      testId="slider-rudder"
      angleRad={angleRad}
      limitDeg={MAX_RUDDER_DEG}
      onChange={applyManualRudder}
    >
      <div className="flex items-center justify-between">
        <span className="font-mono text-[11px] text-slate-400">{t("sim.helmKeys")}</span>
        <button
          type="button"
          data-testid="btn-rudder-center"
          onClick={() => applyManualRudder(0)}
          className={`h-6 px-2.5 ${SECONDARY_BUTTON}`}
        >
          {t("sim.center")}
        </button>
      </div>
    </AngleSlider>
  );
}
