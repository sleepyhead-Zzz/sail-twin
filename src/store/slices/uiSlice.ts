import {
  DEFAULT_PERSISTED_SETTINGS,
  MAX_MAGNETIC_VARIATION_RAD,
  MIN_MAGNETIC_VARIATION_RAD,
  VIEW_MODE_LAYERS,
  type ViewMode,
} from "@/contracts";
import type { AppSliceCreator, MobilePanelId, UiActions } from "./types";

const CLOSED_MODALS_PATCH = {
  settingsModalOpen: false,
  shortcutHelpOpen: false,
  courseEditorOpen: false,
  scorecardModalOpen: false,
  trainingPanelOpen: false,
} as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function buildMobilePanelPatch(panel: MobilePanelId | null) {
  if (panel === null) {
    return {
      activeMobilePanel: null,
      voyageLibraryOpen: false,
      analyticsDrawerOpen: false,
    };
  }
  return {
    activeMobilePanel: panel,
    ...(panel === "chart" ? { tacticalChartOpen: true } : {}),
    voyageLibraryOpen: panel === "voyages",
    analyticsDrawerOpen: panel === "analytics",
  };
}

/** Entering a view brings its own overlays and chart. Re-selecting it keeps manual toggles. */
function buildViewModePatch(current: { readonly viewMode: ViewMode }, viewMode: ViewMode) {
  return current.viewMode === viewMode
    ? {}
    : { viewMode, layers: VIEW_MODE_LAYERS[viewMode], tacticalChartOpen: viewMode === "pro" };
}

