import { useState } from "react";
import { useTranslation } from "react-i18next";
import { DEG_TO_RAD, RAD_TO_DEG, normalizeLocale } from "@/contracts";
import { normalizeAngle2Pi } from "@/domain";
import { useAppStore } from "@/store";
import { formatBearingWithRef, formatSpeedWithUnit } from "../../format";
import { MAX_JIB_DEG, MAX_MAIN_DEG, toggleAutoTrim } from "../../helmControls";
import { SHARED_UNIT_LABELS } from "../../i18n/sharedLabels";
import { resetSimulation } from "../../recording";
import { trainingController } from "../../trainingController";
import { GlossaryTerm } from "../GlossaryTerm";
import { FOCUS_RING, SegmentedControl } from "../controls";
import {
  AP_NUDGE_STEPS,
  AUTOPILOT_KEYS,
  AUTOPILOT_MODES,
  AngleSlider,
  AutopilotTargetReadout,
  PRESET_KEYS,
  REEF_LEVELS,
  RudderControl,
  SECONDARY_BUTTON,
  SliderRow,
  ToggleSwitch,
  VESSEL_PROFILES,
} from "./ControlPrimitives";
import {
  SEA_PRESET_IDS,
  applySeaStatePreset,
  findActiveSeaPreset,
  nudgeAutopilot,
  selectAutopilotMode,
  setWindWaveCoupledWithSync,
  toggleWindVariation,
  updateWindWithCoupling,
} from "./simControllers";

function bearingSliderDeg(rad: number): number {
  return Math.round(normalizeAngle2Pi(rad) * RAD_TO_DEG) % 360;
}

export function SimControlPanel({
  expanded: controlledExpanded,
  onExpandedChange,
}: {
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
} = {}) {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const units = SHARED_UNIT_LABELS[locale];
  const mode = useAppStore((state) => state.mode);
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const setVesselProfileId = useAppStore((state) => state.setVesselProfileId);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const magVarRad = useAppStore((state) => state.magneticVariationRad);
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
  const [internalExpanded, setInternalExpanded] = useState(true);
  const expanded = controlledExpanded ?? internalExpanded;
  const setExpanded = (next: boolean) => {
    setInternalExpanded(next);
    onExpandedChange?.(next);
  };

  const activePreset = findActiveSeaPreset(wind, seaState);
  const windVariationActive =
    windVariation.gustAmplitudeMps > 0 || windVariation.shiftAmplitudeRad > 0;

  const formatDualSpeed = (mps: number, prefix = "") =>
    speedUnit === "mps"
      ? `${prefix}${formatSpeedWithUnit(mps, speedUnit, 1, locale)}`
      : `${prefix}${formatSpeedWithUnit(mps, speedUnit, 1, locale)} · ${formatSpeedWithUnit(mps, "mps", 1, locale)}`;

  return (
    <aside
      data-testid="sim-control-panel"
      aria-label={t("sim.title")}
      className={`glass-surface-2 pointer-events-auto flex max-h-full w-72 flex-col rounded-xl text-slate-100 ${
        expanded ? "min-h-0" : "shrink-0"
      }`}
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
              valueText={formatDualSpeed(wind.trueWindSpeedMps)}
              onChange={(trueWindSpeedMps) => updateWindWithCoupling({ trueWindSpeedMps })}
            />
            <SliderRow
              label={t("sim.windFrom")}
              testId="slider-wind-dir"
              value={bearingSliderDeg(wind.trueWindDirRad)}
              min={0}
              max={360}
              step={1}
              valueText={formatBearingWithRef(wind.trueWindDirRad, magVarRad, locale)}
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
                  valueText={formatDualSpeed(windVariation.gustAmplitudeMps, "±")}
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
                  {seaState.waveHeightM.toFixed(2)} {units.distanceM}
                </span>
                <span>
                  <span className="text-slate-400">{t("sim.seaPeriodShort")}</span>{" "}
                  {seaState.wavePeriodSec.toFixed(1)} {units.seconds}
                </span>
                <span>
                  <span className="text-slate-400">{t("sim.seaDirShort")}</span>{" "}
                  {formatBearingWithRef(seaState.waveDirRad, magVarRad, locale)}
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
                  valueText={`${seaState.waveHeightM.toFixed(2)} ${units.distanceM}`}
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
                  valueText={`${seaState.wavePeriodSec.toFixed(1)} ${units.seconds}`}
                  onChange={(wavePeriodSec) => setSeaState({ wavePeriodSec })}
                />
                <SliderRow
                  label={t("sim.waveFrom")}
                  testId="slider-wave-dir"
                  value={bearingSliderDeg(seaState.waveDirRad)}
                  min={0}
                  max={360}
                  step={1}
                  valueText={formatBearingWithRef(seaState.waveDirRad, magVarRad, locale)}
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
              valueText={formatDualSpeed(current.speedMps)}
              onChange={(speedMps) => setCurrent({ speedMps })}
            />
            <SliderRow
              label={t("sim.currentSet")}
              testId="slider-current-dir"
              value={bearingSliderDeg(current.setDirRad)}
              min={0}
              max={360}
              step={1}
              valueText={formatBearingWithRef(current.setDirRad, magVarRad, locale)}
              onChange={(deg) => setCurrent({ setDirRad: (deg % 360) * DEG_TO_RAD })}
            />
          </section>

          <section className="space-y-2 border-t border-white/10 px-4 py-3">
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between">
                <span className="text-xs text-slate-300">
                  <GlossaryTerm term="autopilot" preferredSide="top" align="left">
                    {t("sim.autopilot")}
                  </GlossaryTerm>
                </span>
                {autopilot.mode !== "off" && (
                  <AutopilotTargetReadout
                    autopilot={autopilot}
                    magVarRad={magVarRad}
                    locale={locale}
                  />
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
              <span className="block text-xs text-slate-300">
                <GlossaryTerm term="reef" preferredSide="top" align="left">
                  {t("sim.reefing")}
                </GlossaryTerm>
              </span>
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
