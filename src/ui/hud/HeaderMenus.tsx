import { useTranslation } from "react-i18next";
import { normalizeLocale, type WeatherPresetId } from "@/contracts";
import { useAppStore } from "@/store";
import { DatasetSourceBadge } from "../components/ModeSwitchBar";
import { FOCUS_RING } from "../components/controls";
import { setAppLocale } from "../i18n";
import { Z_LAYER } from "../layers";
import { showcaseTourController } from "../showcaseTour";
import { launchDemoPack, type DemoPackId } from "./useHudController";

export const HEADER_BUTTON_BASE = `pointer-events-auto h-7 shrink-0 cursor-pointer rounded-lg border bg-white/[0.04] text-xs font-medium whitespace-nowrap transition-colors hover:text-white ${FOCUS_RING}`;
export const HEADER_BUTTON = `${HEADER_BUTTON_BASE} border-white/10 px-2 text-slate-200 hover:bg-white/10 xl:px-2.5`;
export const HEADER_BUTTON_ACTIVE = `${HEADER_BUTTON_BASE} border-cyan-300/45 bg-cyan-400/18 px-2 text-cyan-100 xl:px-2.5`;

const WEATHER_PRESETS: readonly WeatherPresetId[] = ["midday", "golden", "squall", "dusk"];

export const DEMO_PACK_ITEMS: readonly {
  readonly id: DemoPackId;
  readonly titleKey: "header.demoRegatta" | "header.demoLive" | "header.demoSim";
  readonly descKey: "header.demoRegattaDesc" | "header.demoLiveDesc" | "header.demoSimDesc";
}[] = [
  { id: "regatta", titleKey: "header.demoRegatta", descKey: "header.demoRegattaDesc" },
  { id: "live", titleKey: "header.demoLive", descKey: "header.demoLiveDesc" },
  { id: "simulation", titleKey: "header.demoSim", descKey: "header.demoSimDesc" },
];

export function SparkleIcon() {
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 fill-amber-300" aria-hidden="true">
      <path d="M8 1.2 9.6 5.6 14 7.2 9.6 8.8 8 13.2 6.4 8.8 2 7.2 6.4 5.6Z" />
      <circle cx="12.8" cy="3.2" r="1.1" />
    </svg>
  );
}

export function ChevronDownIcon({ rotated = false }: { rotated?: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={`size-3 fill-none stroke-current transition-transform ${rotated ? "rotate-180" : ""}`}
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </svg>
  );
}

