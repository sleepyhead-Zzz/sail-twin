import { useEffect, useRef, useState } from "react";
import { createDemoComparisonTrack } from "@/adapters";
import type { ViewMode } from "@/contracts";
import { useAppStore, type MobilePanelId } from "@/store";
import { useBootstrapBuiltinTrack } from "../hooks/useBootstrapBuiltinTrack";
import { useIsCoarsePointer, useViewportTier } from "../hooks/useViewportTier";
import { useVoyageLibrary } from "../hooks/useVoyageLibrary";
import { useWorkbenchShortcuts } from "../hooks/useWorkbenchShortcuts";
import { getActiveLocale } from "../i18n";
import { resolveDatasetDisplayName } from "../i18n/sharedLabels";
import { liveController } from "../liveController";
import { hasDismissedOnboarding, markOnboardingDismissed } from "../onboardingPersistence";
import { CHART_PALETTE } from "../palette";
import { selectTrackDataset, switchMode } from "../recording";
import {
  loadPersistedSettings,
  savePersistedSettings,
  snapshotStoreSettings,
} from "../settingsPersistence";
import { showcaseTourController } from "../showcaseTour";
import { trainingController } from "../trainingController";

export type DemoPackId = "regatta" | "live" | "simulation";
export type HeaderMenuId = "demo" | "more" | "mobile" | null;

/** Hydrates and auto-persists user workbench settings to localStorage safely. */
function useSettingsPersistence(): void {
  useEffect(() => {
    const saved = loadPersistedSettings();
    if (Object.keys(saved).length > 0) useAppStore.getState().applyPersistedSettings(saved);
    let last = snapshotStoreSettings();
    return useAppStore.subscribe((state) => {
      if (
        state.speedUnit === last.speedUnit &&
        state.magneticVariationRad === last.magneticVariationRad &&
        state.graphicsQuality === last.graphicsQuality &&
        state.graphicsQualityLocked === last.graphicsQualityLocked &&
        state.audioVolume === last.audioVolume &&
        state.weatherPreset === last.weatherPreset
      ) {
        return;
      }
      last = snapshotStoreSettings();
      savePersistedSettings(last);
    });
  }, []);
}

/** Drives the pure training mission state machine at 12Hz even while in Presentation Mode. */
function useTrainingMissionTicker(): void {
  const mode = useAppStore((state) => state.mode);
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const missionStatus = useAppStore((state) => state.missionStatus);

  useEffect(() => {
    if (mode !== "training" || activeMissionId === null) return;
    if (missionStatus !== "running" && missionStatus !== "completed") return;
    const interval = setInterval(() => trainingController.tickMission(), 1000 / 12);
    return () => clearInterval(interval);
  }, [mode, activeMissionId, missionStatus]);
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
        color: CHART_PALETTE.comparisonDefault,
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
  store.setAnalyticsDrawerOpen(false);
  store.setVoyageLibraryOpen(false);
  store.setTacticalChartOpen(true);
  if (pack === "live") {
    store.setTrainingPanelOpen(false);
    liveController.startSimulated(5);
    return;
  }
  trainingController.startMission("windward-leeward", { useCoachGhost: true });
}

