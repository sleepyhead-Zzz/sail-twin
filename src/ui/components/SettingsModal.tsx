import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDefaultVoyageRepository } from "@/adapters";
import {
  DEG_TO_RAD,
  MAX_MAGNETIC_VARIATION_RAD,
  MIN_MAGNETIC_VARIATION_RAD,
  RAD_TO_DEG,
  normalizeLocale,
  type AudioStatus,
  type GraphicsQuality,
  type SpeedUnit,
  type WeatherPresetId,
} from "@/contracts";
import { useAppStore } from "@/store";
import { setAppLocale } from "../i18n";
import { useSafeDialogBackdrop } from "../layers";
import { resetPersistedSettings } from "../settingsPersistence";
import { FOCUS_RING, SegmentedControl } from "./controls";

const SPEED_UNITS: readonly {
  readonly value: SpeedUnit;
  readonly labelKey: "settings.unitKnots" | "settings.unitMps" | "settings.unitKmh";
}[] = [
  { value: "knots", labelKey: "settings.unitKnots" },
  { value: "mps", labelKey: "settings.unitMps" },
  { value: "kmh", labelKey: "settings.unitKmh" },
];

const WEATHER_PRESETS: readonly WeatherPresetId[] = ["midday", "golden", "squall", "dusk"];

const QUALITY_LEVELS: readonly {
  readonly value: GraphicsQuality;
  readonly labelKey: "settings.qualityLow" | "settings.qualityMedium" | "settings.qualityHigh";
}[] = [
  { value: "low", labelKey: "settings.qualityLow" },
  { value: "medium", labelKey: "settings.qualityMedium" },
  { value: "high", labelKey: "settings.qualityHigh" },
];

function audioStatusTextKey(status: AudioStatus) {
  switch (status) {
    case "active":
      return "settings.audioStatusActive" as const;
    case "blocked":
      return "settings.audioStatusBlocked" as const;
    case "unsupported":
      return "settings.audioStatusUnsupported" as const;
    default:
      return "settings.audioStatusMuted" as const;
  }
}

