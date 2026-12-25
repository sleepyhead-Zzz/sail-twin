import { useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DEG_TO_RAD, RAD_TO_DEG } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { formatBearing, formatKnots, formatSidedDeg } from "../format";
import { resetSimulation } from "../recording";
import { FOCUS_RING } from "./controls";

const MAX_RUDDER_DEG = 35;
const MAX_MAIN_DEG = 80;
const MAX_JIB_DEG = 75;

function clampRad(rad: number, limitDeg: number): number {
  const limitRad = limitDeg * DEG_TO_RAD;
  return Math.max(-limitRad, Math.min(limitRad, rad));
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

const SECONDARY_BUTTON = `cursor-pointer rounded-lg bg-white/5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`;

export function SimControlPanel() {
  const { t } = useTranslation();
  const wind = useAppStore((state) => state.wind);
  const setWind = useAppStore((state) => state.setWind);
  const waveHeightM = useAppStore((state) => state.seaState.waveHeightM);
  const setSeaState = useAppStore((state) => state.setSeaState);
  const controls = useAppStore((state) => state.controls);
  const setControls = useAppStore((state) => state.setControls);
  const [expanded, setExpanded] = useState(true);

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
          <section className="space-y-1.5 border-t border-white/10 px-4 py-3">
            <SliderRow
              label={t("sim.windSpeed")}
              testId="slider-wind-speed"
              value={wind.trueWindSpeedMps}
              min={0}
              max={25}
              step={0.5}
              fillFrom={0}
              valueText={`${formatKnots(wind.trueWindSpeedMps)} kn · ${wind.trueWindSpeedMps.toFixed(1)} m/s`}
              onChange={(trueWindSpeedMps) => setWind({ trueWindSpeedMps })}
            />
            <SliderRow
              label={t("sim.windFrom")}
              testId="slider-wind-dir"
              value={Math.round(wind.trueWindDirRad * RAD_TO_DEG)}
              min={0}
              max={360}
              step={1}
              valueText={`${formatBearing(wind.trueWindDirRad)}°`}
              // Bearings live in [0, 2π), so the far end of the slider is north again.
              onChange={(deg) => setWind({ trueWindDirRad: (deg % 360) * DEG_TO_RAD })}
            />
            <SliderRow
              label={t("sim.waveHeight")}
              testId="slider-wave-height"
              value={waveHeightM}
              min={0}
              max={3.5}
              step={0.05}
              fillFrom={0}
              valueText={`${waveHeightM.toFixed(2)} m`}
              onChange={(next) => setSeaState({ waveHeightM: next })}
            />
          </section>

          <section className="space-y-1.5 border-t border-white/10 px-4 py-3">
            <AngleSlider
              label={t("sim.rudder")}
              testId="slider-rudder"
              angleRad={controls.rudderAngleRad}
              limitDeg={MAX_RUDDER_DEG}
              onChange={(rudderAngleRad) => setControls({ rudderAngleRad })}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono text-[11px] text-slate-400">{t("sim.helmKeys")}</span>
                <button
                  type="button"
                  data-testid="btn-rudder-center"
                  onClick={() => setControls({ rudderAngleRad: 0 })}
                  className={`h-6 px-2.5 ${SECONDARY_BUTTON}`}
                >
                  {t("sim.center")}
                </button>
              </div>
            </AngleSlider>
          </section>

          <section className="space-y-1.5 border-t border-white/10 px-4 py-3">
            <button
              type="button"
              role="switch"
              aria-checked={controls.autoTrim}
              data-testid="toggle-auto-trim"
              onClick={toggleAutoTrim}
              className={`flex h-6 w-full cursor-pointer items-center justify-between rounded-md text-xs text-slate-300 ${FOCUS_RING}`}
            >
              {t("sim.autoTrim")}
              <span
                className={`flex h-4.5 w-8 rounded-full p-0.5 transition-colors ${
                  controls.autoTrim ? "bg-cyan-300" : "bg-white/20"
                }`}
              >
                <span
                  className={`size-3.5 rounded-full transition-[translate,background-color] motion-reduce:transition-none ${
                    controls.autoTrim ? "translate-x-3.5 bg-slate-950" : "bg-slate-100"
                  }`}
                />
              </span>
            </button>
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

          <div className="border-t border-white/10 px-4 py-3">
            <button
              type="button"
              data-testid="btn-reset-origin"
              onClick={resetSimulation}
              className={`h-8 w-full ${SECONDARY_BUTTON}`}
            >
              {t("sim.resetOrigin")}
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