export function useHudController() {
  useBootstrapBuiltinTrack();
  useSettingsPersistence();
  useWorkbenchShortcuts();
  useTrainingMissionTicker();
  const libraryStatus = useVoyageLibrary();
  const isCoarsePointer = useIsCoarsePointer();

  const [importing, setImporting] = useState(false);
  const [liveModalOpen, setLiveModalOpen] = useState(false);
  const [openHeaderMenu, setOpenHeaderMenu] = useState<HeaderMenuId>(null);
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(() => !hasDismissedOnboarding());
  const [desktopSimOverride, setDesktopSimOverride] = useState<{
    readonly forViewMode: ViewMode;
    readonly open: boolean;
  } | null>(null);

  const viewportTier = useViewportTier((nextTier) => {
    setOpenHeaderMenu(null);
    if (nextTier !== "mobile") return;
    const state = useAppStore.getState();
    setDesktopSimOverride({ forViewMode: state.viewMode, open: false });
    state.setActiveMobilePanel(
      state.analyticsDrawerOpen ? "analytics" : state.voyageLibraryOpen ? "voyages" : null,
    );
  });

  const mode = useAppStore((state) => state.mode);
  const viewMode = useAppStore((state) => state.viewMode);
  const presentationMode = useAppStore((state) => state.presentationMode);
  const voyageLibraryOpen = useAppStore((state) => state.voyageLibraryOpen);
  const analyticsDrawerOpen = useAppStore((state) => state.analyticsDrawerOpen);
  const tacticalChartOpen = useAppStore((state) => state.tacticalChartOpen);
  const activeMobilePanel = useAppStore((state) => state.activeMobilePanel);
  const courseEditorOpen = useAppStore((state) => state.courseEditorOpen);
  const scorecardModalOpen = useAppStore((state) => state.scorecardModalOpen);
  const trainingPanelOpen = useAppStore((state) => state.trainingPanelOpen);
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const settingsModalOpen = useAppStore((state) => state.settingsModalOpen);
  const shortcutHelpOpen = useAppStore((state) => state.shortcutHelpOpen);

  const isMobile = viewportTier === "mobile";
  const isCompactHeader = viewportTier !== "desktop";
  const simulating = mode === "simulation" || mode === "training";
  const mobileAnalyticsActive = mode === "replay" && analyticsDrawerOpen;

  const isMobileRef = useRef(isMobile);
  useEffect(() => {
    isMobileRef.current = isMobile;
  }, [isMobile]);

  const simPanelOpen = isMobile
    ? activeMobilePanel === "sim"
    : desktopSimOverride !== null && desktopSimOverride.forViewMode === viewMode
      ? desktopSimOverride.open
      : viewMode === "pro";

  const showSimControlPanel = simulating && (!isMobile || simPanelOpen);
  const showTacticalChart = isMobile
    ? activeMobilePanel === "chart" &&
      tacticalChartOpen &&
      !mobileAnalyticsActive &&
      !voyageLibraryOpen
    : tacticalChartOpen;
  const effectiveMobileHudExpanded =
    isMobile && activeMobilePanel === "hud" && !mobileAnalyticsActive && !voyageLibraryOpen;
  const hasMobileSidePanelOpen =
    effectiveMobileHudExpanded ||
    showTacticalChart ||
    showSimControlPanel ||
    voyageLibraryOpen ||
    mobileAnalyticsActive;

  const showOnboardingCard = onboardingOpen && !(isMobile && hasMobileSidePanelOpen);
  const hideMobileAudioInvite =
    isMobile && (hasMobileSidePanelOpen || (mode === "training" && activeMissionId !== null));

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

  useEffect(
    () =>
      useAppStore.subscribe((state, prev) => {
        if (state.presentationMode && !prev.presentationMode) setOpenHeaderMenu(null);
        if (!isMobileRef.current) return;
        if (state.analyticsDrawerOpen && !prev.analyticsDrawerOpen) {
          if (state.activeMobilePanel !== "analytics") state.setActiveMobilePanel("analytics");
        } else if (state.voyageLibraryOpen && !prev.voyageLibraryOpen) {
          if (state.activeMobilePanel !== "voyages") state.setActiveMobilePanel("voyages");
        }
      }),
    [],
  );

  useEffect(() => {
    if (presentationMode) return;
    const onPointerDown = (event: PointerEvent) => {
      if (effectiveHeaderMenu === null) return;
      const target = event.target;
      if (target instanceof Element && target.closest("[data-header-menu-root]")) return;
      setOpenHeaderMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector("dialog[open]") !== null) return;
      if (importing || liveModalOpen) {
        event.stopImmediatePropagation();
        setImporting(false);
        setLiveModalOpen(false);
        return;
      }
      if (hasOpenModalFlag) return;
      if (effectiveHeaderMenu !== null) {
        event.stopPropagation();
        setOpenHeaderMenu(null);
        return;
      }
      if (
        !showOnboardingCard ||
        document.querySelector('[data-header-menu-open="true"]') !== null ||
        document.querySelector('[data-viewport-popover-open="true"]') !== null
      ) {
        return;
      }
      event.stopPropagation();
      markOnboardingDismissed();
      setOnboardingOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [
    importing,
    liveModalOpen,
    effectiveHeaderMenu,
    hasOpenModalFlag,
    showOnboardingCard,
    presentationMode,
  ]);

  function dismissOnboarding() {
    if (!onboardingOpen) return;
    markOnboardingDismissed();
    setOnboardingOpen(false);
  }

  function setSimPanelOpen(next: boolean) {
    if (isMobile) {
      if (next) dismissOnboarding();
      useAppStore.getState().setActiveMobilePanel(next ? "sim" : null);
      return;
    }
    setDesktopSimOverride({ forViewMode: viewMode, open: next });
  }

  function toggleMobileAwarePanel(
    panel: MobilePanelId,
    isOpen: boolean,
    desktopToggle: () => void,
  ) {
    if (!isMobile) {
      desktopToggle();
      return;
    }
    if (!isOpen) dismissOnboarding();
    useAppStore.getState().toggleMobilePanel(panel);
  }

  return {
    viewportTier,
    isMobile,
    isCoarsePointer,
    libraryPersistent: libraryStatus.persistent,
    importing,
    setImporting,
    liveModalOpen,
    setLiveModalOpen,
    effectiveHeaderMenu,
    setOpenHeaderMenu,
    toggleHeaderMenu: (menu: Exclude<HeaderMenuId, null>) =>
      setOpenHeaderMenu((cur) => (cur === menu ? null : menu)),
    simPanelOpen,
    setSimPanelOpen,
    toggleSimPanelOpen: () => setSimPanelOpen(!simPanelOpen),
    showSimControlPanel,
    showTacticalChart,
    effectiveMobileHudExpanded,
    showOnboardingCard,
    hideMobileAudioInvite,
    dismissOnboarding,
    setOnboardingOpen,
    handleMobileHudExpandedChange: (next: boolean) => {
      if (next) dismissOnboarding();
      useAppStore.getState().setActiveMobilePanel(next ? "hud" : null);
    },
    handleToggleChart: () =>
      toggleMobileAwarePanel("chart", showTacticalChart, () =>
        useAppStore.getState().setTacticalChartOpen(!tacticalChartOpen),
      ),
    handleToggleVoyages: () =>
      toggleMobileAwarePanel("voyages", voyageLibraryOpen, () =>
        useAppStore.getState().setVoyageLibraryOpen(!voyageLibraryOpen),
      ),
    handleToggleAnalytics: () =>
      toggleMobileAwarePanel("analytics", analyticsDrawerOpen, () =>
        useAppStore.getState().setAnalyticsDrawerOpen(!analyticsDrawerOpen),
      ),
    handleCompactStartTour: () => {
      dismissOnboarding();
      if (isMobile) useAppStore.getState().setActiveMobilePanel(null);
      showcaseTourController.start();
    },
    handleCompactDemoPack: (pack: DemoPackId) => {
      showcaseTourController.stop();
      dismissOnboarding();
      launchDemoPack(pack);
      if (isMobile) {
        useAppStore
          .getState()
          .setActiveMobilePanel(
            pack === "live" ? "chart" : pack === "regatta" ? "analytics" : null,
          );
      }
    },
    handleOpenOnboarding: () => {
      if (isMobile) useAppStore.getState().setActiveMobilePanel(null);
      setOnboardingOpen(true);
    },
  };
}

export type HudController = ReturnType<typeof useHudController>;