/** Zone 3: Prominent Cyan-Gold 30s Auto Showcase CTA + attached Demo Packs chevron dropdown. */
export function ShowcaseAndDemoMenu({
  open,
  onToggle,
  onClose,
  onDismissOnboarding,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onDismissOnboarding: () => void;
}) {
  const { t } = useTranslation();
  const tourActive = useAppStore((state) => state.showcaseTourActive);

  return (
    <div
      data-header-menu-root="demo"
      className="pointer-events-auto relative flex shrink-0 items-center"
    >
      <button
        type="button"
        data-testid="btn-showcase-tour"
        aria-pressed={tourActive}
        onClick={() => {
          onClose();
          if (tourActive) {
            showcaseTourController.stop();
          } else {
            onDismissOnboarding();
            showcaseTourController.start();
          }
        }}
        className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-l-lg border border-r-0 px-2 text-xs font-semibold whitespace-nowrap transition-all xl:px-2.5 ${FOCUS_RING} ${
          tourActive
            ? "border-amber-300/70 bg-gradient-to-r from-cyan-400/35 to-amber-400/35 text-amber-100 shadow-[0_0_16px_rgba(34,211,238,0.35)]"
            : "border-cyan-300/45 bg-gradient-to-r from-cyan-400/20 via-sky-400/18 to-amber-400/22 text-cyan-50 hover:border-amber-300/60 hover:from-cyan-400/30 hover:to-amber-400/30"
        }`}
      >
        <SparkleIcon />
        <span>{t("header.showcaseTour")}</span>
      </button>

      <button
        type="button"
        data-testid="btn-demo-packs"
        aria-label={t("header.demoPacksMenu")}
        aria-expanded={open}
        title={t("header.demoPacksMenu")}
        onClick={onToggle}
        className={`grid h-7 w-6 cursor-pointer place-items-center rounded-r-lg border border-cyan-300/45 bg-amber-400/15 text-amber-200 transition-colors hover:bg-amber-400/25 hover:text-white ${FOCUS_RING}`}
      >
        <ChevronDownIcon rotated={open} />
      </button>

      {open && (
        <div
          role="menu"
          data-testid="demo-packs-menu"
          data-header-menu-open="true"
          className={`glass-surface-3 animate-panel-in absolute top-9 left-0 ${Z_LAYER.HEADER_MENU} w-72 rounded-xl p-1.5`}
        >
          <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wide text-slate-400">
            {t("header.demoPacksMenu")}
          </div>
          {DEMO_PACK_ITEMS.map(({ id, titleKey, descKey }) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              data-testid={`btn-demo-${id}`}
              onClick={() => {
                showcaseTourController.stop();
                onDismissOnboarding();
                launchDemoPack(id);
                onClose();
              }}
              className={`block w-full cursor-pointer rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-white/10 ${FOCUS_RING}`}
            >
              <span className="block text-xs font-medium text-slate-100">{t(titleKey)}</span>
              <span className="mt-0.5 block text-[11px] text-slate-400">{t(descKey)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function WeatherGlyph({ preset }: { preset: WeatherPresetId }) {
  if (preset === "dusk") {
    return (
      <svg
        viewBox="0 0 16 16"
        className="size-3.5 shrink-0 fill-current text-indigo-300"
        aria-hidden="true"
      >
        <path d="M11.6 10.6A5.2 5.2 0 0 1 5.4 4.4a5.3 5.3 0 1 0 6.2 6.2Z" />
      </svg>
    );
  }
  if (preset === "squall") {
    return (
      <svg
        viewBox="0 0 16 16"
        className="size-3.5 shrink-0 fill-none stroke-sky-300"
        strokeWidth="1.4"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M4 10h8a2.5 2.5 0 0 0 .3-5 3.6 3.6 0 0 0-7-.6A2.3 2.3 0 0 0 4 10Z" />
        <path d="M6 12.2 5.2 14M9.5 12.2 8.7 14" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 16 16"
      className={`size-3.5 shrink-0 fill-none stroke-current ${preset === "golden" ? "text-amber-300" : "text-sky-200"}`}
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="3" />
      <path d="M8 2v1.4M8 12.6V14M2 8h1.4M12.6 8H14M3.8 3.8l1 1M11.2 11.2l1 1M12.2 3.8l-1 1M4.8 11.2l-1 1" />
    </svg>
  );
}

export function WeatherQuickSelect({ fullWidth = false }: { fullWidth?: boolean } = {}) {
  const { t } = useTranslation();
  const weatherPreset = useAppStore((state) => state.weatherPreset);
  const setWeatherPreset = useAppStore((state) => state.setWeatherPreset);
  return (
    <div
      className={`pointer-events-auto relative inline-flex h-7 shrink-0 items-center rounded-lg border border-white/10 bg-white/[0.04] pl-2 transition-colors hover:border-white/20 ${
        fullWidth ? "flex-1" : ""
      }`}
    >
      <WeatherGlyph preset={weatherPreset} />
      <select
        data-testid="header-weather-select"
        aria-label={t("header.weather")}
        value={weatherPreset}
        onChange={(event) => setWeatherPreset(event.currentTarget.value as WeatherPresetId)}
        className={`h-full cursor-pointer appearance-none truncate rounded-lg bg-transparent pr-5 pl-1.5 text-xs font-medium text-slate-200 ${
          fullWidth ? "w-full" : "max-w-[5.25rem] xl:max-w-none"
        } ${FOCUS_RING}`}
      >
        {WEATHER_PRESETS.map((id) => (
          <option key={id} value={id} className="bg-slate-900 text-slate-100">
            {t(`weather.${id}`)}
          </option>
        ))}
      </select>
      <svg
        viewBox="0 0 16 16"
        className="pointer-events-none absolute right-1.5 size-3 fill-none stroke-slate-400"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4.5 6.5 8 10l3.5-3.5" />
      </svg>
    </div>
  );
}

export function AudioToggle() {
  const { t } = useTranslation();
  const audioEnabled = useAppStore((state) => state.audioEnabled);
  const audioStatus = useAppStore((state) => state.audioStatus);
  const setAudioEnabled = useAppStore((state) => state.setAudioEnabled);
  const dismissAudioPrompt = useAppStore((state) => state.dismissAudioPrompt);
  const blocked = audioStatus === "blocked";
  const unsupported = audioStatus === "unsupported";
  const label = blocked
    ? t("header.audioBlocked")
    : unsupported
      ? t("header.audioUnsupported")
      : t(audioEnabled ? "header.muteAudio" : "header.enableAudio");
  return (
    <button
      type="button"
      data-testid="btn-toggle-audio"
      data-audio-status={audioStatus}
      aria-pressed={audioEnabled && !blocked && !unsupported}
      aria-label={label}
      title={label}
      onClick={() => {
        setAudioEnabled(!audioEnabled);
        dismissAudioPrompt();
      }}
      className={`${HEADER_BUTTON_BASE} relative inline-flex items-center justify-center px-2 ${
        blocked || unsupported
          ? "border-amber-400/50 text-amber-200"
          : audioEnabled
            ? "border-cyan-300/45 bg-cyan-400/15 text-cyan-200"
            : "border-white/10 text-slate-400 hover:bg-white/10"
      }`}
    >
      <svg
        viewBox="0 0 16 16"
        className="size-3.5 fill-none stroke-current"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M2.5 6h2.75L8.5 3.25v9.5L5.25 10H2.5z" />
        {audioEnabled && !blocked && !unsupported ? (
          <>
            <path d="M10.75 5.75a3.2 3.2 0 0 1 0 4.5" />
            <path d="M12.75 3.75a6 6 0 0 1 0 8.5" />
          </>
        ) : (
          <>
            <path d="M11 6l3 4" />
            <path d="M14 6l-3 4" />
          </>
        )}
      </svg>
      {(blocked || unsupported) && (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-amber-400"
        />
      )}
    </button>
  );
}

/** Shared utility menu items consumed by both desktop MoreMenu and CompactResponsiveHeader. */
export function UtilityMenuItems({
  chartVisible,
  onToggleChart,
  onOpenImport,
  onOpenOnboarding,
  onClose,
  itemClass,
}: {
  chartVisible: boolean;
  onToggleChart: () => void;
  onOpenImport: () => void;
  onOpenOnboarding: () => void;
  onClose: () => void;
  itemClass: string;
}) {
  const { t, i18n } = useTranslation();
  const setPresentationMode = useAppStore((state) => state.setPresentationMode);
  const shortcutHelpOpen = useAppStore((state) => state.shortcutHelpOpen);
  const setShortcutHelpOpen = useAppStore((state) => state.setShortcutHelpOpen);
  const settingsModalOpen = useAppStore((state) => state.settingsModalOpen);
  const setSettingsModalOpen = useAppStore((state) => state.setSettingsModalOpen);
  const chinese = normalizeLocale(i18n.language) === "zh-CN";

  return (
    <>
      <button
        type="button"
        role="menuitem"
        data-testid="btn-open-onboarding"
        onClick={() => {
          onOpenOnboarding();
          onClose();
        }}
        className={itemClass}
      >
        <span>{t("header.quickGuide")}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="btn-open-import"
        onClick={() => {
          onOpenImport();
          onClose();
        }}
        className={itemClass}
      >
        <span>{t("header.import")}</span>
        <span className="font-mono text-[10px] text-slate-400">{t("header.importFormats")}</span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="btn-toggle-chart"
        aria-pressed={chartVisible}
        onClick={() => {
          onToggleChart();
          onClose();
        }}
        className={itemClass}
      >
        <span>{t("header.chart")}</span>
        <span
          className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
            chartVisible ? "bg-cyan-400/20 text-cyan-200" : "bg-white/5 text-slate-400"
          }`}
        >
          T
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="btn-toggle-presentation"
        onClick={() => {
          setPresentationMode(true);
          onClose();
        }}
        className={itemClass}
      >
        <span>{t("header.presentation")}</span>
        <span className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
          {t("header.presentationShort")}
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="btn-open-shortcuts"
        onClick={() => {
          setShortcutHelpOpen(!shortcutHelpOpen);
          onClose();
        }}
        className={itemClass}
      >
        <span>{t("header.shortcuts")}</span>
        <span className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
          ?
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        data-testid="btn-open-settings"
        onClick={() => {
          setSettingsModalOpen(!settingsModalOpen);
          onClose();
        }}
        className={itemClass}
      >
        <span>{t("header.settings")}</span>
      </button>

      <div className="my-1 border-t border-white/10" />

      <button
        type="button"
        role="menuitem"
        data-testid="btn-toggle-locale"
        aria-label={t("header.switchLanguage")}
        onClick={() => {
          setAppLocale(chinese ? "en" : "zh-CN");
          onClose();
        }}
        className={itemClass}
      >
        <span>{t("settings.language")}</span>
        <span className="font-mono text-[11px] text-cyan-200">{t("header.switchLocaleShort")}</span>
      </button>
    </>
  );
}