export const createUiSlice: AppSliceCreator<UiActions> = (set) => ({
  setViewMode: (viewMode) => set((state) => buildViewModePatch(state, viewMode)),
  toggleViewMode: () =>
    set((state) => buildViewModePatch(state, state.viewMode === "showcase" ? "pro" : "showcase")),
  startShowcaseTour: () =>
    set({ showcaseTourActive: true, showcaseTourStep: 0, activeMobilePanel: null }),
  stopShowcaseTour: () => set({ showcaseTourActive: false }),
  setShowcaseTourStep: (step) => set({ showcaseTourStep: Math.max(0, Math.floor(step)) }),
  dismissAudioPrompt: () => set({ audioPromptDismissed: true }),

  setGraphicsQuality: (graphicsQuality) =>
    set({ graphicsQuality, graphicsQualityLocked: true, renderScale: 1 }),
  unlockGraphicsQuality: () =>
    set({
      graphicsQuality: DEFAULT_PERSISTED_SETTINGS.graphicsQuality,
      graphicsQualityLocked: false,
      renderScale: 1,
    }),
  adaptGraphics: ({ quality, renderScale }) =>
    set((state) => (state.graphicsQualityLocked ? {} : { graphicsQuality: quality, renderScale })),
  setSceneReady: (sceneReady) => set({ sceneReady }),
  setCameraPreset: (cameraPreset) => set({ cameraPreset }),
  setLayers: (patch) => set(({ layers }) => ({ layers: { ...layers, ...patch } })),
  setAudioEnabled: (audioEnabled) => set({ audioEnabled }),
  setAudioVolume: (audioVolume) => set({ audioVolume: clamp(audioVolume, 0, 1) }),
  setAudioStatus: (audioStatus) => set({ audioStatus }),
  setSpeedUnit: (speedUnit) => set({ speedUnit }),
  setMagneticVariationRad: (magneticVariationRad) =>
    set({
      magneticVariationRad: clamp(
        magneticVariationRad,
        MIN_MAGNETIC_VARIATION_RAD,
        MAX_MAGNETIC_VARIATION_RAD,
      ),
    }),
  setPresentationMode: (presentationMode) => set({ presentationMode }),
  togglePresentationMode: () =>
    set(({ presentationMode }) => ({ presentationMode: !presentationMode })),

  setSettingsModalOpen: (settingsModalOpen) =>
    set(
      settingsModalOpen
        ? { ...CLOSED_MODALS_PATCH, settingsModalOpen: true }
        : { settingsModalOpen: false },
    ),
  setShortcutHelpOpen: (shortcutHelpOpen) =>
    set(
      shortcutHelpOpen
        ? { ...CLOSED_MODALS_PATCH, shortcutHelpOpen: true }
        : { shortcutHelpOpen: false },
    ),
  setGamepadStatus: (gamepadConnected, gamepadName) =>
    set({ gamepadConnected, gamepadName: gamepadConnected ? gamepadName : null }),

  applyPersistedSettings: (partial) =>
    set({
      ...(partial.speedUnit !== undefined ? { speedUnit: partial.speedUnit } : {}),
      ...(partial.magneticVariationRad !== undefined
        ? {
            magneticVariationRad: clamp(
              partial.magneticVariationRad,
              MIN_MAGNETIC_VARIATION_RAD,
              MAX_MAGNETIC_VARIATION_RAD,
            ),
          }
        : {}),
      ...(partial.graphicsQuality !== undefined
        ? { graphicsQuality: partial.graphicsQuality }
        : {}),
      ...(partial.graphicsQualityLocked !== undefined
        ? { graphicsQualityLocked: partial.graphicsQualityLocked, renderScale: 1 }
        : {}),
      ...(partial.audioVolume !== undefined
        ? { audioVolume: clamp(partial.audioVolume, 0, 1) }
        : {}),
      ...(partial.weatherPreset !== undefined ? { weatherPreset: partial.weatherPreset } : {}),
    }),

  setTacticalChartOpen: (tacticalChartOpen) =>
    set((state) => ({
      tacticalChartOpen,
      activeMobilePanel:
        !tacticalChartOpen && state.activeMobilePanel === "chart" ? null : state.activeMobilePanel,
    })),
  setTacticalChartExpanded: (tacticalChartExpanded) => set({ tacticalChartExpanded }),
  setAnalyticsDrawerOpen: (analyticsDrawerOpen) =>
    set((state) => ({
      analyticsDrawerOpen,
      activeMobilePanel:
        !analyticsDrawerOpen && state.activeMobilePanel === "analytics"
          ? null
          : state.activeMobilePanel,
    })),
  setVoyageLibraryOpen: (voyageLibraryOpen) =>
    set((state) => ({
      voyageLibraryOpen,
      activeMobilePanel:
        !voyageLibraryOpen && state.activeMobilePanel === "voyages"
          ? null
          : state.activeMobilePanel,
    })),
  setChartTileOverlayEnabled: (chartTileOverlayEnabled) => set({ chartTileOverlayEnabled }),

  setCourseEditorOpen: (courseEditorOpen) =>
    set(
      courseEditorOpen
        ? { ...CLOSED_MODALS_PATCH, courseEditorOpen: true }
        : { courseEditorOpen: false },
    ),
  setTrainingPanelOpen: (trainingPanelOpen) =>
    set(
      trainingPanelOpen
        ? { ...CLOSED_MODALS_PATCH, trainingPanelOpen: true }
        : { trainingPanelOpen: false },
    ),
  setTrainingHudCollapsed: (trainingHudCollapsed) => set({ trainingHudCollapsed }),
  toggleTrainingHudCollapsed: () =>
    set(({ trainingHudCollapsed }) => ({ trainingHudCollapsed: !trainingHudCollapsed })),
  setScorecardModalOpen: (scorecardModalOpen) =>
    set(
      scorecardModalOpen
        ? { ...CLOSED_MODALS_PATCH, scorecardModalOpen: true }
        : { scorecardModalOpen: false },
    ),
  closeAllModals: () => set(CLOSED_MODALS_PATCH),

  setActiveMobilePanel: (panel) => set(buildMobilePanelPatch(panel)),
  toggleMobilePanel: (panel) =>
    set((state) =>
      state.activeMobilePanel === panel
        ? {
            activeMobilePanel: null,
            ...(panel === "voyages" ? { voyageLibraryOpen: false } : {}),
            ...(panel === "analytics" ? { analyticsDrawerOpen: false } : {}),
          }
        : buildMobilePanelPatch(panel),
    ),
});
