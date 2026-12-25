import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { createDemoComparisonTrack } from "@/adapters";
import type { WeatherPresetId } from "@/contracts";
import { computePointPolarMetrics, getVesselProfile } from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { CourseEditorModal } from "./components/CourseEditorModal";
import { ImportModal } from "./components/ImportModal";
import { LiveBar } from "./components/LiveBar";
import { LiveConnectModal, liveStatusDotClass } from "./components/LiveConnectModal";
import { DatasetSourceBadge, ModeSwitchBar } from "./components/ModeSwitchBar";
import { RecordBar } from "./components/RecordBar";
import { ScorecardModal } from "./components/ScorecardModal";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutHelpModal } from "./components/ShortcutHelpModal";
import { SimControlPanel } from "./components/SimControlPanel";
import { TacticalChart2D } from "./components/TacticalChart2D";
import { TelemetryHud, formatPolarEfficiency } from "./components/TelemetryHud";
import { TimelineBar } from "./components/TimelineBar";
import { TrainingMissionPanel } from "./components/TrainingMissionPanel";
import { VoyageChartsDrawer } from "./components/VoyageChartsDrawer";
import { VoyageLibraryDrawer } from "./components/VoyageLibraryDrawer";
import { FOCUS_RING, ViewportControls } from "./components/controls";
import { formatBearingWithRef, formatSpeedWithUnit } from "./format";
import { useBootstrapBuiltinTrack } from "./hooks/useBootstrapBuiltinTrack";
import { useVoyageLibrary } from "./hooks/useVoyageLibrary";
import { useWorkbenchShortcuts } from "./hooks/useWorkbenchShortcuts";
import { setAppLocale } from "./i18n";
import { liveController } from "./liveController";
import { selectTrackDataset, switchMode } from "./recording";
import {
  loadPersistedSettings,
  savePersistedSettings,
  snapshotStoreSettings,
} from "./settingsPersistence";
import { trainingController } from "./trainingController";

const HEADER_BUTTON_BASE = `pointer-events-auto h-7 cursor-pointer rounded-lg border bg-slate-950/72 text-xs font-medium whitespace-nowrap backdrop-blur-md transition-colors hover:text-white ${FOCUS_RING}`;
const HEADER_BUTTON = `${HEADER_BUTTON_BASE} border-white/10 px-2.5 text-slate-200`;
const HEADER_BUTTON_ACTIVE = `${HEADER_BUTTON_BASE} border-cyan-300/40 bg-cyan-400/15 px-2.5 text-cyan-100`;

const WEATHER_PRESETS: readonly WeatherPresetId[] = ["midday", "golden", "squall", "dusk"];