export function MoreMenu({
  open,
  onToggle,
  onClose,
  onOpenImport,
  onOpenOnboarding,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onOpenImport: () => void;
  onOpenOnboarding: () => void;
}) {
  const { t } = useTranslation();
  const tacticalChartOpen = useAppStore((state) => state.tacticalChartOpen);
  const setTacticalChartOpen = useAppStore((state) => state.setTacticalChartOpen);
  const mode = useAppStore((state) => state.mode);

  const itemClass = `flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`;

  return (
    <div data-header-menu-root="more" className="pointer-events-auto relative shrink-0">
      <button
        type="button"
        data-testid="btn-header-more"
        aria-expanded={open}
        onClick={onToggle}
        className={`${open ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON} inline-flex items-center gap-1`}
      >
        <span>{t("header.more")}</span>
        <ChevronDownIcon rotated={open} />
      </button>

      {open && (
        <div
          role="menu"
          data-testid="header-more-menu"
          data-header-menu-open="true"
          className={`glass-surface-3 animate-panel-in absolute top-9 right-0 ${Z_LAYER.HEADER_MENU} w-56 space-y-0.5 rounded-xl p-1.5`}
        >
          {mode === "replay" && (
            <div className="mb-1 border-b border-white/10 pb-1.5">
              <DatasetSourceBadge />
            </div>
          )}
          <UtilityMenuItems
            chartVisible={tacticalChartOpen}
            onToggleChart={() => setTacticalChartOpen(!tacticalChartOpen)}
            onOpenImport={onOpenImport}
            onOpenOnboarding={onOpenOnboarding}
            onClose={onClose}
            itemClass={itemClass}
          />
        </div>
      )}
    </div>
  );
}
