import { Component, Suspense, lazy, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { createDemoComparisonTrack } from "@/adapters";
import { normalizeLocale, type AppMode, type ViewMode, type WeatherPresetId } from "@/contracts";
import { computePointPolarMetrics, getVesselProfile } from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { CollisionNotice } from "./components/CollisionNotice";
import { LiveBar, liveStatusDotClass } from "./components/LiveBar";
import { LiveStoryBanner } from "./components/LiveStoryBanner";
import { DatasetSourceBadge, ModeSwitchBar } from "./components/ModeSwitchBar";
import { OnboardingCard } from "./components/OnboardingCard";
import { RecordBar } from "./components/RecordBar";
import { ShowcaseTourOverlay } from "./components/ShowcaseTourOverlay";
import { TacticalChart2D } from "./components/TacticalChart2D";
import { TactileHelmBar } from "./components/TactileHelmBar";
import { TelemetryHud, formatPolarEfficiency } from "./components/TelemetryHud";
import { TimelineBar } from "./components/TimelineBar";
import { FOCUS_RING, SegmentedControl, ViewportControls } from "./components/controls";
import { formatBearingWithRef, formatSpeedWithUnit } from "./format";
import { useBootstrapBuiltinTrack } from "./hooks/useBootstrapBuiltinTrack";
import { useIsCoarsePointer, useViewportTier, type ViewportTier } from "./hooks/useViewportTier";
import { useVoyageLibrary } from "./hooks/useVoyageLibrary";
import { useWorkbenchShortcuts } from "./hooks/useWorkbenchShortcuts";
import { getActiveLocale, setAppLocale } from "./i18n";
import { resolveDatasetDisplayName } from "./i18n/sharedLabels";
import { Z_LAYER } from "./layers";
import { liveController } from "./liveController";
import { hasDismissedOnboarding, markOnboardingDismissed } from "./onboardingPersistence";
import { selectTrackDataset, switchMode } from "./recording";
import {
  loadPersistedSettings,
  savePersistedSettings,
  snapshotStoreSettings,
} from "./settingsPersistence";
import { showcaseTourController } from "./showcaseTour";
import { trainingController } from "./trainingController";

// Non-initial heavy overlays & drawers are split into on-demand chunks while preserving named exports.
const LazyImportModal = lazy(() =>
  import("./components/ImportModal").then((m) => ({ default: m.ImportModal })),
);
const LazyLiveConnectModal = lazy(() =>
  import("./components/LiveConnectModal").then((m) => ({ default: m.LiveConnectModal })),
);
const LazyCourseEditorModal = lazy(() =>
  import("./components/CourseEditorModal").then((m) => ({ default: m.CourseEditorModal })),
);
const LazyScorecardModal = lazy(() =>
  import("./components/ScorecardModal").then((m) => ({ default: m.ScorecardModal })),
);
const LazySettingsModal = lazy(() =>
  import("./components/SettingsModal").then((m) => ({ default: m.SettingsModal })),
);
const LazyShortcutHelpModal = lazy(() =>
  import("./components/ShortcutHelpModal").then((m) => ({ default: m.ShortcutHelpModal })),
);
const LazyVoyageChartsDrawer = lazy(() =>
  import("./components/VoyageChartsDrawer").then((m) => ({ default: m.VoyageChartsDrawer })),
);
const LazyVoyageLibraryDrawer = lazy(() =>
  import("./components/VoyageLibraryDrawer").then((m) => ({ default: m.VoyageLibraryDrawer })),
);
const LazySimControlPanel = lazy(() =>
  import("./components/SimControlPanel").then((m) => ({ default: m.SimControlPanel })),
);
const LazyMissionSelectionHallModal = lazy(() =>
  import("./components/TrainingMissionPanel").then((m) => ({
    default: m.MissionSelectionHallModal,
  })),
);
const LazyTrainingMissionHud = lazy(() =>
  import("./components/TrainingMissionPanel").then((m) => ({ default: m.TrainingMissionHud })),
);

interface LazyChunkBoundaryProps {
  readonly resetKey?: string | number | boolean | undefined;
  readonly onError?: (() => void) | undefined;
  readonly children: ReactNode;
}

interface LazyChunkBoundaryState {
  readonly failed: boolean;
  readonly lastResetKey: string | number | boolean | undefined;
}

/** Isolates dynamic UI chunk load failures so a broken modal/drawer never unmounts HudRoot/App. */
export class LazyChunkBoundary extends Component<LazyChunkBoundaryProps, LazyChunkBoundaryState> {
  override state: LazyChunkBoundaryState = {
    failed: false,
    lastResetKey: this.props.resetKey,
  };

  static getDerivedStateFromError(): Partial<LazyChunkBoundaryState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: LazyChunkBoundaryProps,
    state: LazyChunkBoundaryState,
  ): Partial<LazyChunkBoundaryState> | null {
    if (props.resetKey === state.lastResetKey) return null;
    if (state.failed && Boolean(props.resetKey)) {
      return { failed: false, lastResetKey: props.resetKey };
    }
    return { lastResetKey: props.resetKey };
  }

  override componentDidCatch(error: Error) {
    console.error("Lazy UI chunk failed to load", error);
    this.props.onError?.();
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Independent ErrorBoundary + Suspense slot that cleanly retries on next truthy resetKey or remount. */
function LazySlot({
  active,
  resetKey,
  onError,
  children,
}: {
  readonly active: boolean;
  readonly resetKey?: string | number | boolean;
  readonly onError?: () => void;
  readonly children: ReactNode;
}) {
  if (!active) return null;
  return (
    <LazyChunkBoundary resetKey={resetKey} onError={onError}>
      <Suspense fallback={null}>{children}</Suspense>
    </LazyChunkBoundary>
  );
}

const HEADER_BUTTON_BASE = `pointer-events-auto h-7 shrink-0 cursor-pointer rounded-lg border bg-white/[0.04] text-xs font-medium whitespace-nowrap transition-colors hover:text-white ${FOCUS_RING}`;
const HEADER_BUTTON = `${HEADER_BUTTON_BASE} border-white/10 px-2 text-slate-200 hover:bg-white/10 xl:px-2.5`;
const HEADER_BUTTON_ACTIVE = `${HEADER_BUTTON_BASE} border-cyan-300/45 bg-cyan-400/18 px-2 text-cyan-100 xl:px-2.5`;

const WEATHER_PRESETS: readonly WeatherPresetId[] = ["midday", "golden", "squall", "dusk"];
const VIEW_MODES: readonly ViewMode[] = ["showcase", "pro"];
const APP_MODES: readonly AppMode[] = ["replay", "simulation", "training", "live"];

export type DemoPackId = "regatta" | "live" | "simulation";
type HeaderMenuId = "demo" | "more" | "mobile" | null;

const DEMO_PACK_ITEMS: readonly {
  readonly id: DemoPackId;
  readonly titleKey: "header.demoRegatta" | "header.demoLive" | "header.demoSim";
  readonly descKey: "header.demoRegattaDesc" | "header.demoLiveDesc" | "header.demoSimDesc";
}[] = [
  { id: "regatta", titleKey: "header.demoRegatta", descKey: "header.demoRegattaDesc" },
  { id: "live", titleKey: "header.demoLive", descKey: "header.demoLiveDesc" },
  { id: "simulation", titleKey: "header.demoSim", descKey: "header.demoSimDesc" },
];

/** Hydrates and auto-persists user workbench settings to localStorage safely. */
function useSettingsPersistence(): void {
  useEffect(() => {
    const saved = loadPersistedSettings();
    if (Object.keys(saved).length > 0) {
      useAppStore.getState().applyPersistedSettings(saved);
    }
    let last = snapshotStoreSettings();
    return useAppStore.subscribe((state) => {
      if (
        state.speedUnit === last.speedUnit &&
        state.magneticVariationRad === last.magneticVariationRad &&
        state.graphicsQuality === last.graphicsQuality &&
        state.audioVolume === last.audioVolume &&
        state.weatherPreset === last.weatherPreset
      ) {
        return;
      }
      last = {
        speedUnit: state.speedUnit,
        magneticVariationRad: state.magneticVariationRad,
        graphicsQuality: state.graphicsQuality,
        audioVolume: state.audioVolume,
        weatherPreset: state.weatherPreset,
      };
      savePersistedSettings(last);
    });
  }, []);
}

/** Launches one of the 3 curated offline-ready client demonstration packs atomically. */
export function launchDemoPack(pack: DemoPackId): void {
  const store = useAppStore.getState();
  if (pack === "regatta") {
    const rival = createDemoComparisonTrack();
    store.upsertPersistedDataset(rival);
    const builtinId = store.builtinDataset?.meta.id;
    if (builtinId) selectTrackDataset(builtinId);
    else switchMode("replay");
    const next = useAppStore.getState();
    next.setComparisonTracks([
      {
        datasetId: rival.meta.id,
        label: resolveDatasetDisplayName(rival.meta, getActiveLocale()),
        color: "#f59e0b",
        alignment: "timestamp",
        isGhost: true,
      },
    ]);
    next.setGhostDatasetId(rival.meta.id);
    next.setTacticalChartOpen(true);
    next.setAnalyticsDrawerOpen(true);
    next.setVoyageLibraryOpen(false);
    next.setTrainingPanelOpen(false);
    return;
  }
  if (pack === "live") {
    store.setAnalyticsDrawerOpen(false);
    store.setVoyageLibraryOpen(false);
    store.setTrainingPanelOpen(false);
    store.setTacticalChartOpen(true);
    liveController.startSimulated(5);
    return;
  }
  // Demo Pack #3: Windward-Leeward Training Assessment with Coach Ghost Boat enabled.
  store.setAnalyticsDrawerOpen(false);
  store.setVoyageLibraryOpen(false);
  store.setTacticalChartOpen(true);
  trainingController.startMission("windward-leeward", { useCoachGhost: true });
}

/** Zone 3: Prominent Cyan-Gold 30s Auto Showcase CTA + attached Demo Packs chevron dropdown. */
function ShowcaseAndDemoMenu({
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
        <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 fill-amber-300" aria-hidden="true">
          <path d="M8 1.2 9.6 5.6 14 7.2 9.6 8.8 8 13.2 6.4 8.8 2 7.2 6.4 5.6Z" />
          <circle cx="12.8" cy="3.2" r="1.1" />
        </svg>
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
        <svg
          viewBox="0 0 16 16"
          className={`size-3 fill-none stroke-current transition-transform ${open ? "rotate-180" : ""}`}
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4.5 6.5 8 10l3.5-3.5" />
        </svg>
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

function WeatherQuickSelect({ fullWidth = false }: { fullWidth?: boolean } = {}) {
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

function AudioToggle() {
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

function MoreMenu({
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
  const { t, i18n } = useTranslation();

  const tacticalChartOpen = useAppStore((state) => state.tacticalChartOpen);
  const setTacticalChartOpen = useAppStore((state) => state.setTacticalChartOpen);
  const setPresentationMode = useAppStore((state) => state.setPresentationMode);
  const shortcutHelpOpen = useAppStore((state) => state.shortcutHelpOpen);
  const setShortcutHelpOpen = useAppStore((state) => state.setShortcutHelpOpen);
  const settingsModalOpen = useAppStore((state) => state.settingsModalOpen);
  const setSettingsModalOpen = useAppStore((state) => state.setSettingsModalOpen);
  const mode = useAppStore((state) => state.mode);
  const chinese = normalizeLocale(i18n.language) === "zh-CN";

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
        <svg
          viewBox="0 0 16 16"
          className={`size-3 fill-none stroke-current transition-transform ${open ? "rotate-180" : ""}`}
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4.5 6.5 8 10l3.5-3.5" />
        </svg>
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
            <span className="font-mono text-[10px] text-slate-400">CSV / GPX</span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-testid="btn-toggle-chart"
            aria-pressed={tacticalChartOpen}
            onClick={() => {
              setTacticalChartOpen(!tacticalChartOpen);
              onClose();
            }}
            className={itemClass}
          >
            <span>{t("header.chart")}</span>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                tacticalChartOpen ? "bg-cyan-400/20 text-cyan-200" : "bg-white/5 text-slate-400"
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
            <span className="font-mono text-[11px] text-cyan-200">
              {t("header.switchLocaleShort")}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/** Compact zero-overflow header & collapsible drawer for tablet (< 1024px) and mobile (< 768px). */
function CompactResponsiveHeader({
  tier,
  menuOpen,
  onToggleMenu,
  onCloseMenu,
  simPanelOpen,
  chartVisible,
  onToggleSimPanel,
  onToggleVoyages,
  onToggleAnalytics,
  onToggleChart,
  onOpenImport,
  onOpenLiveConnect,
  onOpenOnboarding,
  onStartShowcaseTour,
  onLaunchDemoPack,
}: {
  tier: Exclude<ViewportTier, "desktop">;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  simPanelOpen: boolean;
  chartVisible: boolean;
  onToggleSimPanel: () => void;
  onToggleVoyages: () => void;
  onToggleAnalytics: () => void;
  onToggleChart: () => void;
  onOpenImport: () => void;
  onOpenLiveConnect: () => void;
  onOpenOnboarding: () => void;
  onStartShowcaseTour: () => void;
  onLaunchDemoPack: (pack: DemoPackId) => void;
}) {
  const { t, i18n } = useTranslation();
  const mode = useAppStore((state) => state.mode);
  const viewMode = useAppStore((state) => state.viewMode);
  const setViewMode = useAppStore((state) => state.setViewMode);
  const tourActive = useAppStore((state) => state.showcaseTourActive);
  const voyageCount = useAppStore((state) => state.datasetRegistry.length);
  const voyageLibraryOpen = useAppStore((state) => state.voyageLibraryOpen);
  const analyticsDrawerOpen = useAppStore((state) => state.analyticsDrawerOpen);
  const courseEditorOpen = useAppStore((state) => state.courseEditorOpen);
  const setCourseEditorOpen = useAppStore((state) => state.setCourseEditorOpen);
  const trainingPanelOpen = useAppStore((state) => state.trainingPanelOpen);
  const setTrainingPanelOpen = useAppStore((state) => state.setTrainingPanelOpen);
  const liveStatus = useAppStore((state) => state.liveStatus);
  const setPresentationMode = useAppStore((state) => state.setPresentationMode);
  const shortcutHelpOpen = useAppStore((state) => state.shortcutHelpOpen);
  const setShortcutHelpOpen = useAppStore((state) => state.setShortcutHelpOpen);
  const settingsModalOpen = useAppStore((state) => state.settingsModalOpen);
  const setSettingsModalOpen = useAppStore((state) => state.setSettingsModalOpen);
  const chinese = normalizeLocale(i18n.language) === "zh-CN";

  const drawerItemClass = `flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`;
  const drawerPillClass = (active: boolean) =>
    `flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium whitespace-nowrap transition-colors ${FOCUS_RING} ${
      active
        ? "border-cyan-300/45 bg-cyan-400/18 text-cyan-100"
        : "border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/10 hover:text-white"
    }`;

  return (
    <header
      data-testid="workbench-header"
      data-viewport-tier={tier}
      className={`glass-surface-1 pointer-events-auto relative ${Z_LAYER.HEADER} flex h-11 shrink-0 flex-nowrap items-center justify-between gap-1.5 rounded-xl px-2.5 sm:h-12`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 text-xs font-bold tracking-wider whitespace-nowrap text-slate-50">
          VELA-SIM
        </span>
        {tier === "mobile" ? (
          <div className="relative inline-flex h-8 min-w-0 max-w-[8.75rem] items-center rounded-lg border border-white/12 bg-white/[0.05]">
            <select
              data-testid="mobile-mode-select"
              aria-label={t("mode.label")}
              value={mode}
              onChange={(event) => switchMode(event.currentTarget.value as AppMode)}
              className={`h-full w-full min-w-0 cursor-pointer appearance-none truncate rounded-lg bg-transparent pr-6 pl-2.5 text-xs font-semibold text-slate-100 ${FOCUS_RING}`}
            >
              {APP_MODES.map((m) => (
                <option key={m} value={m} className="bg-slate-900 text-slate-100">
                  {t(`mode.${m}`)}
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
        ) : (
          <ModeSwitchBar />
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="btn-showcase-tour"
          aria-pressed={tourActive}
          aria-label={t("header.showcaseTour")}
          title={t("header.showcaseTour")}
          onClick={() => {
            onCloseMenu();
            if (tourActive) {
              showcaseTourController.stop();
            } else {
              onStartShowcaseTour();
            }
          }}
          className={`flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold whitespace-nowrap transition-all ${FOCUS_RING} ${
            tourActive
              ? "border-amber-300/70 bg-gradient-to-r from-cyan-400/35 to-amber-400/35 text-amber-100 shadow-[0_0_16px_rgba(34,211,238,0.35)]"
              : "border-cyan-300/45 bg-gradient-to-r from-cyan-400/20 via-sky-400/18 to-amber-400/22 text-cyan-50 hover:border-amber-300/60"
          }`}
        >
          <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 fill-amber-300" aria-hidden="true">
            <path d="M8 1.2 9.6 5.6 14 7.2 9.6 8.8 8 13.2 6.4 8.8 2 7.2 6.4 5.6Z" />
            <circle cx="12.8" cy="3.2" r="1.1" />
          </svg>
          {tier === "tablet" && <span>{t("header.showcaseTour")}</span>}
        </button>

        <div data-header-menu-root="mobile" className="relative">
          <button
            type="button"
            data-testid="btn-mobile-menu"
            aria-expanded={menuOpen}
            aria-label={t("header.menu")}
            onClick={onToggleMenu}
            className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${FOCUS_RING} ${
              menuOpen
                ? "border-cyan-300/45 bg-cyan-400/18 text-cyan-100"
                : "border-white/12 bg-white/[0.05] text-slate-200 hover:bg-white/10 hover:text-white"
            }`}
          >
            <svg
              viewBox="0 0 16 16"
              className="size-4 fill-none stroke-current"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              {menuOpen ? (
                <path d="M4 4l8 8M12 4l-8 8" />
              ) : (
                <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
              )}
            </svg>
            {tier === "tablet" && <span>{t("header.menu")}</span>}
          </button>

          {menuOpen && (
            <div
              role="menu"
              data-testid="mobile-menu-drawer"
              data-header-menu-open="true"
              className={`glass-surface-3 animate-panel-in absolute top-10 right-0 ${Z_LAYER.HEADER_MENU} max-h-[calc(100dvh-4.5rem)] w-[min(19rem,calc(100vw-1.5rem))] space-y-2 overflow-y-auto rounded-2xl p-2.5`}
            >
              {/* View Mode Switcher */}
              <div className="rounded-lg border border-white/10 bg-white/[0.04] p-0.5">
                <SegmentedControl
                  label={t("header.viewMode")}
                  testIdPrefix="btn-view"
                  options={VIEW_MODES.map((value) => ({
                    value,
                    label: t(value === "showcase" ? "header.viewShowcase" : "header.viewPro"),
                  }))}
                  value={viewMode}
                  onChange={setViewMode}
                  fullWidth
                  compact
                />
              </div>

              {/* Mode Context Actions */}
              {mode === "replay" && (
                <div className="space-y-1.5">
                  <DatasetSourceBadge />
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      data-testid="btn-toggle-voyages"
                      aria-pressed={voyageLibraryOpen}
                      onClick={() => {
                        onToggleVoyages();
                        onCloseMenu();
                      }}
                      className={drawerPillClass(voyageLibraryOpen)}
                    >
                      <span>{t("header.voyages")}</span>
                      {voyageCount > 0 && (
                        <span className="font-mono text-[10px] opacity-75">{voyageCount}</span>
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid="btn-toggle-analytics"
                      aria-pressed={analyticsDrawerOpen}
                      onClick={() => {
                        onToggleAnalytics();
                        onCloseMenu();
                      }}
                      className={drawerPillClass(analyticsDrawerOpen)}
                    >
                      {t("header.analytics")}
                    </button>
                  </div>
                </div>
              )}

              {mode === "simulation" && (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    data-testid="btn-open-courses"
                    aria-pressed={courseEditorOpen}
                    onClick={() => {
                      setCourseEditorOpen(!courseEditorOpen);
                      onCloseMenu();
                    }}
                    className={drawerPillClass(courseEditorOpen)}
                  >
                    {t("header.courses")}
                  </button>
                  <button
                    type="button"
                    data-testid="btn-toggle-physics-lab"
                    aria-pressed={simPanelOpen}
                    onClick={() => {
                      onToggleSimPanel();
                      onCloseMenu();
                    }}
                    className={drawerPillClass(simPanelOpen)}
                  >
                    {t("header.physicsLab")}
                  </button>
                </div>
              )}

              {mode === "training" && (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    data-testid="btn-open-missions"
                    aria-pressed={trainingPanelOpen}
                    onClick={() => {
                      setTrainingPanelOpen(!trainingPanelOpen);
                      onCloseMenu();
                    }}
                    className={drawerPillClass(trainingPanelOpen)}
                  >
                    {t("header.missions")}
                  </button>
                  <button
                    type="button"
                    data-testid="btn-open-courses"
                    aria-pressed={courseEditorOpen}
                    onClick={() => {
                      setCourseEditorOpen(!courseEditorOpen);
                      onCloseMenu();
                    }}
                    className={drawerPillClass(courseEditorOpen)}
                  >
                    {t("header.courses")}
                  </button>
                </div>
              )}

              {mode === "live" && (
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    data-testid="btn-open-live-connect"
                    onClick={() => {
                      onOpenLiveConnect();
                      onCloseMenu();
                    }}
                    className={drawerPillClass(liveStatus !== "disconnected")}
                  >
                    <span className={`size-1.5 rounded-full ${liveStatusDotClass(liveStatus)}`} />
                    <span>{t("header.liveConnect")}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="btn-toggle-voyages"
                    aria-pressed={voyageLibraryOpen}
                    onClick={() => {
                      onToggleVoyages();
                      onCloseMenu();
                    }}
                    className={drawerPillClass(voyageLibraryOpen)}
                  >
                    {t("header.voyages")}
                  </button>
                </div>
              )}

              {/* Weather & Audio Row */}
              <div className="flex items-center gap-1.5 border-y border-white/10 py-2">
                <WeatherQuickSelect fullWidth />
                <AudioToggle />
              </div>

              {/* Utility Actions */}
              <div className="space-y-0.5">
                <button
                  type="button"
                  role="menuitem"
                  data-testid="btn-open-onboarding"
                  onClick={() => {
                    onOpenOnboarding();
                    onCloseMenu();
                  }}
                  className={drawerItemClass}
                >
                  <span>{t("header.quickGuide")}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-testid="btn-open-import"
                  onClick={() => {
                    onOpenImport();
                    onCloseMenu();
                  }}
                  className={drawerItemClass}
                >
                  <span>{t("header.import")}</span>
                  <span className="font-mono text-[10px] text-slate-400">CSV / GPX</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-testid="btn-toggle-chart"
                  aria-pressed={chartVisible}
                  onClick={() => {
                    onToggleChart();
                    onCloseMenu();
                  }}
                  className={drawerItemClass}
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
                    onCloseMenu();
                  }}
                  className={drawerItemClass}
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
                    onCloseMenu();
                  }}
                  className={drawerItemClass}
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
                    onCloseMenu();
                  }}
                  className={drawerItemClass}
                >
                  <span>{t("header.settings")}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-testid="btn-toggle-locale"
                  aria-label={t("header.switchLanguage")}
                  onClick={() => {
                    setAppLocale(chinese ? "en" : "zh-CN");
                    onCloseMenu();
                  }}
                  className={drawerItemClass}
                >
                  <span>{t("settings.language")}</span>
                  <span className="font-mono text-[11px] text-cyan-200">
                    {t("header.switchLocaleShort")}
                  </span>
                </button>
              </div>

              {/* Demo Packs */}
              <div className="space-y-0.5 border-t border-white/10 pt-1.5">
                <div className="px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-slate-400">
                  {t("header.demoPacksMenu")}
                </div>
                {DEMO_PACK_ITEMS.map(({ id, titleKey }) => (
                  <button
                    key={id}
                    type="button"
                    role="menuitem"
                    data-testid={`btn-demo-${id}`}
                    onClick={() => {
                      onLaunchDemoPack(id);
                      onCloseMenu();
                    }}
                    className={drawerItemClass}
                  >
                    <span className="truncate">{t(titleKey)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function AudioUnlockInvite() {
  const { t } = useTranslation();
  const audioEnabled = useAppStore((state) => state.audioEnabled);
  const audioStatus = useAppStore((state) => state.audioStatus);
  const audioPromptDismissed = useAppStore((state) => state.audioPromptDismissed);
  const setAudioEnabled = useAppStore((state) => state.setAudioEnabled);
  const dismissAudioPrompt = useAppStore((state) => state.dismissAudioPrompt);

  if (audioEnabled || audioPromptDismissed || audioStatus === "unsupported") return null;

  return (
    <div
      data-testid="audio-unlock-invite"
      className="glass-surface-2 animate-panel-in pointer-events-auto inline-flex items-center gap-1.5 rounded-full py-1 pr-1.5 pl-2.5 text-xs text-slate-100"
    >
      <button
        type="button"
        data-testid="btn-audio-unlock-invite"
        onClick={() => {
          setAudioEnabled(true);
          dismissAudioPrompt();
        }}
        className={`inline-flex cursor-pointer items-center gap-1.5 font-medium text-cyan-100 transition-colors hover:text-white ${FOCUS_RING}`}
      >
        <svg
          viewBox="0 0 16 16"
          className="size-3.5 shrink-0 fill-none stroke-cyan-300"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 6h2.75L8.5 3.25v9.5L5.25 10H2.5z" />
          <path d="M10.75 5.75a3.2 3.2 0 0 1 0 4.5" />
          <path d="M12.75 3.75a6 6 0 0 1 0 8.5" />
        </svg>
        <span>{t("header.audioInvite")}</span>
      </button>
      <button
        type="button"
        data-testid="btn-dismiss-audio-invite"
        aria-label={t("header.audioInviteDismiss")}
        onClick={dismissAudioPrompt}
        className={`grid size-5 cursor-pointer place-items-center rounded-full text-slate-400 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
      >
        ×
      </button>
    </div>
  );
}

function SceneLoadingPill() {
  const { t } = useTranslation();
  const sceneReady = useAppStore((state) => state.sceneReady);
  if (sceneReady) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="scene-loading-pill"
      className="glass-surface-1 pointer-events-none inline-flex items-center gap-2 rounded-full border border-cyan-300/30 px-3.5 py-1.5 text-xs font-medium text-cyan-100"
    >
      <span
        aria-hidden="true"
        className="size-2.5 animate-spin rounded-full border-2 border-cyan-300/30 border-t-cyan-300 motion-reduce:animate-none"
      />
      <span>{t("scene.loading")}</span>
    </div>
  );
}

function PhysicsEngineStatusPill() {
  const { t } = useTranslation();
  const status = useAppStore((state) => state.physicsEngineStatus);
  if (status !== "loading" && status !== "error") return null;

  if (status === "loading") {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="physics-status-pill"
        data-status="loading"
        className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-cyan-300/30 bg-slate-950/78 px-3.5 py-1.5 text-xs font-medium text-cyan-100 shadow-lg backdrop-blur-md"
      >
        <span
          aria-hidden="true"
          className="size-2.5 animate-spin rounded-full border-2 border-cyan-300/30 border-t-cyan-300 motion-reduce:animate-none"
        />
        <span>{t("physics.loading")}</span>
      </div>
    );
  }

  return (
    <div
      role="alert"
      data-testid="physics-status-pill"
      data-status="error"
      className="pointer-events-auto inline-flex items-center gap-3 rounded-xl border border-amber-400/40 bg-slate-950/85 px-3.5 py-2 text-xs text-amber-100 shadow-xl backdrop-blur-md"
    >
      <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 fill-amber-300" aria-hidden="true">
        <path d="M8 1.5 15 14H1L8 1.5zm-.8 4.2v3.8h1.6V5.7H7.2zm0 5v1.6h1.6v-1.6H7.2z" />
      </svg>
      <span className="font-medium">{t("physics.error")}</span>
      <button
        type="button"
        data-testid="btn-physics-return-replay"
        onClick={() => switchMode("replay")}
        className={`h-6 cursor-pointer rounded-md border border-amber-300/30 bg-amber-400/15 px-2.5 text-[11px] font-medium text-amber-50 transition-colors hover:bg-amber-400/25 ${FOCUS_RING}`}
      >
        {t("physics.returnToReplay")}
      </button>
    </div>
  );
}

/** Ultra-minimal corner telemetry watermark shown in full-bleed Presentation / Kiosk Mode. */
function PresentationOverlay() {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const magVarRad = useAppStore((state) => state.magneticVariationRad);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const setPresentationMode = useAppStore((state) => state.setPresentationMode);
  const polar = computePointPolarMetrics(frame, getVesselProfile(vesselProfileId));

  return (
    <div className="safe-hud-inset pointer-events-none fixed inset-0 z-10 flex flex-col justify-between sm:p-5">
      <div className="flex items-start justify-between">
        <span className="text-sm font-semibold tracking-widest text-slate-100/80 text-shadow-md">
          VELA-SIM
        </span>
        <button
          type="button"
          data-testid="btn-exit-presentation"
          onClick={() => setPresentationMode(false)}
          className={`pointer-events-auto h-7 cursor-pointer rounded-full border border-white/15 bg-slate-950/65 px-3 text-[11px] font-medium text-slate-200 backdrop-blur-md transition-colors hover:border-cyan-300/40 hover:text-white ${FOCUS_RING}`}
        >
          {t("header.exitPresentation")}
        </button>
      </div>

      <div className="flex justify-start">
        <div
          data-testid="presentation-watermark"
          className="pointer-events-none inline-flex items-baseline gap-4 rounded-xl border border-white/10 bg-slate-950/60 px-4 py-2.5 font-mono tabular-nums shadow-xl backdrop-blur-md"
        >
          <div>
            <span className="block font-sans text-[10px] text-slate-400">{t("hud.speed")}</span>
            <span className="text-xl font-semibold text-slate-50">
              {formatSpeedWithUnit(frame.sogMps, speedUnit, 1, locale)}
            </span>
          </div>
          <div className="h-6 w-px bg-white/10" />
          <div>
            <span className="block font-sans text-[10px] text-slate-400">{t("hud.heading")}</span>
            <span className="text-xl font-semibold text-slate-50">
              {formatBearingWithRef(frame.headingRad, magVarRad, locale)}
            </span>
          </div>
          <div className="h-6 w-px bg-white/10" />
          <div>
            <span className="block font-sans text-[10px] text-slate-400">{t("hud.polarEff")}</span>
            <span className="text-xl font-semibold text-cyan-200">
              {polar.polarEfficiencyPct === null
                ? t("hud.polarNa")
                : formatPolarEfficiency(polar.polarEfficiencyPct)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Bottom bar for Training mode: Tactile Helm + viewport controls & mission status (NEVER RecordBar!). */
function TrainingBottomBar({
  simPanelOpen,
  onToggleSimPanel,
}: {
  simPanelOpen: boolean;
  onToggleSimPanel: () => void;
}) {
  const { t } = useTranslation();
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const isRecording = useAppStore((state) => state.isRecording);
  return (
    <div
      role="region"
      aria-label={t("training.hallTitle")}
      data-testid="training-bottom-bar"
      className="glass-surface-2 pointer-events-auto w-full max-w-4xl space-y-2 rounded-2xl px-2.5 py-2 text-slate-100 sm:px-3.5 sm:py-2.5"
    >
      <TactileHelmBar simPanelOpen={simPanelOpen} onToggleSimPanel={onToggleSimPanel} />
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-white/10 pt-2 sm:gap-x-3">
        <div className="flex min-w-0 items-center gap-2 text-xs text-slate-300">
          {activeMissionId !== null && (
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${isRecording ? "bg-cyan-300" : "bg-emerald-400"}`}
            />
          )}
          <span className="truncate font-medium text-slate-200">
            {activeMissionId !== null
              ? t(`training.mission.${activeMissionId}`)
              : t("training.previewBanner")}
          </span>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:gap-2">
          <ViewportControls />
        </div>
      </div>
    </div>
  );
}

/** Drives the pure training mission state machine at 12Hz even while in Presentation Mode. */
function useTrainingMissionTicker(): void {
  const mode = useAppStore((state) => state.mode);
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const missionStatus = useAppStore((state) => state.missionStatus);

  useEffect(() => {
    if (mode !== "training" || activeMissionId === null) return;
    if (missionStatus !== "running" && missionStatus !== "completed") return;
    const interval = setInterval(() => {
      trainingController.tickMission();
    }, 1000 / 12);
    return () => clearInterval(interval);
  }, [mode, activeMissionId, missionStatus]);
}

export function HudRoot() {
  useBootstrapBuiltinTrack();
  useSettingsPersistence();
  useWorkbenchShortcuts();
  useTrainingMissionTicker();
  const libraryStatus = useVoyageLibrary();
  const isCoarsePointer = useIsCoarsePointer();
  const { t } = useTranslation();

  const [importing, setImporting] = useState(false);
  const [liveModalOpen, setLiveModalOpen] = useState(false);
  const [openHeaderMenu, setOpenHeaderMenu] = useState<HeaderMenuId>(null);
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(() => !hasDismissedOnboarding());
  const [mobileHudExpanded, setMobileHudExpanded] = useState(false);
  const [mobileChartOpen, setMobileChartOpen] = useState(false);
  const [simPanelOverride, setSimPanelOverride] = useState<{
    readonly forViewMode: ViewMode;
    readonly open: boolean;
  } | null>(null);

  const viewportTier = useViewportTier((nextTier) => {
    setOpenHeaderMenu(null);
    if (nextTier !== "mobile") return;
    setMobileHudExpanded(false);
    setMobileChartOpen(false);
    const state = useAppStore.getState();
    setSimPanelOverride({ forViewMode: state.viewMode, open: false });
    if (state.voyageLibraryOpen && state.analyticsDrawerOpen) {
      state.setVoyageLibraryOpen(false);
    }
  });

  const mode = useAppStore((state) => state.mode);
  const viewMode = useAppStore((state) => state.viewMode);
  const setViewMode = useAppStore((state) => state.setViewMode);
  const presentationMode = useAppStore((state) => state.presentationMode);
  const simulating = mode === "simulation" || mode === "training";
  const hudVisible = useAppStore((state) => state.layers.hud);
  const setLayers = useAppStore((state) => state.setLayers);
  const liveStatus = useAppStore((state) => state.liveStatus);
  const voyageCount = useAppStore((state) => state.datasetRegistry.length);
  const voyageLibraryOpen = useAppStore((state) => state.voyageLibraryOpen);
  const setVoyageLibraryOpen = useAppStore((state) => state.setVoyageLibraryOpen);
  const analyticsDrawerOpen = useAppStore((state) => state.analyticsDrawerOpen);
  const setAnalyticsDrawerOpen = useAppStore((state) => state.setAnalyticsDrawerOpen);
  const tacticalChartOpen = useAppStore((state) => state.tacticalChartOpen);
  const setTacticalChartOpen = useAppStore((state) => state.setTacticalChartOpen);
  const courseEditorOpen = useAppStore((state) => state.courseEditorOpen);
  const setCourseEditorOpen = useAppStore((state) => state.setCourseEditorOpen);
  const scorecardModalOpen = useAppStore((state) => state.scorecardModalOpen);
  const setScorecardModalOpen = useAppStore((state) => state.setScorecardModalOpen);
  const trainingPanelOpen = useAppStore((state) => state.trainingPanelOpen);
  const setTrainingPanelOpen = useAppStore((state) => state.setTrainingPanelOpen);
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const settingsModalOpen = useAppStore((state) => state.settingsModalOpen);
  const setSettingsModalOpen = useAppStore((state) => state.setSettingsModalOpen);
  const shortcutHelpOpen = useAppStore((state) => state.shortcutHelpOpen);
  const setShortcutHelpOpen = useAppStore((state) => state.setShortcutHelpOpen);

  const isMobile = viewportTier === "mobile";
  const isCompactHeader = viewportTier !== "desktop";
  const mobileAnalyticsActive = mode === "replay" && analyticsDrawerOpen;

  const isMobileRef = useRef(isMobile);
  useEffect(() => {
    isMobileRef.current = isMobile;
  }, [isMobile]);

  // In Showcase mode (and on mobile), SimControlPanel defaults collapsed so the 3D boat breathes.
  const simPanelOpen =
    simPanelOverride !== null && simPanelOverride.forViewMode === viewMode
      ? simPanelOverride.open
      : viewMode === "pro" && !isMobile;

  const showSimControlPanel = simulating && (!isMobile || simPanelOpen);

  // Enforce mobile single-panel exclusivity reactively even if store flags change externally (e.g. Demo Packs / Tour).
  const showTacticalChart = isMobile
    ? mobileChartOpen &&
      tacticalChartOpen &&
      !mobileAnalyticsActive &&
      !voyageLibraryOpen &&
      !mobileHudExpanded &&
      !showSimControlPanel
    : tacticalChartOpen;

  const effectiveMobileHudExpanded =
    isMobile &&
    mobileHudExpanded &&
    !mobileAnalyticsActive &&
    !voyageLibraryOpen &&
    !showTacticalChart &&
    !showSimControlPanel;

  const hasMobileSidePanelOpen =
    effectiveMobileHudExpanded ||
    showTacticalChart ||
    showSimControlPanel ||
    voyageLibraryOpen ||
    mobileAnalyticsActive;

  const showOnboardingCard = onboardingOpen && !(isMobile && hasMobileSidePanelOpen);
  const hideMobileAudioInvite =
    isMobile && (hasMobileSidePanelOpen || (mode === "training" && activeMissionId !== null));

  // Clear stale header menu when crossing desktop <-> compact breakpoints or entering Presentation Mode.
  const effectiveHeaderMenu: HeaderMenuId = presentationMode
    ? null
    : isCompactHeader
      ? openHeaderMenu === "mobile"
        ? "mobile"
        : null
      : openHeaderMenu === "mobile"
        ? null
        : openHeaderMenu;

  const hasOpenModalFlag =
    settingsModalOpen ||
    shortcutHelpOpen ||
    (!presentationMode &&
      (courseEditorOpen || scorecardModalOpen || trainingPanelOpen || importing || liveModalOpen));

  // Subscribe to external Zustand transitions so Presentation Mode clears open menus,
  // TacticalChart2D's internal Hide button keeps mobileChartOpen in sync, and external
  // mobile drawer/tour transitions collapse competing local mobile panels without effect-driven setState.
  useEffect(
    () =>
      useAppStore.subscribe((state, prev) => {
        if (state.presentationMode && !prev.presentationMode) {
          setOpenHeaderMenu(null);
        }
        if (!state.tacticalChartOpen && prev.tacticalChartOpen) {
          setMobileChartOpen(false);
        }
        const externalMobileTransition =
          (state.analyticsDrawerOpen && !prev.analyticsDrawerOpen) ||
          (state.voyageLibraryOpen && !prev.voyageLibraryOpen) ||
          (state.showcaseTourActive && !prev.showcaseTourActive);
        if (isMobileRef.current && externalMobileTransition) {
          setMobileHudExpanded(false);
          setMobileChartOpen(false);
          setSimPanelOverride(null);
        }
      }),
    [],
  );

  // Allow Escape to cancel in-flight local lazy modals (ImportModal / LiveConnectModal) while still suspended.
  useEffect(() => {
    if (presentationMode || (!importing && !liveModalOpen)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("dialog[open]") !== null) return;
      event.stopImmediatePropagation();
      setImporting(false);
      setLiveModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [importing, liveModalOpen, presentationMode]);

  // Unified outside-click & Escape dismissal for mutually exclusive header dropdowns / mobile drawer.
  useEffect(() => {
    if (effectiveHeaderMenu === null || presentationMode) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-header-menu-root]")) return;
      setOpenHeaderMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("dialog[open]") !== null || hasOpenModalFlag) return;
      event.stopPropagation();
      setOpenHeaderMenu(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [effectiveHeaderMenu, hasOpenModalFlag, presentationMode]);

  // Single-layer Escape dismissal for OnboardingCard (strictly below dialogs & header menus/popovers,
  // strictly above Showcase Tour and Presentation Mode so Escape closes ONLY the card).
  useEffect(() => {
    if (!showOnboardingCard || presentationMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("dialog[open]") !== null || hasOpenModalFlag) return;
      if (document.querySelector('[data-header-menu-open="true"]') !== null) return;
      if (document.querySelector('[data-viewport-popover-open="true"]') !== null) return;
      event.stopPropagation();
      markOnboardingDismissed();
      setOnboardingOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [showOnboardingCard, hasOpenModalFlag, presentationMode]);

  function dismissOnboarding() {
    if (!onboardingOpen) return;
    markOnboardingDismissed();
    setOnboardingOpen(false);
  }

  function setSimPanelOpen(next: boolean) {
    setSimPanelOverride({ forViewMode: viewMode, open: next });
    if (next && isMobile) {
      dismissOnboarding();
      setMobileHudExpanded(false);
      setMobileChartOpen(false);
      setVoyageLibraryOpen(false);
      setAnalyticsDrawerOpen(false);
    }
  }

  function toggleSimPanelOpen() {
    setSimPanelOpen(!simPanelOpen);
  }

  function handleMobileHudExpandedChange(next: boolean) {
    setMobileHudExpanded(next);
    if (next && isMobile) {
      dismissOnboarding();
      setMobileChartOpen(false);
      setSimPanelOverride({ forViewMode: viewMode, open: false });
      setVoyageLibraryOpen(false);
      setAnalyticsDrawerOpen(false);
    }
  }

  function handleToggleChart() {
    if (!isMobile) {
      setTacticalChartOpen(!tacticalChartOpen);
      return;
    }
    if (showTacticalChart) {
      setMobileChartOpen(false);
      return;
    }
    dismissOnboarding();
    setMobileChartOpen(true);
    setTacticalChartOpen(true);
    setMobileHudExpanded(false);
    setSimPanelOverride({ forViewMode: viewMode, open: false });
    setVoyageLibraryOpen(false);
    setAnalyticsDrawerOpen(false);
  }

  function handleToggleVoyages() {
    const next = !voyageLibraryOpen;
    setVoyageLibraryOpen(next);
    if (next && isMobile) {
      dismissOnboarding();
      setMobileHudExpanded(false);
      setMobileChartOpen(false);
      setSimPanelOverride({ forViewMode: viewMode, open: false });
      setAnalyticsDrawerOpen(false);
    }
  }

  function handleToggleAnalytics() {
    const next = !analyticsDrawerOpen;
    setAnalyticsDrawerOpen(next);
    if (next && isMobile) {
      dismissOnboarding();
      setMobileHudExpanded(false);
      setMobileChartOpen(false);
      setSimPanelOverride({ forViewMode: viewMode, open: false });
      setVoyageLibraryOpen(false);
    }
  }

  function handleCompactStartTour() {
    dismissOnboarding();
    if (isMobile) {
      setMobileHudExpanded(false);
      setMobileChartOpen(false);
      setSimPanelOverride(null);
    }
    showcaseTourController.start();
  }

  function handleCompactDemoPack(pack: DemoPackId) {
    showcaseTourController.stop();
    dismissOnboarding();
    if (isMobile) {
      setMobileHudExpanded(false);
      setSimPanelOverride({ forViewMode: viewMode, open: false });
      setMobileChartOpen(pack === "live");
    }
    launchDemoPack(pack);
  }

  function handleOpenOnboarding() {
    if (isMobile) {
      setMobileHudExpanded(false);
      setMobileChartOpen(false);
      setSimPanelOverride({ forViewMode: viewMode, open: false });
      setVoyageLibraryOpen(false);
      setAnalyticsDrawerOpen(false);
    }
    setOnboardingOpen(true);
  }

  if (presentationMode) {
    return (
      <>
        <PresentationOverlay />
        <LazySlot active={shortcutHelpOpen} onError={() => setShortcutHelpOpen(false)}>
          <LazyShortcutHelpModal />
        </LazySlot>
        <LazySlot active={settingsModalOpen} onError={() => setSettingsModalOpen(false)}>
          <LazySettingsModal />
        </LazySlot>
      </>
    );
  }

  return (
    <div className="safe-hud-inset pointer-events-none fixed inset-0 z-10 flex flex-col gap-2 sm:gap-2.5">
      {/* Desktop (>= 1024px): 6-zone zero-wrap broadcast header; Tablet/Mobile (< 1024px): compact zero-overflow header */}
      {viewportTier === "desktop" ? (
        <header
          data-testid="workbench-header"
          data-viewport-tier="desktop"
          className={`glass-surface-1 pointer-events-auto relative ${Z_LAYER.HEADER} flex h-12 shrink-0 flex-nowrap items-center justify-between gap-1.5 rounded-xl px-2 xl:gap-2 xl:px-2.5`}
        >
          {/* Zone 1 + Zone 2: Brand & 4-Mode Segmented Control */}
          <div className="flex shrink-0 items-center gap-1.5 xl:gap-2.5">
            <span className="text-xs font-bold tracking-wider whitespace-nowrap text-slate-50 xl:text-sm">
              VELA-SIM
            </span>
            <ModeSwitchBar />
          </div>

          {/* Zone 3: Primary Cyan-Gold 30s Auto Showcase CTA + Demo Packs dropdown */}
          <ShowcaseAndDemoMenu
            open={effectiveHeaderMenu === "demo"}
            onToggle={() => setOpenHeaderMenu((cur) => (cur === "demo" ? null : "demo"))}
            onClose={() => setOpenHeaderMenu(null)}
            onDismissOnboarding={dismissOnboarding}
          />

          {/* Zone 4 + Zone 5 + Zone 6: View Toggle, Context Pills (max 2), Utility Cluster */}
          <div className="flex shrink-0 flex-nowrap items-center gap-1 xl:gap-1.5">
            <div className="shrink-0 rounded-lg border border-white/10 bg-white/[0.04] p-0.5">
              <SegmentedControl
                label={t("header.viewMode")}
                testIdPrefix="btn-view"
                options={VIEW_MODES.map((value) => ({
                  value,
                  label: t(value === "showcase" ? "header.viewShowcase" : "header.viewPro"),
                }))}
                value={viewMode}
                onChange={setViewMode}
                compact
              />
            </div>

            <div className="mx-0.5 hidden h-4 w-px shrink-0 bg-white/10 xl:block" />

            {/* Zone 5: Strictly context-aware pills (max 2 per mode) */}
            {mode === "replay" && (
              <>
                <button
                  type="button"
                  data-testid="btn-toggle-voyages"
                  aria-pressed={voyageLibraryOpen}
                  onClick={() => setVoyageLibraryOpen(!voyageLibraryOpen)}
                  className={voyageLibraryOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
                >
                  {t("header.voyages")}
                  {voyageCount > 0 && (
                    <span className="ml-1 font-mono text-[10px] opacity-75">{voyageCount}</span>
                  )}
                </button>
                <button
                  type="button"
                  data-testid="btn-toggle-analytics"
                  aria-pressed={analyticsDrawerOpen}
                  onClick={() => setAnalyticsDrawerOpen(!analyticsDrawerOpen)}
                  className={analyticsDrawerOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
                >
                  {t("header.analytics")}
                </button>
              </>
            )}

            {mode === "simulation" && (
              <>
                <button
                  type="button"
                  data-testid="btn-open-courses"
                  aria-pressed={courseEditorOpen}
                  onClick={() => setCourseEditorOpen(!courseEditorOpen)}
                  className={courseEditorOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
                >
                  {t("header.courses")}
                </button>
                <button
                  type="button"
                  data-testid="btn-toggle-physics-lab"
                  aria-pressed={simPanelOpen}
                  onClick={toggleSimPanelOpen}
                  className={simPanelOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
                >
                  {t("header.physicsLab")}
                </button>
              </>
            )}

            {mode === "training" && (
              <>
                <button
                  type="button"
                  data-testid="btn-open-missions"
                  aria-pressed={trainingPanelOpen}
                  onClick={() => setTrainingPanelOpen(!trainingPanelOpen)}
                  className={trainingPanelOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
                >
                  {t("header.missions")}
                </button>
                <button
                  type="button"
                  data-testid="btn-open-courses"
                  aria-pressed={courseEditorOpen}
                  onClick={() => setCourseEditorOpen(!courseEditorOpen)}
                  className={courseEditorOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
                >
                  {t("header.courses")}
                </button>
              </>
            )}

            {mode === "live" && (
              <>
                <button
                  type="button"
                  data-testid="btn-open-live-connect"
                  onClick={() => setLiveModalOpen(true)}
                  className={`${liveStatus !== "disconnected" ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON} inline-flex items-center gap-1.5`}
                >
                  <span className={`size-1.5 rounded-full ${liveStatusDotClass(liveStatus)}`} />
                  {t("header.liveConnect")}
                </button>
                <button
                  type="button"
                  data-testid="btn-toggle-voyages"
                  aria-pressed={voyageLibraryOpen}
                  onClick={() => setVoyageLibraryOpen(!voyageLibraryOpen)}
                  className={voyageLibraryOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
                >
                  {t("header.voyages")}
                </button>
              </>
            )}

            <div className="mx-0.5 hidden h-4 w-px shrink-0 bg-white/10 xl:block" />

            {/* Zone 6: Utility cluster (Weather, Audio, More ▾) */}
            <WeatherQuickSelect />
            <AudioToggle />
            <MoreMenu
              open={effectiveHeaderMenu === "more"}
              onToggle={() => setOpenHeaderMenu((cur) => (cur === "more" ? null : "more"))}
              onClose={() => setOpenHeaderMenu(null)}
              onOpenImport={() => setImporting(true)}
              onOpenOnboarding={handleOpenOnboarding}
            />
          </div>
        </header>
      ) : (
        <CompactResponsiveHeader
          tier={viewportTier}
          menuOpen={effectiveHeaderMenu === "mobile"}
          onToggleMenu={() => setOpenHeaderMenu((cur) => (cur === "mobile" ? null : "mobile"))}
          onCloseMenu={() => setOpenHeaderMenu(null)}
          simPanelOpen={simPanelOpen}
          chartVisible={showTacticalChart}
          onToggleSimPanel={toggleSimPanelOpen}
          onToggleVoyages={handleToggleVoyages}
          onToggleAnalytics={handleToggleAnalytics}
          onToggleChart={handleToggleChart}
          onOpenImport={() => setImporting(true)}
          onOpenLiveConnect={() => setLiveModalOpen(true)}
          onOpenOnboarding={handleOpenOnboarding}
          onStartShowcaseTour={handleCompactStartTour}
          onLaunchDemoPack={handleCompactDemoPack}
        />
      )}

      {/* Independent Floating Status Stack (z-25: visible even when TelemetryHud is hidden or scrolled) */}
      <div
        data-testid="floating-status-stack"
        className={`pointer-events-none absolute top-[4.5rem] left-1/2 ${Z_LAYER.FLOATING_ALERT} flex -translate-x-1/2 flex-col items-center gap-2`}
      >
        <SceneLoadingPill />
        {simulating && <PhysicsEngineStatusPill />}
        <CollisionNotice />
      </div>

      {/* Main 3D Stage Overlay (z-10) */}
      <div className={`relative ${Z_LAYER.STAGE} min-h-0 flex-1`}>
        {/* ZERO-Overlap Left Column: TelemetryHud + VoyageLibraryDrawer + OnboardingCard / AudioUnlockInvite */}
        <div
          data-testid="hud-left-column"
          className="pointer-events-none absolute top-0 bottom-0 left-0 flex max-h-full max-w-full flex-col items-start justify-between gap-2"
        >
          <div
            className={`flex min-h-0 max-w-full flex-1 items-start ${
              isMobile ? "flex-col gap-2" : "gap-3"
            }`}
          >
            {hudVisible ? (
              <TelemetryHud
                mobileCompact={isMobile}
                mobileExpanded={effectiveMobileHudExpanded}
                onMobileExpandedChange={handleMobileHudExpandedChange}
              />
            ) : (
              <button
                type="button"
                data-testid="btn-restore-hud"
                onClick={() => setLayers({ hud: true })}
                className="glass-surface-1 pointer-events-auto h-8 cursor-pointer rounded-lg px-3 text-xs font-medium text-slate-200 transition-colors outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-300"
              >
                {t("header.showHud")}
              </button>
            )}
            <LazySlot active={voyageLibraryOpen} onError={() => setVoyageLibraryOpen(false)}>
              <LazyVoyageLibraryDrawer persistent={libraryStatus.persistent} />
            </LazySlot>
          </div>
          <div className="shrink-0">
            {showOnboardingCard ? (
              <OnboardingCard
                isTouch={viewportTier !== "desktop" || isCoarsePointer}
                onClose={() => setOnboardingOpen(false)}
              />
            ) : !hideMobileAudioInvite ? (
              <AudioUnlockInvite />
            ) : null}
          </div>
        </div>

        {/* ZERO-Overlap Right Column: TrainingMissionHud + SimControlPanel + TacticalChart2D */}
        <div
          data-testid="hud-right-column"
          className={`pointer-events-none absolute right-0 bottom-0 flex max-h-full max-w-full flex-col items-end justify-between gap-2 ${
            isMobile ? "top-10" : "top-0"
          }`}
        >
          <div className="flex min-h-0 max-w-full flex-1 flex-col items-end gap-2">
            <LazySlot active={mode === "training" && activeMissionId !== null}>
              <LazyTrainingMissionHud />
            </LazySlot>
            <LazySlot
              active={showSimControlPanel}
              resetKey={simPanelOpen}
              onError={() => setSimPanelOpen(false)}
            >
              <LazySimControlPanel expanded={simPanelOpen} onExpandedChange={setSimPanelOpen} />
            </LazySlot>
          </div>
          {showTacticalChart && (
            <div className="flex max-h-full min-h-0 max-w-full shrink-0 flex-col items-end overflow-x-auto">
              <TacticalChart2D />
            </div>
          )}
        </div>
      </div>

      {/* Bottom Dock (z-20) */}
      <div
        data-testid="bottom-dock"
        className={`relative ${Z_LAYER.BOTTOM_DOCK} flex w-full shrink-0 flex-col items-center gap-1.5`}
      >
        <ShowcaseTourOverlay />
        {!(mode === "replay" && analyticsDrawerOpen) && <LiveStoryBanner />}
        <LazySlot
          active={mode === "replay" && analyticsDrawerOpen}
          onError={() => setAnalyticsDrawerOpen(false)}
        >
          <LazyVoyageChartsDrawer />
        </LazySlot>
        {mode === "live" ? (
          <LiveBar onConfigure={() => setLiveModalOpen(true)} />
        ) : mode === "training" ? (
          <TrainingBottomBar simPanelOpen={simPanelOpen} onToggleSimPanel={toggleSimPanelOpen} />
        ) : mode === "simulation" ? (
          <RecordBar simPanelOpen={simPanelOpen} onToggleSimPanel={toggleSimPanelOpen} />
        ) : (
          <TimelineBar />
        )}
      </div>

      <LazySlot active={importing} onError={() => setImporting(false)}>
        <LazyImportModal onClose={() => setImporting(false)} />
      </LazySlot>
      <LazySlot active={liveModalOpen} onError={() => setLiveModalOpen(false)}>
        <LazyLiveConnectModal onClose={() => setLiveModalOpen(false)} />
      </LazySlot>
      <LazySlot
        active={mode === "training" || trainingPanelOpen}
        resetKey={trainingPanelOpen}
        onError={() => setTrainingPanelOpen(false)}
      >
        <LazyMissionSelectionHallModal />
      </LazySlot>
      <LazySlot active={scorecardModalOpen} onError={() => setScorecardModalOpen(false)}>
        <LazyScorecardModal />
      </LazySlot>
      <LazySlot active={courseEditorOpen} onError={() => setCourseEditorOpen(false)}>
        <LazyCourseEditorModal />
      </LazySlot>
      <LazySlot active={settingsModalOpen} onError={() => setSettingsModalOpen(false)}>
        <LazySettingsModal />
      </LazySlot>
      <LazySlot active={shortcutHelpOpen} onError={() => setShortcutHelpOpen(false)}>
        <LazyShortcutHelpModal />
      </LazySlot>
    </div>
  );
}