export type DemoPackId = "regatta" | "live" | "simulation";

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
        state.magneticVariationDeg === last.magneticVariationDeg &&
        state.graphicsQuality === last.graphicsQuality &&
        state.audioVolume === last.audioVolume &&
        state.weatherPreset === last.weatherPreset
      ) {
        return;
      }
      last = {
        speedUnit: state.speedUnit,
        magneticVariationDeg: state.magneticVariationDeg,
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
        label: rival.meta.name,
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

function DemoPacksMenu() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const items: readonly {
    readonly id: DemoPackId;
    readonly titleKey: "header.demoRegatta" | "header.demoLive" | "header.demoSim";
    readonly descKey: "header.demoRegattaDesc" | "header.demoLiveDesc" | "header.demoSimDesc";
  }[] = [
    { id: "regatta", titleKey: "header.demoRegatta", descKey: "header.demoRegattaDesc" },
    { id: "live", titleKey: "header.demoLive", descKey: "header.demoLiveDesc" },
    { id: "simulation", titleKey: "header.demoSim", descKey: "header.demoSimDesc" },
  ];

  return (
    <div className="pointer-events-auto relative">
      <button
        type="button"
        data-testid="btn-demo-packs"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={open ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
      >
        {t("header.demoPacks")}
      </button>
      {open && (
        <div
          role="menu"
          data-testid="demo-packs-menu"
          className="absolute top-9 left-0 z-30 w-72 rounded-xl border border-white/10 bg-slate-950/92 p-1.5 shadow-2xl backdrop-blur-xl"
        >
          {items.map(({ id, titleKey, descKey }) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              data-testid={`btn-demo-${id}`}
              onClick={() => {
                launchDemoPack(id);
                setOpen(false);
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

function WeatherQuickSelect() {
  const { t } = useTranslation();
  const weatherPreset = useAppStore((state) => state.weatherPreset);
  const setWeatherPreset = useAppStore((state) => state.setWeatherPreset);
  return (
    <select
      data-testid="header-weather-select"
      aria-label={t("header.weather")}
      value={weatherPreset}
      onChange={(event) => setWeatherPreset(event.currentTarget.value as WeatherPresetId)}
      className={`${HEADER_BUTTON} cursor-pointer px-2`}
    >
      {WEATHER_PRESETS.map((id) => (
        <option key={id} value={id} className="bg-slate-900 text-slate-100">
          {t(`weather.${id}`)}
        </option>
      ))}
    </select>
  );
}

function AudioToggle() {
  const { t } = useTranslation();
  const audioEnabled = useAppStore((state) => state.audioEnabled);
  const audioStatus = useAppStore((state) => state.audioStatus);
  const setAudioEnabled = useAppStore((state) => state.setAudioEnabled);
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
      onClick={() => setAudioEnabled(!audioEnabled)}
      className={`${HEADER_BUTTON_BASE} relative inline-flex items-center justify-center px-2 ${
        blocked || unsupported
          ? "border-amber-400/50 text-amber-200"
          : audioEnabled
            ? "border-cyan-300/40 text-cyan-200"
            : "border-white/10 text-slate-400"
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

function LocaleToggle() {
  const { t, i18n } = useTranslation();
  const chinese = i18n.language === "zh-CN";
  const inkOf = (active: boolean) => (active ? "text-slate-50" : "text-slate-400");
  return (
    <button
      type="button"
      data-testid="btn-toggle-locale"
      aria-label={t("header.switchLanguage")}
      onClick={() => setAppLocale(chinese ? "en" : "zh-CN")}
      className={HEADER_BUTTON}
    >
      <span className={inkOf(chinese)}>中</span> / <span className={inkOf(!chinese)}>EN</span>
    </button>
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
  const { t } = useTranslation();
  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const magVarDeg = useAppStore((state) => state.magneticVariationDeg);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const setPresentationMode = useAppStore((state) => state.setPresentationMode);
  const polar = computePointPolarMetrics(frame, getVesselProfile(vesselProfileId));

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-5">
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
              {formatSpeedWithUnit(frame.sogMps, speedUnit)}
            </span>
          </div>
          <div className="h-6 w-px bg-white/10" />
          <div>
            <span className="block font-sans text-[10px] text-slate-400">{t("hud.heading")}</span>
            <span className="text-xl font-semibold text-slate-50">
              {formatBearingWithRef(frame.headingRad, magVarDeg)}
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

/** Bottom bar for Training mode: viewport controls & mission status without RecordBar stop/start. */
function TrainingBottomBar() {
  const { t } = useTranslation();
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const isRecording = useAppStore((state) => state.isRecording);
  return (
    <div
      role="region"
      aria-label={t("training.hallTitle")}
      data-testid="training-bottom-bar"
      className="pointer-events-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-white/10 bg-slate-950/72 px-4 py-2.5 text-slate-100 shadow-2xl backdrop-blur-md"
    >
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
      <ViewportControls />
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
  const { t } = useTranslation();
  const [importing, setImporting] = useState(false);
  const [liveModalOpen, setLiveModalOpen] = useState(false);

  const mode = useAppStore((state) => state.mode);
  const presentationMode = useAppStore((state) => state.presentationMode);
  const setPresentationMode = useAppStore((state) => state.setPresentationMode);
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
  const trainingPanelOpen = useAppStore((state) => state.trainingPanelOpen);
  const setTrainingPanelOpen = useAppStore((state) => state.setTrainingPanelOpen);
  const settingsModalOpen = useAppStore((state) => state.settingsModalOpen);
  const setSettingsModalOpen = useAppStore((state) => state.setSettingsModalOpen);
  const shortcutHelpOpen = useAppStore((state) => state.shortcutHelpOpen);
  const setShortcutHelpOpen = useAppStore((state) => state.setShortcutHelpOpen);

  if (presentationMode) {
    return (
      <>
        <PresentationOverlay />
        {shortcutHelpOpen && <ShortcutHelpModal />}
        {settingsModalOpen && <SettingsModal />}
      </>
    );
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col gap-3 p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold tracking-wide text-slate-100 text-shadow-md">
            VELA-SIM
          </span>
          <DemoPacksMenu />
          <WeatherQuickSelect />
        </div>

        <ModeSwitchBar />

        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <DatasetSourceBadge />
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
          <button
            type="button"
            data-testid="btn-toggle-chart"
            aria-pressed={tacticalChartOpen}
            onClick={() => setTacticalChartOpen(!tacticalChartOpen)}
            className={tacticalChartOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
          >
            {t("header.chart")}
          </button>
          <button
            type="button"
            data-testid="btn-open-import"
            onClick={() => setImporting(true)}
            className={HEADER_BUTTON}
          >
            {t("header.import")}
          </button>
          <button
            type="button"
            data-testid="btn-open-live-connect"
            onClick={() => setLiveModalOpen(true)}
            className={`${liveStatus !== "disconnected" ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON} inline-flex items-center gap-1.5`}
          >
            <span className={`size-1.5 rounded-full ${liveStatusDotClass(liveStatus)}`} />
            {t("header.live")}
          </button>
          <button
            type="button"
            data-testid="btn-toggle-presentation"
            aria-label={t("header.presentation")}
            title={t("header.presentation")}
            onClick={() => setPresentationMode(true)}
            className={`${HEADER_BUTTON_BASE} border-white/10 px-2 text-slate-300`}
          >
            P
          </button>
          <button
            type="button"
            data-testid="btn-open-shortcuts"
            aria-label={t("header.shortcuts")}
            title={t("header.shortcuts")}
            onClick={() => setShortcutHelpOpen(!shortcutHelpOpen)}
            className={`${shortcutHelpOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON} px-2 font-mono`}
          >
            ?
          </button>
          <button
            type="button"
            data-testid="btn-open-settings"
            aria-label={t("header.settings")}
            title={t("header.settings")}
            onClick={() => setSettingsModalOpen(!settingsModalOpen)}
            className={settingsModalOpen ? HEADER_BUTTON_ACTIVE : HEADER_BUTTON}
          >
            {t("header.settings")}
          </button>
          <AudioToggle />
          <LocaleToggle />
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <div className="pointer-events-none absolute top-0 left-1/2 z-10 flex max-h-full -translate-x-1/2 flex-col items-center gap-2">
          {simulating && <PhysicsEngineStatusPill />}
          <TrainingMissionPanel />
        </div>

        <div className="absolute top-0 left-0 flex max-h-full gap-3">
          <TelemetryHud />
          {voyageLibraryOpen && <VoyageLibraryDrawer persistent={libraryStatus.persistent} />}
        </div>

        {!hudVisible && (
          <button
            type="button"
            data-testid="btn-restore-hud"
            onClick={() => setLayers({ hud: true })}
            className="pointer-events-auto absolute top-0 left-0 h-8 cursor-pointer rounded-lg border border-white/10 bg-slate-950/72 px-3 text-xs font-medium text-slate-200 backdrop-blur-md transition-colors outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-300"
          >
            {t("header.showHud")}
          </button>
        )}

        <div className="absolute top-0 right-0 bottom-0 flex max-h-full flex-col items-end justify-between gap-2">
          <div className="flex min-h-0 flex-1 flex-col items-end">
            {simulating && <SimControlPanel />}
          </div>
          <div className="shrink-0">
            <TacticalChart2D />
          </div>
        </div>
      </div>

      <div className="flex flex-col items-center gap-2">
        <VoyageChartsDrawer />
        {mode === "live" ? (
          <LiveBar onConfigure={() => setLiveModalOpen(true)} />
        ) : mode === "training" ? (
          <TrainingBottomBar />
        ) : mode === "simulation" ? (
          <RecordBar />
        ) : (
          <TimelineBar />
        )}
      </div>

      {importing && <ImportModal onClose={() => setImporting(false)} />}
      {liveModalOpen && <LiveConnectModal onClose={() => setLiveModalOpen(false)} />}
      {scorecardModalOpen && <ScorecardModal />}
      {courseEditorOpen && <CourseEditorModal />}
      {settingsModalOpen && <SettingsModal />}
      {shortcutHelpOpen && <ShortcutHelpModal />}
    </div>
  );
}
