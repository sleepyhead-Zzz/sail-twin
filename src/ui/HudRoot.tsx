import { lazy } from "react";
import { useTranslation } from "react-i18next";
import type { ViewMode } from "@/contracts";
import { useAppStore } from "@/store";
import { BrandMark } from "./components/BrandMark";
import { CollisionNotice } from "./components/CollisionNotice";
import { LiveBar } from "./components/LiveBar";
import { LiveStoryBanner } from "./components/LiveStoryBanner";
import { ModeSwitchBar } from "./components/ModeSwitchBar";
import { OnboardingCard } from "./components/OnboardingCard";
import { RecordBar } from "./components/RecordBar";
import { ShowcaseTourOverlay } from "./components/ShowcaseTourOverlay";
import { TimelineBar } from "./components/TimelineBar";
import { FOCUS_RING, SegmentedControl } from "./components/controls";
import { TelemetryHud } from "./components/telemetry/TelemetryHud";
import { CompactResponsiveHeader, ModeContextPills } from "./hud/CompactResponsiveHeader";
import { AudioToggle, MoreMenu, ShowcaseAndDemoMenu, WeatherQuickSelect } from "./hud/HeaderMenus";
import { LazyChunkBoundary, LazySlot } from "./hud/LazySlot";
import {
  AudioUnlockInvite,
  PhysicsEngineStatusPill,
  PresentationOverlay,
  SceneLoadingPill,
  TrainingBottomBar,
} from "./hud/StatusPills";
import { useBootCover } from "./hooks/useBootCover";
import { launchDemoPack, useHudController, type DemoPackId } from "./hud/useHudController";
import { Z_LAYER } from "./layers";

export { LazyChunkBoundary, launchDemoPack, type DemoPackId };

const LazyTacticalChart2D = lazy(() =>
  import("./components/chart/TacticalChart2D").then((m) => ({ default: m.TacticalChart2D })),
);
const LazyImportModal = lazy(() =>
  import("./components/import/ImportModal").then((m) => ({ default: m.ImportModal })),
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
  import("./components/charts/VoyageChartsDrawer").then((m) => ({
    default: m.VoyageChartsDrawer,
  })),
);
const LazyVoyageLibraryDrawer = lazy(() =>
  import("./components/VoyageLibraryDrawer").then((m) => ({ default: m.VoyageLibraryDrawer })),
);
const LazySimControlPanel = lazy(() =>
  import("./components/sim/SimControlPanel").then((m) => ({ default: m.SimControlPanel })),
);
const LazyMissionSelectionHallModal = lazy(() =>
  import("./components/TrainingMissionPanel").then((m) => ({
    default: m.MissionSelectionHallModal,
  })),
);
const LazyTrainingMissionHud = lazy(() =>
  import("./components/TrainingMissionPanel").then((m) => ({ default: m.TrainingMissionHud })),
);

const VIEW_MODES: readonly ViewMode[] = ["showcase", "pro"];