export function SettingsModal() {
  const { t, i18n } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const open = useAppStore((state) => state.settingsModalOpen);
  const setOpen = useAppStore((state) => state.setSettingsModalOpen);
  const handleClose = useCallback(() => setOpen(false), [setOpen]);
  const backdropHandlers = useSafeDialogBackdrop(handleClose);

  const speedUnit = useAppStore((state) => state.speedUnit);
  const setSpeedUnit = useAppStore((state) => state.setSpeedUnit);
  const magneticVariationRad = useAppStore((state) => state.magneticVariationRad);
  const setMagneticVariationRad = useAppStore((state) => state.setMagneticVariationRad);
  const weatherPreset = useAppStore((state) => state.weatherPreset);
  const setWeatherPreset = useAppStore((state) => state.setWeatherPreset);
  const graphicsQuality = useAppStore((state) => state.graphicsQuality);
  const setGraphicsQuality = useAppStore((state) => state.setGraphicsQuality);
  const audioVolume = useAppStore((state) => state.audioVolume);
  const setAudioVolume = useAppStore((state) => state.setAudioVolume);
  const audioStatus = useAppStore((state) => state.audioStatus);
  const gamepadConnected = useAppStore((state) => state.gamepadConnected);
  const gamepadName = useAppStore((state) => state.gamepadName);
  const [cleared, setCleared] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  if (!open) return null;

  const magneticVariationDeg = magneticVariationRad * RAD_TO_DEG;
  const magVarText =
    magneticVariationRad === 0
      ? t("settings.magVarTrue")
      : magneticVariationRad > 0
        ? t("settings.magVarEast", { deg: magneticVariationDeg.toFixed(0) })
        : t("settings.magVarWest", { deg: Math.abs(magneticVariationDeg).toFixed(0) });

  const audioWarn = audioStatus === "blocked" || audioStatus === "unsupported";

  async function handleClearLocalData() {
    resetPersistedSettings();
    const repo = getDefaultVoyageRepository();
    try {
      await repo.clear();
      const [scorecards, courses] = await Promise.all([repo.listScorecards(), repo.listCourses()]);
      await Promise.all([
        ...scorecards.map((record) => repo.deleteScorecard(record.id)),
        ...courses.map((course) => repo.deleteCourse(course.id)),
      ]);
    } catch (error) {
      console.warn("Could not clear voyage repository", error);
    }
    const store = useAppStore.getState();
    for (const entry of store.datasetRegistry) {
      if (!(entry.meta.source === "builtin" && entry.meta.id.startsWith("builtin"))) {
        store.removeDataset(entry.meta.id);
      }
    }
    store.setScorecardHistory([]);
    store.setCustomCourses([]);
    setCleared(true);
  }

  return (
    <dialog
      ref={dialogRef}
      data-testid="settings-modal"
      aria-modal="true"
      aria-labelledby="settings-title"
      onClose={handleClose}
      {...backdropHandlers}
      className="pointer-events-auto m-auto w-[min(36rem,calc(100vw-2rem))] rounded-2xl border border-white/15 bg-slate-950/92 text-slate-100 shadow-2xl backdrop-blur-xl backdrop:bg-slate-950/55"
    >
      <div className="flex max-h-[calc(100dvh-4rem)] flex-col">
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-3">
          <h2 id="settings-title" className="text-sm font-semibold text-slate-50">
            {t("settings.title")}
          </h2>
          <button
            type="button"
            data-testid="btn-settings-close"
            aria-label={t("settings.close")}
            onClick={() => setOpen(false)}
            className={`grid size-8 cursor-pointer place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
          >
            ×
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-300">
              {t("settings.speedUnit")}
            </span>
            <SegmentedControl
              label={t("settings.speedUnit")}
              testIdPrefix="btn-setting-speed"
              options={SPEED_UNITS.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))}
              value={speedUnit}
              onChange={setSpeedUnit}
              fullWidth
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-medium text-slate-300">{t("settings.magVar")}</span>
              <span
                data-testid="setting-magvar-value"
                className="font-mono tabular-nums text-cyan-200"
              >
                {magVarText}
              </span>
            </div>
            <input
              type="range"
              data-testid="slider-setting-magvar"
              aria-label={t("settings.magVar")}
              min={Math.round(MIN_MAGNETIC_VARIATION_RAD * RAD_TO_DEG)}
              max={Math.round(MAX_MAGNETIC_VARIATION_RAD * RAD_TO_DEG)}
              step={1}
              value={Math.round(magneticVariationDeg)}
              onChange={(event) =>
                setMagneticVariationRad(event.currentTarget.valueAsNumber * DEG_TO_RAD)
              }
              className="timeline-range block w-full"
            />
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-300">
              {t("settings.weather")}
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {WEATHER_PRESETS.map((id) => {
                const active = weatherPreset === id;
                return (
                  <button
                    key={id}
                    type="button"
                    data-testid={`btn-setting-weather-${id}`}
                    aria-pressed={active}
                    onClick={() => setWeatherPreset(id)}
                    className={`h-8 cursor-pointer rounded-lg text-xs font-medium transition-colors ${FOCUS_RING} ${
                      active
                        ? "bg-cyan-300/20 text-cyan-100 ring-1 ring-cyan-300/45 ring-inset"
                        : "bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {t(`weather.${id}`)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-300">
              {t("settings.quality")}
            </span>
            <SegmentedControl
              label={t("settings.quality")}
              testIdPrefix="btn-setting-quality"
              options={QUALITY_LEVELS.map(({ value, labelKey }) => ({ value, label: t(labelKey) }))}
              value={graphicsQuality}
              onChange={setGraphicsQuality}
              fullWidth
            />
          </div>

          <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-medium text-slate-300">{t("settings.audioVolume")}</span>
              <span className="font-mono tabular-nums text-slate-100">
                {Math.round(audioVolume * 100)}%
              </span>
            </div>
            <input
              type="range"
              data-testid="slider-setting-volume"
              aria-label={t("settings.audioVolume")}
              min={0}
              max={1}
              step={0.05}
              value={audioVolume}
              onChange={(event) => setAudioVolume(event.currentTarget.valueAsNumber)}
              className="timeline-range block w-full"
            />
            <div
              data-testid="setting-audio-status"
              data-audio-status={audioStatus}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] ${
                audioWarn
                  ? "border border-amber-400/40 bg-amber-500/15 text-amber-100"
                  : "bg-white/5 text-slate-300"
              }`}
            >
              <span className="font-medium">
                {t("settings.audioStatusLabel")}
                {t("common.colon")}
              </span>
              <span>{t(audioStatusTextKey(audioStatus))}</span>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <span className="block text-xs font-medium text-slate-300">
                {t("settings.gamepad")}
              </span>
              <div
                data-testid="setting-gamepad-status"
                className="flex items-center gap-2 text-xs text-slate-200"
              >
                <span
                  className={`size-2 shrink-0 rounded-full ${
                    gamepadConnected ? "bg-emerald-400" : "bg-slate-500"
                  }`}
                />
                <span className="truncate">
                  {gamepadConnected
                    ? t("settings.gamepadConnected", {
                        name: gamepadName ?? t("settings.gamepadFallback"),
                      })
                    : t("settings.gamepadDisconnected")}
                </span>
              </div>
            </div>

            <div className="space-y-1.5 rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <span className="block text-xs font-medium text-slate-300">
                {t("settings.language")}
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {(["en", "zh-CN"] as const).map((locale) => {
                  const active = normalizeLocale(i18n.language) === locale;
                  return (
                    <button
                      key={locale}
                      type="button"
                      data-testid={`btn-setting-lang-${locale}`}
                      aria-pressed={active}
                      onClick={() => setAppLocale(locale)}
                      className={`h-7 cursor-pointer rounded-md text-xs font-medium transition-colors ${FOCUS_RING} ${
                        active
                          ? "bg-cyan-300/20 text-cyan-100 ring-1 ring-cyan-300/40"
                          : "bg-white/5 text-slate-300 hover:bg-white/10"
                      }`}
                    >
                      {locale === "en" ? t("settings.localeEn") : t("settings.localeZh")}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5">
            <span className="text-xs text-slate-300">
              {cleared ? t("settings.clearedNotice") : t("settings.storage")}
            </span>
            <button
              type="button"
              data-testid="btn-setting-clear-data"
              onClick={() => void handleClearLocalData()}
              className={`h-7 cursor-pointer rounded-lg border border-amber-400/35 bg-amber-500/15 px-3 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-500/25 ${FOCUS_RING}`}
            >
              {t("settings.clearLocalData")}
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
