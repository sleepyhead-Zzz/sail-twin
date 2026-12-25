import { useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DEG_TO_RAD,
  RAD_TO_DEG,
  SEA_STATE_PRESETS,
  type AutopilotMode,
  type AutopilotState,
  type ReefLevel,
  type SeaStateParams,
  type SeaStatePresetId,
  type VesselProfileId,
  type WeatherPresetId,
  type WindParams,
} from "@/contracts";
import { deriveSeaStateFromWind, normalizeAngle2Pi } from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatBearingWithRef, formatSidedDeg, formatSpeedWithUnit } from "../format";
import { resetSimulation } from "../recording";
import { trainingController } from "../trainingController";
import { FOCUS_RING, SegmentedControl } from "./controls";

const WEATHER_PRESET_IDS: readonly WeatherPresetId[] = ["midday", "golden", "squall", "dusk"];

const MAX_RUDDER_DEG = 35;
const MAX_MAIN_DEG = 80;
const MAX_JIB_DEG = 75;
const DEFAULT_ACTIVE_GUST_MPS = 2.0;
const DEFAULT_ACTIVE_SHIFT_RAD = 12 * DEG_TO_RAD;

const VESSEL_PROFILES: readonly {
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

const REEF_LEVELS: readonly {
  readonly value: ReefLevel;
  readonly labelKey: "sim.reefFull" | "sim.reef1" | "sim.reef2";
}[] = [
  { value: 0, labelKey: "sim.reefFull" },
  { value: 1, labelKey: "sim.reef1" },
  { value: 2, labelKey: "sim.reef2" },
];

const SEA_PRESET_IDS: readonly SeaStatePresetId[] = ["calm", "moderate", "fresh", "storm"];
const PRESET_KEYS = {
  calm: { label: "sim.presetCalm", title: "sim.presetCalmTitle" },
  moderate: { label: "sim.presetModerate", title: "sim.presetModerateTitle" },
  fresh: { label: "sim.presetFresh", title: "sim.presetFreshTitle" },
  storm: { label: "sim.presetStorm", title: "sim.presetStormTitle" },
} as const;

const AUTOPILOT_MODES: readonly AutopilotMode[] = ["off", "heading", "awa"];
const AUTOPILOT_KEYS = {
  off: "sim.apOff",
  heading: "sim.apHeading",
  awa: "sim.apAwa",
} as const;
const AP_NUDGE_STEPS = [-5, -1, 1, 5] as const;

function clampRad(rad: number, limitDeg: number): number {
  const limitRad = limitDeg * DEG_TO_RAD;
  return Math.max(-limitRad, Math.min(limitRad, rad));
}

function bearingSliderDeg(rad: number): number {
  return Math.round(normalizeAngle2Pi(rad) * RAD_TO_DEG) % 360;
}

/** Returns the preset id whose wind speed, wave height and period match the current state closely. */
export function findActiveSeaPreset(
  wind: WindParams,
  seaState: SeaStateParams,
): SeaStatePresetId | null {
  for (const id of SEA_PRESET_IDS) {
    const preset = SEA_STATE_PRESETS[id];
    if (
      Math.abs(wind.trueWindSpeedMps - preset.trueWindSpeedMps) <= 0.25 &&
      Math.abs(seaState.waveHeightM - preset.waveHeightM) <= 0.1 &&
      Math.abs(seaState.wavePeriodSec - preset.wavePeriodSec) <= 0.2
    ) {
      return id;
    }
  }
  return null;
}

/** Applies a curated sea-state preset while keeping the current wind bearing and syncing wave direction. */
export function applySeaStatePreset(presetId: SeaStatePresetId): void {
  const { wind, setWind, setSeaState } = useAppStore.getState();
  const preset = SEA_STATE_PRESETS[presetId];
  setWind({ trueWindSpeedMps: preset.trueWindSpeedMps });
  setSeaState({
    waveHeightM: preset.waveHeightM,
    wavePeriodSec: preset.wavePeriodSec,
    waveDirRad: normalizeAngle2Pi(wind.trueWindDirRad),
  });
}

/**
 * Updates wind parameters and, when wind-wave coupling is active, keeps sea state in sync.
 * Speed changes re-derive height, period and direction; bearing-only changes rotate waveDirRad
 * without overwriting curated preset height/period.
 */
export function updateWindWithCoupling(patch: Partial<WindParams>): void {
  const { wind, windWaveCoupled, setWind, setSeaState } = useAppStore.getState();
  const nextWind: WindParams = { ...wind, ...patch };
  setWind(patch);
  if (!windWaveCoupled) return;
  if (patch.trueWindSpeedMps !== undefined) {
    setSeaState(deriveSeaStateFromWind(nextWind));
  } else if (patch.trueWindDirRad !== undefined) {
    setSeaState({ waveDirRad: normalizeAngle2Pi(nextWind.trueWindDirRad) });
  }
}

/** Toggles wind-wave coupling; enabling immediately derives sea state from the current wind. */
export function setWindWaveCoupledWithSync(coupled: boolean): void {
  const { wind, setWindWaveCoupled, setSeaState } = useAppStore.getState();
  setWindWaveCoupled(coupled);
  if (coupled) {
    setSeaState(deriveSeaStateFromWind(wind));
  }
}

/** Enables or disables deterministic wind gusts and oscillating shifts in the store. */
export function toggleWindVariation(enabled: boolean): void {
  const { windVariation, setWindVariation } = useAppStore.getState();
  if (!enabled) {
    setWindVariation({ gustAmplitudeMps: 0, shiftAmplitudeRad: 0 });
    return;
  }
  if (windVariation.gustAmplitudeMps === 0 && windVariation.shiftAmplitudeRad === 0) {
    setWindVariation({
      gustAmplitudeMps: DEFAULT_ACTIVE_GUST_MPS,
      shiftAmplitudeRad: DEFAULT_ACTIVE_SHIFT_RAD,
    });
  }
}

/**
 * Switches autopilot mode, locking the live heading or apparent wind angle on engagement
 * and syncing the live rudder angle back into manual controls on disengage.
 */
export function selectAutopilotMode(mode: AutopilotMode): void {
  const { autopilot, setAutopilot, setControls } = useAppStore.getState();
  if (mode === autopilot.mode) return;
  if (mode === "off") {
    if (telemetryChannel.size > 0) {
      setControls({
        rudderAngleRad: clampRad(telemetryChannel.getLiveFrame().rudderAngleRad, MAX_RUDDER_DEG),
      });
    }
    setAutopilot({ mode: "off" });
    return;
  }
  const live = telemetryChannel.getLiveFrame();
  const targetRad =
    mode === "heading"
      ? normalizeAngle2Pi(live.headingRad)
      : Math.max(-Math.PI, Math.min(Math.PI, live.apparentWindAngleRad));
  setAutopilot({ mode, targetRad });
}

/** Nudges an autopilot target angle, wrapping heading into [0, 2π) and clamping AWA to [-π, π]. */
export function nudgeAutopilotTarget(
  mode: AutopilotMode,
  targetRad: number,
  deltaDeg: number,
): number {
  const next = targetRad + deltaDeg * DEG_TO_RAD;
  if (mode === "heading") return normalizeAngle2Pi(next);
  if (mode === "awa") return Math.max(-Math.PI, Math.min(Math.PI, next));
  return targetRad;
}

/** Applies a degree nudge to the active autopilot target in the store. */
export function nudgeAutopilot(deltaDeg: number): void {
  const { autopilot, setAutopilot } = useAppStore.getState();
  if (autopilot.mode === "off") return;
  setAutopilot({ targetRad: nudgeAutopilotTarget(autopilot.mode, autopilot.targetRad, deltaDeg) });
}

/** Takes manual rudder control, immediately disengaging any active autopilot mode. */
export function applyManualRudder(rudderAngleRad: number): void {
  const { autopilot, setAutopilot, setControls } = useAppStore.getState();
  if (autopilot.mode !== "off") setAutopilot({ mode: "off" });
  setControls({ rudderAngleRad });
}

/** Fills between two positions, so signed values can grow out of the middle of the track. */
function trackFill(fromPct: number, toPct: number): CSSProperties {
  const dim = "rgb(255 255 255 / 0.16)";
  return {
    "--track": `linear-gradient(to right, ${dim} ${fromPct}%, #67e8f9 ${fromPct}%, #67e8f9 ${toPct}%, ${dim} ${toPct}%)`,
  } as CSSProperties;
}

function SliderRow({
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
function AngleSlider({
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

function ToggleSwitch({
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

function AutopilotTargetReadout({
  autopilot,
  magVarDeg,
}: {
  autopilot: AutopilotState;
  magVarDeg: number;
}) {
  const { t } = useTranslation();
  if (autopilot.mode === "heading") {
    return (
      <span data-testid="ap-target-readout" className="font-mono text-xs text-cyan-200">
        {formatBearingWithRef(autopilot.targetRad, magVarDeg)}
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

const SECONDARY_BUTTON = `cursor-pointer rounded-lg bg-white/5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`;

/** Isolated rudder slider so 12Hz autopilot telemetry tracking never re-renders the rest of the panel. */
function RudderControl({ autopilotEngaged }: { autopilotEngaged: boolean }) {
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

export function SimControlPanel() {
  const { t } = useTranslation();
  const mode = useAppStore((state) => state.mode);
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const setVesselProfileId = useAppStore((state) => state.setVesselProfileId);
  const weatherPreset = useAppStore((state) => state.weatherPreset);
  const setWeatherPreset = useAppStore((state) => state.setWeatherPreset);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const magVarDeg = useAppStore((state) => state.magneticVariationDeg);
  const wind = useAppStore((state) => state.wind);
  const windVariation = useAppStore((state) => state.windVariation);
  const setWindVariation = useAppStore((state) => state.setWindVariation);
  const current = useAppStore((state) => state.current);
  const setCurrent = useAppStore((state) => state.setCurrent);
  const seaState = useAppStore((state) => state.seaState);
  const setSeaState = useAppStore((state) => state.setSeaState);
  const windWaveCoupled = useAppStore((state) => state.windWaveCoupled);
  const controls = useAppStore((state) => state.controls);
  const setControls = useAppStore((state) => state.setControls);
  const reefLevel = useAppStore((state) => state.reefLevel);
  const setReefLevel = useAppStore((state) => state.setReefLevel);
  const autopilot = useAppStore((state) => state.autopilot);
  const [expanded, setExpanded] = useState(true);

  const activePreset = findActiveSeaPreset(wind, seaState);
  const windVariationActive =
    windVariation.gustAmplitudeMps > 0 || windVariation.shiftAmplitudeRad > 0;

  function toggleAutoTrim() {
    if (!controls.autoTrim) {
      setControls({ autoTrim: true });
      return;
    }
    // Manual trim takes over from where the sails are, so they do not snap amidships.
    const { mainSailAngleRad, jibSailAngleRad } = telemetryChannel.getLiveFrame();
    setControls({
      autoTrim: false,
      mainSailAngleRad: clampRad(mainSailAngleRad, MAX_MAIN_DEG),
      jibSailAngleRad: clampRad(jibSailAngleRad, MAX_JIB_DEG),
    });
  }

  return (
    <aside
      data-testid="sim-control-panel"
      aria-label={t("sim.title")}
      className="pointer-events-auto flex max-h-full w-72 flex-col rounded-xl border border-white/10 bg-slate-950/72 text-slate-100 shadow-2xl backdrop-blur-md"
    >
      <button
        type="button"
        data-testid="btn-toggle-sim-panel"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className={`flex shrink-0 cursor-pointer items-center justify-between rounded-xl px-4 py-2.5 text-xs font-medium text-slate-300 transition-colors hover:text-slate-50 ${FOCUS_RING}`}
      >
        {t("sim.title")}
        <svg
          viewBox="0 0 16 16"
          className={`size-4 fill-none stroke-current transition-transform motion-reduce:transition-none ${
            expanded ? "" : "-rotate-90"
          }`}
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>

      {expanded && (
        <div className="min-h-0 overflow-y-auto">
          <section className="space-y-2 border-t border-white/10 px-4 py-3">
            <div>
              <div className="mb-1.5 text-xs text-slate-300">{t("sim.vesselProfile")}</div>
              <div
                role="group"
                aria-label={t("sim.vesselProfile")}
                className="grid grid-cols-3 gap-1"
              >
                {VESSEL_PROFILES.map(({ id, lengthLabel, labelKey, titleKey }) => {
                  const active = vesselProfileId === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`btn-vessel-${id}`}
                      aria-pressed={active}
                      title={t(titleKey)}
                      onClick={() => setVesselProfileId(id)}
                      className={`flex cursor-pointer flex-col items-center justify-center rounded-lg px-1 py-1.5 transition-colors ${FOCUS_RING} ${
                        active
                          ? "bg-cyan-300/20 text-cyan-100 ring-1 ring-cyan-300/40 ring-inset"
                          : "bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <span className="font-mono text-xs leading-tight font-semibold tabular-nums">
                        {lengthLabel}
                      </span>
                      <span className="text-[10px] leading-tight opacity-85">{t(labelKey)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div>
              <div className="mb-1.5 text-xs text-slate-300">{t("weather.label")}</div>
              <div role="group" aria-label={t("weather.label")} className="grid grid-cols-4 gap-1">
                {WEATHER_PRESET_IDS.map((id) => {
                  const active = weatherPreset === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`btn-sim-weather-${id}`}
                      aria-pressed={active}
                      onClick={() => setWeatherPreset(id)}
                      className={`h-7 cursor-pointer rounded-lg px-1 text-[11px] font-medium transition-colors ${FOCUS_RING} ${
                        active
                          ? "bg-cyan-300/20 text-cyan-100 ring-1 ring-cyan-300/40 ring-inset"
                          : "bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      {t(`weather.${id}`)}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="space-y-2 border-t border-white/10 px-4 py-3">
            <div>
              <div className="mb-1.5 text-xs text-slate-300">{t("sim.seaPresets")}</div>
              <div role="group" aria-label={t("sim.seaPresets")} className="grid grid-cols-4 gap-1">
                {SEA_PRESET_IDS.map((id) => {
                  const active = activePreset === id;
                  const keys = PRESET_KEYS[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={`btn-preset-${id}`}
                      aria-pressed={active}
                      title={t(keys.title)}
                      onClick={() => applySeaStatePreset(id)}
                      className={`h-7 cursor-pointer rounded-lg px-1 text-[11px] font-medium transition-colors ${FOCUS_RING} ${
                        active
                          ? "bg-cyan-300/20 text-cyan-100 ring-1 ring-cyan-300/40 ring-inset"
                          : "bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      {t(keys.label)}
                    </button>
                  );
                })}
              </div>
            </div>

            <SliderRow
              label={t("sim.windSpeed")}
              testId="slider-wind-speed"
              value={wind.trueWindSpeedMps}
              min={0}
              max={25}
              step={0.5}
              fillFrom={0}
              valueText={
                speedUnit === "mps"
                  ? formatSpeedWithUnit(wind.trueWindSpeedMps, speedUnit)
                  : `${formatSpeedWithUnit(wind.trueWindSpeedMps, speedUnit)} · ${wind.trueWindSpeedMps.toFixed(1)} m/s`
              }
              onChange={(trueWindSpeedMps) => updateWindWithCoupling({ trueWindSpeedMps })}
            />
            <SliderRow
              label={t("sim.windFrom")}
              testId="slider-wind-dir"
              value={bearingSliderDeg(wind.trueWindDirRad)}
              min={0}
              max={360}
              step={1}
              valueText={formatBearingWithRef(wind.trueWindDirRad, magVarDeg)}
              // Bearings live in [0, 2π), so the far end of the slider is north again.
              onChange={(deg) =>
                updateWindWithCoupling({ trueWindDirRad: (deg % 360) * DEG_TO_RAD })
              }
            />

            <ToggleSwitch
              label={t("sim.windVariation")}
              testId="toggle-wind-variation"
              checked={windVariationActive}
              onToggle={() => toggleWindVariation(!windVariationActive)}
            />

            {windVariationActive && (
              <div className="space-y-1.5 rounded-lg border border-white/5 bg-white/[0.03] px-2.5 py-2">
                <SliderRow
                  label={t("sim.gustStrength")}
                  testId="slider-gust-amplitude"
                  value={windVariation.gustAmplitudeMps}
                  min={0}
                  max={8}
                  step={0.5}
                  fillFrom={0}
                  valueText={
                    speedUnit === "mps"
                      ? `±${formatSpeedWithUnit(windVariation.gustAmplitudeMps, speedUnit)}`
                      : `±${formatSpeedWithUnit(windVariation.gustAmplitudeMps, speedUnit)} · ${windVariation.gustAmplitudeMps.toFixed(1)} m/s`
                  }
                  onChange={(gustAmplitudeMps) => setWindVariation({ gustAmplitudeMps })}
                />
                <SliderRow
                  label={t("sim.windShift")}
                  testId="slider-shift-amplitude"
                  value={Math.round(windVariation.shiftAmplitudeRad * RAD_TO_DEG)}
                  min={0}
                  max={30}
                  step={1}
                  fillFrom={0}
                  valueText={`±${Math.round(windVariation.shiftAmplitudeRad * RAD_TO_DEG)}°`}
                  onChange={(deg) => setWindVariation({ shiftAmplitudeRad: deg * DEG_TO_RAD })}
                />
              </div>
            )}

            <ToggleSwitch
              label={t("sim.windWaveCoupled")}
              testId="toggle-wind-wave-coupled"
              checked={windWaveCoupled}
              onToggle={() => setWindWaveCoupledWithSync(!windWaveCoupled)}
            />

            {windWaveCoupled ? (
              <div
                data-testid="sea-state-summary"
                className="flex items-center justify-between rounded-md bg-white/5 px-2.5 py-1 font-mono text-[11px] text-slate-200"
              >
                <span>
                  <span className="text-slate-400">{t("sim.seaHs")}</span>{" "}
                  {seaState.waveHeightM.toFixed(2)} m
                </span>
                <span>
                  <span className="text-slate-400">{t("sim.seaPeriodShort")}</span>{" "}
                  {seaState.wavePeriodSec.toFixed(1)} s
                </span>
                <span>
                  <span className="text-slate-400">{t("sim.seaDirShort")}</span>{" "}
                  {formatBearingWithRef(seaState.waveDirRad, magVarDeg)}
                </span>
              </div>
            ) : (
              <div className="space-y-1.5">
                <SliderRow
                  label={t("sim.waveHeight")}
                  testId="slider-wave-height"
                  value={seaState.waveHeightM}
                  min={0}
                  max={3.5}
                  step={0.05}
                  fillFrom={0}
                  valueText={`${seaState.waveHeightM.toFixed(2)} m`}
                  onChange={(waveHeightM) => setSeaState({ waveHeightM })}
                />
                <SliderRow
                  label={t("sim.wavePeriod")}
                  testId="slider-wave-period"
                  value={seaState.wavePeriodSec}
                  min={3.5}
                  max={10}
                  step={0.1}
                  fillFrom={3.5}
                  valueText={`${seaState.wavePeriodSec.toFixed(1)} s`}
                  onChange={(wavePeriodSec) => setSeaState({ wavePeriodSec })}
                />
                <SliderRow
                  label={t("sim.waveFrom")}
                  testId="slider-wave-dir"
                  value={bearingSliderDeg(seaState.waveDirRad)}
                  min={0}
                  max={360}
                  step={1}
                  valueText={formatBearingWithRef(seaState.waveDirRad, magVarDeg)}
                  onChange={(deg) => setSeaState({ waveDirRad: (deg % 360) * DEG_TO_RAD })}
                />
              </div>
            )}
          </section>

          <section className="space-y-2 border-t border-white/10 px-4 py-3">
            <div className="text-xs font-medium text-slate-300">{t("sim.current")}</div>
            <SliderRow
              label={t("sim.currentSpeed")}
              testId="slider-current-speed"
              value={current.speedMps}
              min={0}
              max={3}
              step={0.1}
              fillFrom={0}
              valueText={
                speedUnit === "mps"
                  ? formatSpeedWithUnit(current.speedMps, speedUnit)
                  : `${formatSpeedWithUnit(current.speedMps, speedUnit)} · ${current.speedMps.toFixed(1)} m/s`
              }
              onChange={(speedMps) => setCurrent({ speedMps })}
            />
            <SliderRow
              label={t("sim.currentSet")}
              testId="slider-current-dir"
              value={bearingSliderDeg(current.setDirRad)}
              min={0}
              max={360}
              step={1}
              valueText={formatBearingWithRef(current.setDirRad, magVarDeg)}
              onChange={(deg) => setCurrent({ setDirRad: (deg % 360) * DEG_TO_RAD })}
            />
          </section>

          <section className="space-y-2 border-t border-white/10 px-4 py-3">
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between">
                <span className="text-xs text-slate-300">{t("sim.autopilot")}</span>
                {autopilot.mode !== "off" && (
                  <AutopilotTargetReadout autopilot={autopilot} magVarDeg={magVarDeg} />
                )}
              </div>
              <SegmentedControl
                label={t("sim.autopilot")}
                testIdPrefix="btn-ap"
                options={AUTOPILOT_MODES.map((value) => ({
                  value,
                  label: t(AUTOPILOT_KEYS[value]),
                }))}
                value={autopilot.mode}
                onChange={selectAutopilotMode}
                fullWidth
              />
              {autopilot.mode !== "off" && (
                <div
                  role="group"
                  aria-label={t("sim.apNudge")}
                  className="grid grid-cols-4 gap-1 pt-0.5"
                >
                  {AP_NUDGE_STEPS.map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      data-testid={`btn-ap-step-${delta}`}
                      onClick={() => nudgeAutopilot(delta)}
                      className={`h-6 font-mono ${SECONDARY_BUTTON}`}
                    >
                      {delta > 0 ? `+${delta}°` : `${delta}°`}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <RudderControl autopilotEngaged={autopilot.mode !== "off"} />
          </section>

          <section className="space-y-2 border-t border-white/10 px-4 py-3">
            <div className="space-y-1.5">
              <span className="block text-xs text-slate-300">{t("sim.reefing")}</span>
              <SegmentedControl
                label={t("sim.reefing")}
                testIdPrefix="btn-reef"
                options={REEF_LEVELS.map(({ value, labelKey }) => ({
                  value,
                  label: t(labelKey),
                }))}
                value={reefLevel}
                onChange={setReefLevel}
                fullWidth
              />
            </div>

            <ToggleSwitch
              label={t("sim.autoTrim")}
              testId="toggle-auto-trim"
              checked={controls.autoTrim}
              onToggle={toggleAutoTrim}
            />
            {!controls.autoTrim && (
              <>
                <AngleSlider
                  label={t("sim.mainSail")}
                  testId="slider-main-sail"
                  angleRad={controls.mainSailAngleRad}
                  limitDeg={MAX_MAIN_DEG}
                  onChange={(mainSailAngleRad) => setControls({ mainSailAngleRad })}
                />
                <AngleSlider
                  label={t("sim.jibSail")}
                  testId="slider-jib-sail"
                  angleRad={controls.jibSailAngleRad}
                  limitDeg={MAX_JIB_DEG}
                  onChange={(jibSailAngleRad) => setControls({ jibSailAngleRad })}
                />
              </>
            )}
          </section>

          {(mode !== "training" || activeMissionId !== null) && (
            <div className="border-t border-white/10 px-4 py-3">
              <button
                type="button"
                data-testid="btn-reset-origin"
                onClick={() => {
                  if (mode === "training" && activeMissionId !== null) {
                    trainingController.restartMission();
                  } else {
                    resetSimulation();
                  }
                }}
                className={`h-8 w-full ${SECONDARY_BUTTON}`}
              >
                {mode === "training" ? t("training.restartMission") : t("sim.resetOrigin")}
              </button>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