export function HudRoot() {
  const { t } = useTranslation();
  const ctrl = useHudController();
  useBootCover();
  const store = useAppStore.getState();

  const mode = useAppStore((s) => s.mode);
  const viewMode = useAppStore((s) => s.viewMode);
  const presentationMode = useAppStore((s) => s.presentationMode);
  const hudVisible = useAppStore((s) => s.layers.hud);
  const voyageLibraryOpen = useAppStore((s) => s.voyageLibraryOpen);
  const analyticsDrawerOpen = useAppStore((s) => s.analyticsDrawerOpen);
  const courseEditorOpen = useAppStore((s) => s.courseEditorOpen);
  const scorecardModalOpen = useAppStore((s) => s.scorecardModalOpen);
  const trainingPanelOpen = useAppStore((s) => s.trainingPanelOpen);
  const activeMissionId = useAppStore((s) => s.activeMissionId);
  const settingsModalOpen = useAppStore((s) => s.settingsModalOpen);
  const shortcutHelpOpen = useAppStore((s) => s.shortcutHelpOpen);
  const simulating = mode === "simulation" || mode === "training";

  if (presentationMode) {
    return (
      <>
        <PresentationOverlay />
        <LazySlot
          active={shortcutHelpOpen}
          onError={() => store.setShortcutHelpOpen(false)}
          onRetry={() => store.setShortcutHelpOpen(true)}
        >
          <LazyShortcutHelpModal />
        </LazySlot>
        <LazySlot
          active={settingsModalOpen}
          onError={() => store.setSettingsModalOpen(false)}
          onRetry={() => store.setSettingsModalOpen(true)}
        >
          <LazySettingsModal />
        </LazySlot>
      </>
    );
  }

  return (
    <div
      className={`safe-hud-inset pointer-events-none fixed inset-0 ${Z_LAYER.STAGE} flex flex-col gap-2 sm:gap-2.5`}
    >
      {ctrl.viewportTier === "desktop" ? (
        <header
          data-testid="workbench-header"
          data-viewport-tier="desktop"
          className={`glass-surface-1 pointer-events-auto relative ${Z_LAYER.HEADER} flex h-12 shrink-0 flex-nowrap items-center justify-between gap-1.5 rounded-xl px-2 xl:gap-2 xl:px-2.5`}
        >
          <div className="flex shrink-0 items-center gap-1.5 xl:gap-2.5">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider whitespace-nowrap text-slate-50 xl:text-sm">
              <BrandMark className="size-5" />
              VELA-SIM
            </span>
            <ModeSwitchBar />
          </div>

          <ShowcaseAndDemoMenu
            open={ctrl.effectiveHeaderMenu === "demo"}
            onToggle={() => ctrl.toggleHeaderMenu("demo")}
            onClose={() => ctrl.setOpenHeaderMenu(null)}
            onDismissOnboarding={ctrl.dismissOnboarding}
          />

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
                onChange={store.setViewMode}
                compact
              />
            </div>

            <div className="mx-0.5 hidden h-4 w-px shrink-0 bg-white/10 xl:block" />

            <ModeContextPills
              variant="desktop"
              simPanelOpen={ctrl.simPanelOpen}
              onToggleSimPanel={ctrl.toggleSimPanelOpen}
              onToggleVoyages={() => store.setVoyageLibraryOpen(!voyageLibraryOpen)}
              onToggleAnalytics={() => store.setAnalyticsDrawerOpen(!analyticsDrawerOpen)}
              onOpenLiveConnect={() => ctrl.setLiveModalOpen(true)}
            />

            <div className="mx-0.5 hidden h-4 w-px shrink-0 bg-white/10 xl:block" />

            <WeatherQuickSelect />
            <AudioToggle />
            <MoreMenu
              open={ctrl.effectiveHeaderMenu === "more"}
              onToggle={() => ctrl.toggleHeaderMenu("more")}
              onClose={() => ctrl.setOpenHeaderMenu(null)}
              onOpenImport={() => ctrl.setImporting(true)}
              onOpenOnboarding={ctrl.handleOpenOnboarding}
            />
          </div>
        </header>
      ) : (
        <CompactResponsiveHeader tier={ctrl.viewportTier} controller={ctrl} />
      )}

      <div
        data-testid="floating-status-stack"
        className={`pointer-events-none absolute top-[4.5rem] left-1/2 ${Z_LAYER.FLOATING_ALERT} flex -translate-x-1/2 flex-col items-center gap-2`}
      >
        <SceneLoadingPill />
        {simulating && <PhysicsEngineStatusPill />}
        <CollisionNotice />
      </div>

      <div className={`relative ${Z_LAYER.STAGE} min-h-0 flex-1`}>
        <div
          data-testid="hud-left-column"
          className="pointer-events-none absolute top-0 bottom-0 left-0 flex max-h-full max-w-full flex-col items-start justify-between gap-2"
        >
          <div
            className={`flex min-h-0 max-w-full flex-1 items-start ${
              ctrl.isMobile ? "flex-col gap-2" : "gap-3"
            }`}
          >
            {hudVisible ? (
              <TelemetryHud
                mobileCompact={ctrl.isMobile}
                mobileExpanded={ctrl.effectiveMobileHudExpanded}
                onMobileExpandedChange={ctrl.handleMobileHudExpandedChange}
              />
            ) : (
              <button
                type="button"
                data-testid="btn-restore-hud"
                onClick={() => store.setLayers({ hud: true })}
                className={`glass-surface-1 pointer-events-auto h-8 cursor-pointer rounded-lg px-3 text-xs font-medium text-slate-200 transition-colors hover:text-white ${FOCUS_RING}`}
              >
                {t("header.showHud")}
              </button>
            )}
            <LazySlot
              active={voyageLibraryOpen}
              onError={() => store.setVoyageLibraryOpen(false)}
              onRetry={() => store.setVoyageLibraryOpen(true)}
            >
              <LazyVoyageLibraryDrawer persistent={ctrl.libraryPersistent} />
            </LazySlot>
          </div>
          <div className="shrink-0">
            {ctrl.showOnboardingCard ? (
              <OnboardingCard
                isTouch={ctrl.viewportTier !== "desktop" || ctrl.isCoarsePointer}
                onClose={() => ctrl.setOnboardingOpen(false)}
              />
            ) : !ctrl.hideMobileAudioInvite ? (
              <AudioUnlockInvite />
            ) : null}
          </div>
        </div>

        <div
          data-testid="hud-right-column"
          className={`pointer-events-none absolute right-0 bottom-0 flex max-h-full max-w-full flex-col items-end justify-between gap-2 ${
            ctrl.isMobile ? "top-10" : "top-0"
          }`}
        >
          <div className="flex min-h-0 max-w-full flex-1 flex-col items-end gap-2">
            <LazySlot active={mode === "training" && activeMissionId !== null}>
              <LazyTrainingMissionHud />
            </LazySlot>
            <LazySlot
              active={ctrl.showSimControlPanel}
              resetKey={ctrl.simPanelOpen}
              onError={() => ctrl.setSimPanelOpen(false)}
              onRetry={() => ctrl.setSimPanelOpen(true)}
            >
              <LazySimControlPanel
                expanded={ctrl.simPanelOpen}
                onExpandedChange={ctrl.setSimPanelOpen}
              />
            </LazySlot>
          </div>
          <LazySlot
            active={ctrl.showTacticalChart}
            onError={() => store.setTacticalChartOpen(false)}
            onRetry={() =>
              ctrl.isMobile ? store.setActiveMobilePanel("chart") : store.setTacticalChartOpen(true)
            }
          >
            <div className="flex max-h-full min-h-0 max-w-full shrink-0 flex-col items-end overflow-x-auto">
              <LazyTacticalChart2D />
            </div>
          </LazySlot>
        </div>
      </div>

      <div
        data-testid="bottom-dock"
        className={`relative ${Z_LAYER.BOTTOM_DOCK} flex w-full shrink-0 flex-col items-center gap-1.5`}
      >
        <ShowcaseTourOverlay />
        {!(mode === "replay" && analyticsDrawerOpen) && <LiveStoryBanner />}
        <LazySlot
          active={mode === "replay" && analyticsDrawerOpen}
          onError={() => store.setAnalyticsDrawerOpen(false)}
          onRetry={() => store.setAnalyticsDrawerOpen(true)}
        >
          <LazyVoyageChartsDrawer />
        </LazySlot>
        {mode === "live" ? (
          <LiveBar onConfigure={() => ctrl.setLiveModalOpen(true)} />
        ) : mode === "training" ? (
          <TrainingBottomBar
            simPanelOpen={ctrl.simPanelOpen}
            onToggleSimPanel={ctrl.toggleSimPanelOpen}
          />
        ) : mode === "simulation" ? (
          <RecordBar simPanelOpen={ctrl.simPanelOpen} onToggleSimPanel={ctrl.toggleSimPanelOpen} />
        ) : (
          <TimelineBar />
        )}
      </div>

      <LazySlot
        active={ctrl.importing}
        onError={() => ctrl.setImporting(false)}
        onRetry={() => ctrl.setImporting(true)}
      >
        <LazyImportModal onClose={() => ctrl.setImporting(false)} />
      </LazySlot>
      <LazySlot
        active={ctrl.liveModalOpen}
        onError={() => ctrl.setLiveModalOpen(false)}
        onRetry={() => ctrl.setLiveModalOpen(true)}
      >
        <LazyLiveConnectModal onClose={() => ctrl.setLiveModalOpen(false)} />
      </LazySlot>
      <LazySlot
        active={mode === "training" || trainingPanelOpen}
        resetKey={trainingPanelOpen}
        onError={() => store.setTrainingPanelOpen(false)}
        onRetry={() => store.setTrainingPanelOpen(true)}
      >
        <LazyMissionSelectionHallModal />
      </LazySlot>
      <LazySlot
        active={scorecardModalOpen}
        onError={() => store.setScorecardModalOpen(false)}
        onRetry={() => store.setScorecardModalOpen(true)}
      >
        <LazyScorecardModal />
      </LazySlot>
      <LazySlot
        active={courseEditorOpen}
        onError={() => store.setCourseEditorOpen(false)}
        onRetry={() => store.setCourseEditorOpen(true)}
      >
        <LazyCourseEditorModal />
      </LazySlot>
      <LazySlot
        active={settingsModalOpen}
        onError={() => store.setSettingsModalOpen(false)}
        onRetry={() => store.setSettingsModalOpen(true)}
      >
        <LazySettingsModal />
      </LazySlot>
      <LazySlot
        active={shortcutHelpOpen}
        onError={() => store.setShortcutHelpOpen(false)}
        onRetry={() => store.setShortcutHelpOpen(true)}
      >
        <LazyShortcutHelpModal />
      </LazySlot>
    </div>
  );
}
