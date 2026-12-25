import { create } from "zustand";
import {
  DEFAULT_AUDIO_VOLUME,
  DEFAULT_AUTOPILOT_STATE,
  DEFAULT_CONTROL_INPUTS,
  DEFAULT_COURSE_SPEC,
  DEFAULT_CURRENT_PARAMS,
  DEFAULT_LAYER_VISIBILITY,
  DEFAULT_LIVE_CONNECTION_CONFIG,
  DEFAULT_LIVE_STREAM_STATS,
  DEFAULT_MAGNETIC_VARIATION_RAD,
  DEFAULT_PLAYBACK_STATE,
  DEFAULT_SEA_STATE,
  DEFAULT_VIEW_MODE,
  DEFAULT_WIND_PARAMS,
  DEFAULT_WIND_VARIATION,
  MAX_MAGNETIC_VARIATION_RAD,
  MIN_MAGNETIC_VARIATION_RAD,
  type AppMode,
  type AudioStatus,
  type AutopilotState,
  type CameraPreset,
  type ComparisonTrackConfig,
  type ControlInputs,
  type CourseSpec,
  type CurrentParams,
  type GraphicsQuality,
  type LayerVisibility,
  type LiveConnectionConfig,
  type LiveStreamStats,
  type LiveStreamStatus,
  type ManeuverAssistKind,
  type ManeuverAssistState,
  type MissionId,
  type MissionRunStatus,
  type MissionScorecard,
  type PersistedSettings,
  type PhysicsEngineStatus,
  type PlaybackState,
  type ReefLevel,
  type SailboatPoseSnapshot,
  type SeaStateParams,
  type SpeedUnit,
  type TelemetryDataset,
  type TelemetryDatasetMeta,
  type VesselProfileId,
  type ViewMode,
  type WeatherPresetId,
  type WindParams,
  type WindVariationParams,
} from "@/contracts";
import { forceChannel } from "./forceChannel";
import { liveBuffer } from "./liveBuffer";
import {
  COMPARISON_TRACK_COLORS,
  MAX_COMPARISON_VESSELS,
  multiVesselChannel,
} from "./multiVesselChannel";
import { recordingBuffer } from "./recordingBuffer";
import { telemetryChannel } from "./telemetryChannel";

export interface EnterSimulationOptions {
  readonly mode?: "simulation" | "training";
  readonly handoffPose?: SailboatPoseSnapshot | null;
  readonly wind?: WindParams;
  readonly seaState?: SeaStateParams;
}

export type ToggleComparisonTrackInput = Omit<ComparisonTrackConfig, "color"> & {
  readonly color?: string;
};

export interface AppState {
  mode: AppMode;
  viewMode: ViewMode;
  showcaseTourActive: boolean;
  showcaseTourStep: number;
  maneuverAssist: ManeuverAssistState | null;
  audioPromptDismissed: boolean;
  playback: PlaybackState;
  wind: WindParams;
  windVariation: WindVariationParams;
  current: CurrentParams;
  seaState: SeaStateParams;
  windWaveCoupled: boolean;
  controls: ControlInputs;
  reefLevel: ReefLevel;
  autopilot: AutopilotState;
  vesselProfileId: VesselProfileId;
  weatherPreset: WeatherPresetId;
  graphicsQuality: GraphicsQuality;
  physicsEngineStatus: PhysicsEngineStatus;
  sceneReady: boolean;
  activeCourse: CourseSpec;
  customCourses: readonly CourseSpec[];
  activeMissionId: MissionId | null;
  missionStatus: MissionRunStatus;
  activeScorecard: MissionScorecard | null;
  scorecardHistory: readonly MissionScorecard[];
  comparisonTracks: readonly ComparisonTrackConfig[];
  ghostDatasetId: string | null;
  cameraPreset: CameraPreset;
  layers: LayerVisibility;
  audioEnabled: boolean;
  audioVolume: number;
  audioStatus: AudioStatus;
  speedUnit: SpeedUnit;
  magneticVariationRad: number;
  presentationMode: boolean;
  settingsModalOpen: boolean;
  shortcutHelpOpen: boolean;
  gamepadConnected: boolean;
  gamepadName: string | null;
  liveStatus: LiveStreamStatus;
  liveConfig: LiveConnectionConfig;
  liveStats: LiveStreamStats;
  tacticalChartOpen: boolean;
  tacticalChartExpanded: boolean;
  analyticsDrawerOpen: boolean;
  voyageLibraryOpen: boolean;
  chartTileOverlayEnabled: boolean;
  courseEditorOpen: boolean;
  trainingPanelOpen: boolean;
  trainingHudCollapsed: boolean;
  scorecardModalOpen: boolean;
  datasetRegistry: readonly TelemetryDataset[];
  activeDatasetId: string | null;
  activeDataset: TelemetryDataset | null;
  activeDatasetMeta: TelemetryDatasetMeta | null;
  builtinDataset: TelemetryDataset | null;
  recordedDataset: TelemetryDataset | null;
  /** Internal replay target preserved across Replay -> Simulation -> Replay switches. */
  preferredReplayDatasetId: string | null;
  isRecording: boolean;
  handoffPose: SailboatPoseSnapshot | null;
  simResetVersion: number;
  setMode(mode: AppMode): void;
  setViewMode(viewMode: ViewMode): void;
  toggleViewMode(): void;
  startShowcaseTour(): void;
  stopShowcaseTour(): void;
  setShowcaseTourStep(step: number): void;
  triggerManeuverAssist(
    kind: ManeuverAssistKind,
    targetHeadingRad: number,
    startedAtSec?: number,
  ): void;
  clearManeuverAssist(): void;
  dismissAudioPrompt(): void;
  enterSimulation(options?: EnterSimulationOptions): void;
  setPlayback(patch: Partial<PlaybackState>): void;
  setPlaybackLoop(loop: boolean): void;
  seekPlayback(timeSec: number): void;
  setWind(patch: Partial<WindParams>): void;
  setWindVariation(patch: Partial<WindVariationParams>): void;
  setCurrent(patch: Partial<CurrentParams>): void;
  setSeaState(patch: Partial<SeaStateParams>): void;
  setWindWaveCoupled(windWaveCoupled: boolean): void;
  setControls(patch: Partial<ControlInputs>): void;
  setReefLevel(reefLevel: ReefLevel): void;
  setAutopilot(patch: Partial<AutopilotState>): void;
  setVesselProfileId(vesselProfileId: VesselProfileId): void;
  setWeatherPreset(weatherPreset: WeatherPresetId): void;
  setGraphicsQuality(graphicsQuality: GraphicsQuality): void;
  setPhysicsEngineStatus(physicsEngineStatus: PhysicsEngineStatus): void;
  setSceneReady(sceneReady: boolean): void;
  setActiveCourse(activeCourse: CourseSpec): void;
  saveCustomCourse(course: CourseSpec): void;
  deleteCustomCourse(courseId: string): void;
  setCustomCourses(courses: readonly CourseSpec[]): void;
  setActiveMission(missionId: MissionId | null): void;
  setMissionStatus(missionStatus: MissionRunStatus): void;
  setActiveScorecard(scorecard: MissionScorecard | null): void;
  addScorecardHistory(scorecard: MissionScorecard): void;
  setScorecardHistory(history: readonly MissionScorecard[]): void;
  toggleComparisonTrack(track: ToggleComparisonTrackInput): void;
  setComparisonTracks(tracks: readonly ComparisonTrackConfig[]): void;
  setGhostDatasetId(datasetId: string | null): void;
  setCameraPreset(cameraPreset: CameraPreset): void;
  setLayers(patch: Partial<LayerVisibility>): void;
  setAudioEnabled(audioEnabled: boolean): void;
  setAudioVolume(audioVolume: number): void;
  setAudioStatus(audioStatus: AudioStatus): void;
  setSpeedUnit(speedUnit: SpeedUnit): void;
  setMagneticVariationRad(magneticVariationRad: number): void;
  setPresentationMode(presentationMode: boolean): void;
  togglePresentationMode(): void;
  setSettingsModalOpen(settingsModalOpen: boolean): void;
  setShortcutHelpOpen(shortcutHelpOpen: boolean): void;
  setGamepadStatus(connected: boolean, name: string | null): void;
  applyPersistedSettings(partial: Partial<PersistedSettings>): void;
  setLiveStatus(liveStatus: LiveStreamStatus): void;
  setLiveConfig(patch: Partial<LiveConnectionConfig>): void;
  setLiveStats(patch: Partial<LiveStreamStats>): void;
  resetLiveSession(): void;
  setTacticalChartOpen(tacticalChartOpen: boolean): void;
  setTacticalChartExpanded(tacticalChartExpanded: boolean): void;
  setAnalyticsDrawerOpen(analyticsDrawerOpen: boolean): void;
  setVoyageLibraryOpen(voyageLibraryOpen: boolean): void;
  setChartTileOverlayEnabled(chartTileOverlayEnabled: boolean): void;
  setCourseEditorOpen(courseEditorOpen: boolean): void;
  setTrainingPanelOpen(trainingPanelOpen: boolean): void;
  setTrainingHudCollapsed(collapsed: boolean): void;
  toggleTrainingHudCollapsed(): void;
  setScorecardModalOpen(scorecardModalOpen: boolean): void;
  closeAllModals(): void;
  registerDataset(dataset: TelemetryDataset): void;
  upsertPersistedDataset(dataset: TelemetryDataset): void;
  renameDataset(id: string, name: string): boolean;
  selectDataset(id: string): boolean;
  removeDataset(id: string): void;
  setActiveDataset(dataset: TelemetryDataset | null): void;
  setRecordedDataset(dataset: TelemetryDataset | null): void;
  setRecording(isRecording: boolean): void;
  requestSimReset(): void;
}

function upsertDataset(
  registry: readonly TelemetryDataset[],
  dataset: TelemetryDataset,
): readonly TelemetryDataset[] {
  const index = registry.findIndex((entry) => entry.meta.id === dataset.meta.id);
  if (index === -1) return [...registry, dataset];
  const next = registry.slice();
  next[index] = dataset;
  return next;
}

function resolveBuiltinDataset(
  current: TelemetryDataset | null,
  incoming: TelemetryDataset,
): TelemetryDataset | null {
  if (incoming.meta.source !== "builtin") return current;
  if (current === null || current.meta.id === incoming.meta.id) return incoming;
  return current;
}

function upsertById<T extends { readonly id: string }>(
  items: readonly T[],
  item: T,
  prepend = false,
): readonly T[] {
  const index = items.findIndex((entry) => entry.id === item.id);
  if (index === -1) return prepend ? [item, ...items] : [...items, item];
  const next = items.slice();
  next[index] = item;
  return next;
}

function pickNextComparisonColor(existing: readonly ComparisonTrackConfig[]): string {
  const used = new Set(existing.map((track) => track.color));
  for (const color of COMPARISON_TRACK_COLORS) {
    if (!used.has(color)) return color;
  }
  return COMPARISON_TRACK_COLORS[existing.length % COMPARISON_TRACK_COLORS.length]!;
}

const TWO_PI = Math.PI * 2;

const CLOSED_MODALS_PATCH = {
  settingsModalOpen: false,
  shortcutHelpOpen: false,
  courseEditorOpen: false,
  scorecardModalOpen: false,
  trainingPanelOpen: false,
} as const;

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function normalizeHeadingRad(angleRad: number): number {
  if (!Number.isFinite(angleRad)) return 0;
  return ((angleRad % TWO_PI) + TWO_PI) % TWO_PI;
}

function buildActiveDatasetPatch(dataset: TelemetryDataset | null, loop = true) {
  return {
    activeDataset: dataset,
    activeDatasetMeta: dataset?.meta ?? null,
    activeDatasetId: dataset?.meta.id ?? null,
    playback: dataset
      ? { ...DEFAULT_PLAYBACK_STATE, loop, durationSec: dataset.meta.durationSec }
      : { ...DEFAULT_PLAYBACK_STATE, loop },
  };
}

function resolveReplayDataset(state: AppState): TelemetryDataset | null {
  if (state.preferredReplayDatasetId !== null) {
    const preferred = state.datasetRegistry.find(
      (entry) => entry.meta.id === state.preferredReplayDatasetId,
    );
    if (preferred) return preferred;
    if (state.activeDataset?.meta.id === state.preferredReplayDatasetId) return state.activeDataset;
  }
  return state.recordedDataset ?? state.builtinDataset;
}

function snapshotLiveHandoff(): { handoffPose: SailboatPoseSnapshot; wind: WindParams } {
  const { x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz, trueWindSpeedMps, trueWindDirRad } =
    telemetryChannel.getLiveFrame();
  return {
    handoffPose: { x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz },
    wind: { trueWindSpeedMps, trueWindDirRad },
  };
}

export const useAppStore = create<AppState>((set, get) => ({
  mode: "replay",
  viewMode: DEFAULT_VIEW_MODE,
  showcaseTourActive: false,
  showcaseTourStep: 0,
  maneuverAssist: null,
  audioPromptDismissed: false,
  playback: DEFAULT_PLAYBACK_STATE,
  wind: DEFAULT_WIND_PARAMS,
  windVariation: DEFAULT_WIND_VARIATION,
  current: DEFAULT_CURRENT_PARAMS,
  seaState: DEFAULT_SEA_STATE,
  windWaveCoupled: true,
  controls: DEFAULT_CONTROL_INPUTS,
  reefLevel: 0,
  autopilot: DEFAULT_AUTOPILOT_STATE,
  vesselProfileId: "racer-11m",
  weatherPreset: "golden",
  graphicsQuality: "high",
  physicsEngineStatus: "idle",
  sceneReady: false,
  activeCourse: DEFAULT_COURSE_SPEC,
  customCourses: [],
  activeMissionId: null,
  missionStatus: "idle",
  activeScorecard: null,
  scorecardHistory: [],
  comparisonTracks: [],
  ghostDatasetId: null,
  cameraPreset: "chase",
  layers: DEFAULT_LAYER_VISIBILITY,
  audioEnabled: false,
  audioVolume: DEFAULT_AUDIO_VOLUME,
  audioStatus: "muted",
  speedUnit: "knots",
  magneticVariationRad: DEFAULT_MAGNETIC_VARIATION_RAD,
  presentationMode: false,
  settingsModalOpen: false,
  shortcutHelpOpen: false,
  gamepadConnected: false,
  gamepadName: null,
  liveStatus: "disconnected",
  liveConfig: DEFAULT_LIVE_CONNECTION_CONFIG,
  liveStats: DEFAULT_LIVE_STREAM_STATS,
  tacticalChartOpen: true,
  tacticalChartExpanded: false,
  analyticsDrawerOpen: false,
  voyageLibraryOpen: false,
  chartTileOverlayEnabled: false,
  courseEditorOpen: false,
  trainingPanelOpen: false,
  trainingHudCollapsed: false,
  scorecardModalOpen: false,
  datasetRegistry: [],
  activeDatasetId: null,
  activeDataset: null,
  activeDatasetMeta: null,
  builtinDataset: null,
  recordedDataset: null,
  preferredReplayDatasetId: null,
  isRecording: false,
  handoffPose: null,
  simResetVersion: 0,

  setMode: (mode) =>
    set((state) => {
      if (mode === "replay") {
        forceChannel.clear();
        const target = resolveReplayDataset(state);
        return {
          mode,
          ...buildActiveDatasetPatch(target, state.playback.loop),
          preferredReplayDatasetId: target?.meta.id ?? null,
          isRecording: false,
          handoffPose: null,
          autopilot: DEFAULT_AUTOPILOT_STATE,
          maneuverAssist: null,
          trainingHudCollapsed: false,
        };
      }
      if (mode === "live") {
        forceChannel.clear();
        multiVesselChannel.clearAll();
        return {
          mode,
          playback: { ...state.playback, isPlaying: false },
          isRecording: false,
          handoffPose: null,
          autopilot: DEFAULT_AUTOPILOT_STATE,
          maneuverAssist: null,
          trainingHudCollapsed: false,
        };
      }
      const playback = { ...state.playback, isPlaying: false };
      if (mode === state.mode) return state.playback.isPlaying ? { playback } : state;
      forceChannel.clear();
      if (telemetryChannel.size === 0) {
        return {
          mode,
          playback,
          handoffPose: null,
          maneuverAssist: null,
          trainingHudCollapsed: false,
        };
      }
      const { handoffPose, wind } = snapshotLiveHandoff();
      return {
        mode,
        playback,
        handoffPose,
        wind,
        maneuverAssist: null,
        trainingHudCollapsed: false,
      };
    }),

  setViewMode: (viewMode) => set({ viewMode }),
  toggleViewMode: () =>
    set(({ viewMode }) => ({ viewMode: viewMode === "showcase" ? "pro" : "showcase" })),
  startShowcaseTour: () => set({ showcaseTourActive: true, showcaseTourStep: 0 }),
  stopShowcaseTour: () => set({ showcaseTourActive: false }),
  setShowcaseTourStep: (step) =>
    set(({ showcaseTourStep }) => ({
      showcaseTourStep: Number.isFinite(step) ? Math.max(0, Math.floor(step)) : showcaseTourStep,
    })),
  triggerManeuverAssist: (kind, targetHeadingRad, startedAtSec) => {
    const resolvedStartedAt =
      startedAtSec !== undefined && Number.isFinite(startedAtSec)
        ? startedAtSec
        : telemetryChannel.getLiveFrame().timestampSec;
    set({
      maneuverAssist: {
        kind,
        targetHeadingRad: normalizeHeadingRad(targetHeadingRad),
        startedAtSec: Number.isFinite(resolvedStartedAt) ? resolvedStartedAt : 0,
      },
    });
  },
  clearManeuverAssist: () => set({ maneuverAssist: null }),
  dismissAudioPrompt: () => set({ audioPromptDismissed: true }),

  enterSimulation: (options = {}) =>
    set((state) => {
      forceChannel.clear();
      const targetMode = options.mode ?? "simulation";
      const playback = { ...state.playback, isPlaying: false };
      const hasLive = telemetryChannel.size > 0;
      const liveSnapshot = hasLive ? snapshotLiveHandoff() : null;
      const handoffPose =
        options.handoffPose !== undefined
          ? options.handoffPose
          : (liveSnapshot?.handoffPose ?? null);
      const wind = options.wind ?? liveSnapshot?.wind ?? state.wind;
      const seaState = options.seaState ?? state.seaState;
      return {
        mode: targetMode,
        playback,
        handoffPose,
        wind,
        seaState,
        maneuverAssist: null,
        trainingHudCollapsed: false,
      };
    }),

  setPlayback: (patch) => set(({ playback }) => ({ playback: { ...playback, ...patch } })),
  setPlaybackLoop: (loop) => set(({ playback }) => ({ playback: { ...playback, loop } })),
  seekPlayback: (timeSec) =>
    set(({ playback }) => {
      const safeTime = Number.isFinite(timeSec)
        ? Math.max(0, Math.min(playback.durationSec, timeSec))
        : 0;
      return {
        playback: {
          ...playback,
          timeSec: safeTime,
          seekGeneration: playback.seekGeneration + 1,
        },
      };
    }),

  setWind: (patch) => set(({ wind }) => ({ wind: { ...wind, ...patch } })),
  setWindVariation: (patch) =>
    set(({ windVariation }) => ({ windVariation: { ...windVariation, ...patch } })),
  setCurrent: (patch) => set(({ current }) => ({ current: { ...current, ...patch } })),
  setSeaState: (patch) => set(({ seaState }) => ({ seaState: { ...seaState, ...patch } })),
  setWindWaveCoupled: (windWaveCoupled) => set({ windWaveCoupled }),
  setControls: (patch) => set(({ controls }) => ({ controls: { ...controls, ...patch } })),
  setReefLevel: (reefLevel) => set({ reefLevel }),
  setAutopilot: (patch) => set(({ autopilot }) => ({ autopilot: { ...autopilot, ...patch } })),
  setVesselProfileId: (vesselProfileId) => set({ vesselProfileId }),
  setWeatherPreset: (weatherPreset) => set({ weatherPreset }),
  setGraphicsQuality: (graphicsQuality) => set({ graphicsQuality }),
  setPhysicsEngineStatus: (physicsEngineStatus) => set({ physicsEngineStatus }),
  setSceneReady: (sceneReady) => set({ sceneReady }),
  setActiveCourse: (activeCourse) => set({ activeCourse }),
  saveCustomCourse: (course) =>
    set(({ customCourses }) => ({ customCourses: upsertById(customCourses, course) })),
  deleteCustomCourse: (courseId) =>
    set((state) => ({
      customCourses: state.customCourses.filter((c) => c.id !== courseId),
      activeCourse: state.activeCourse.id === courseId ? DEFAULT_COURSE_SPEC : state.activeCourse,
    })),
  setCustomCourses: (customCourses) => set({ customCourses }),
  setActiveMission: (activeMissionId) => set({ activeMissionId, trainingHudCollapsed: false }),
  setMissionStatus: (missionStatus) =>
    set((state) => ({
      missionStatus,
      trainingHudCollapsed:
        missionStatus === "running" || missionStatus === "idle"
          ? false
          : state.trainingHudCollapsed,
    })),
  setActiveScorecard: (activeScorecard) => set({ activeScorecard }),
  addScorecardHistory: (scorecard) =>
    set(({ scorecardHistory }) => ({
      scorecardHistory: upsertById(scorecardHistory, scorecard, true),
    })),
  setScorecardHistory: (scorecardHistory) => set({ scorecardHistory }),
  toggleComparisonTrack: (track) =>
    set(({ comparisonTracks }) => {
      const exists = comparisonTracks.some((entry) => entry.datasetId === track.datasetId);
      if (exists) {
        return {
          comparisonTracks: comparisonTracks.filter((entry) => entry.datasetId !== track.datasetId),
        };
      }
      if (comparisonTracks.length >= MAX_COMPARISON_VESSELS) return { comparisonTracks };
      const color = track.color ?? pickNextComparisonColor(comparisonTracks);
      return {
        comparisonTracks: [...comparisonTracks, { ...track, color }],
      };
    }),
  setComparisonTracks: (tracks) =>
    set({ comparisonTracks: tracks.slice(0, MAX_COMPARISON_VESSELS) }),
  setGhostDatasetId: (ghostDatasetId) => set({ ghostDatasetId }),
  setCameraPreset: (cameraPreset) => set({ cameraPreset }),
  setLayers: (patch) => set(({ layers }) => ({ layers: { ...layers, ...patch } })),
  setAudioEnabled: (audioEnabled) => set({ audioEnabled }),
  setAudioVolume: (audioVolume) =>
    set(({ audioVolume: prev }) => ({
      audioVolume: clampFinite(audioVolume, 0, 1, prev),
    })),
  setAudioStatus: (audioStatus) => set({ audioStatus }),
  setSpeedUnit: (speedUnit) => set({ speedUnit }),
  setMagneticVariationRad: (magneticVariationRad) =>
    set(({ magneticVariationRad: prev }) => ({
      magneticVariationRad: clampFinite(
        magneticVariationRad,
        MIN_MAGNETIC_VARIATION_RAD,
        MAX_MAGNETIC_VARIATION_RAD,
        prev,
      ),
    })),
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
    set((state) => ({
      ...(partial.speedUnit !== undefined ? { speedUnit: partial.speedUnit } : {}),
      ...(partial.magneticVariationRad !== undefined
        ? {
            magneticVariationRad: clampFinite(
              partial.magneticVariationRad,
              MIN_MAGNETIC_VARIATION_RAD,
              MAX_MAGNETIC_VARIATION_RAD,
              state.magneticVariationRad,
            ),
          }
        : {}),
      ...(partial.graphicsQuality !== undefined
        ? { graphicsQuality: partial.graphicsQuality }
        : {}),
      ...(partial.audioVolume !== undefined
        ? { audioVolume: clampFinite(partial.audioVolume, 0, 1, state.audioVolume) }
        : {}),
      ...(partial.weatherPreset !== undefined ? { weatherPreset: partial.weatherPreset } : {}),
    })),
  setLiveStatus: (liveStatus) => set({ liveStatus }),
  setLiveConfig: (patch) => set(({ liveConfig }) => ({ liveConfig: { ...liveConfig, ...patch } })),
  setLiveStats: (patch) => set(({ liveStats }) => ({ liveStats: { ...liveStats, ...patch } })),
  resetLiveSession: () => {
    liveBuffer.clear();
    forceChannel.clear();
    set({ liveStatus: "disconnected", liveStats: DEFAULT_LIVE_STREAM_STATS, maneuverAssist: null });
  },
  setTacticalChartOpen: (tacticalChartOpen) => set({ tacticalChartOpen }),
  setTacticalChartExpanded: (tacticalChartExpanded) => set({ tacticalChartExpanded }),
  setAnalyticsDrawerOpen: (analyticsDrawerOpen) => set({ analyticsDrawerOpen }),
  setVoyageLibraryOpen: (voyageLibraryOpen) => set({ voyageLibraryOpen }),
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

  registerDataset: (dataset) =>
    set((state) => ({
      datasetRegistry: upsertDataset(state.datasetRegistry, dataset),
      builtinDataset: resolveBuiltinDataset(state.builtinDataset, dataset),
      recordedDataset: dataset.meta.source === "recorded" ? dataset : state.recordedDataset,
    })),

  upsertPersistedDataset: (dataset) =>
    set((state) => {
      const nextRegistry = upsertDataset(state.datasetRegistry, dataset);
      const isCurrentActive = state.activeDatasetId === dataset.meta.id;
      return {
        datasetRegistry: nextRegistry,
        builtinDataset: resolveBuiltinDataset(state.builtinDataset, dataset),
        recordedDataset: dataset.meta.source === "recorded" ? dataset : state.recordedDataset,
        ...(isCurrentActive
          ? {
              activeDataset: dataset,
              activeDatasetMeta: dataset.meta,
            }
          : {}),
      };
    }),

  renameDataset: (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return false;
    const state = get();
    const existing = state.datasetRegistry.find((entry) => entry.meta.id === id);
    if (!existing) return false;
    const { autoName: _removed, ...restMeta } = existing.meta;
    const renamed: TelemetryDataset = {
      ...existing,
      meta: { ...restMeta, name: trimmed },
    };
    set((current) => ({
      datasetRegistry: upsertDataset(current.datasetRegistry, renamed),
      activeDataset: current.activeDatasetId === id ? renamed : current.activeDataset,
      activeDatasetMeta: current.activeDatasetId === id ? renamed.meta : current.activeDatasetMeta,
      builtinDataset: current.builtinDataset?.meta.id === id ? renamed : current.builtinDataset,
      recordedDataset: current.recordedDataset?.meta.id === id ? renamed : current.recordedDataset,
      comparisonTracks: current.comparisonTracks.map((track) =>
        track.datasetId === id ? { ...track, label: trimmed } : track,
      ),
    }));
    return true;
  },

  selectDataset: (id) => {
    const state = get();
    const found = state.datasetRegistry.find((entry) => entry.meta.id === id);
    if (!found) return false;
    set({
      ...buildActiveDatasetPatch(found, state.playback.loop),
      preferredReplayDatasetId: found.meta.id,
    });
    return true;
  },

  removeDataset: (id) =>
    set((state) => {
      const nextRegistry = state.datasetRegistry.filter((entry) => entry.meta.id !== id);
      const nextBuiltin = state.builtinDataset?.meta.id === id ? null : state.builtinDataset;
      const nextRecorded = state.recordedDataset?.meta.id === id ? null : state.recordedDataset;
      const nextComparisons = state.comparisonTracks.filter((track) => track.datasetId !== id);
      const nextGhost = state.ghostDatasetId === id ? null : state.ghostDatasetId;
      const preferred =
        state.preferredReplayDatasetId === id ? null : state.preferredReplayDatasetId;
      if (state.activeDatasetId !== id) {
        return {
          datasetRegistry: nextRegistry,
          builtinDataset: nextBuiltin,
          recordedDataset: nextRecorded,
          comparisonTracks: nextComparisons,
          ghostDatasetId: nextGhost,
          preferredReplayDatasetId: preferred,
        };
      }
      const fallback = nextRecorded ?? nextBuiltin ?? nextRegistry[0] ?? null;
      return {
        datasetRegistry: nextRegistry,
        builtinDataset: nextBuiltin,
        recordedDataset: nextRecorded,
        comparisonTracks: nextComparisons,
        ghostDatasetId: nextGhost,
        preferredReplayDatasetId: fallback?.meta.id ?? null,
        ...buildActiveDatasetPatch(fallback, state.playback.loop),
      };
    }),

  setActiveDataset: (dataset) =>
    set((state) => {
      if (dataset === null) {
        return {
          ...buildActiveDatasetPatch(null, state.playback.loop),
          preferredReplayDatasetId: null,
        };
      }
      return {
        ...buildActiveDatasetPatch(dataset, state.playback.loop),
        datasetRegistry: upsertDataset(state.datasetRegistry, dataset),
        builtinDataset: resolveBuiltinDataset(state.builtinDataset, dataset),
        recordedDataset: dataset.meta.source === "recorded" ? dataset : state.recordedDataset,
        preferredReplayDatasetId: dataset.meta.id,
      };
    }),

  setRecordedDataset: (recordedDataset) =>
    set((state) => {
      if (recordedDataset === null) {
        const droppedId = state.recordedDataset?.meta.id ?? null;
        const nextRegistry =
          droppedId === null
            ? state.datasetRegistry
            : state.datasetRegistry.filter(
                (entry) => !(entry.meta.id === droppedId && entry.meta.source === "recorded"),
              );
        const droppedWasActive =
          droppedId !== null &&
          state.activeDatasetId === droppedId &&
          state.activeDataset?.meta.source === "recorded";
        if (droppedWasActive) {
          const fallback = state.builtinDataset ?? nextRegistry[0] ?? null;
          return {
            recordedDataset: null,
            datasetRegistry: nextRegistry,
            preferredReplayDatasetId: fallback?.meta.id ?? null,
            ...buildActiveDatasetPatch(fallback, state.playback.loop),
          };
        }
        return {
          recordedDataset: null,
          datasetRegistry: nextRegistry,
          preferredReplayDatasetId:
            state.preferredReplayDatasetId === droppedId ? null : state.preferredReplayDatasetId,
        };
      }
      return {
        recordedDataset,
        datasetRegistry: upsertDataset(state.datasetRegistry, recordedDataset),
        preferredReplayDatasetId: recordedDataset.meta.id,
      };
    }),

  setRecording: (isRecording) => set({ isRecording }),

  requestSimReset: () => {
    // The simulation clock restarts at zero, so later frames cannot extend the same take.
    recordingBuffer.stop();
    forceChannel.clear();
    set(({ simResetVersion }) => ({
      simResetVersion: simResetVersion + 1,
      handoffPose: null,
      isRecording: false,
      autopilot: DEFAULT_AUTOPILOT_STATE,
      maneuverAssist: null,
    }));
  },
}));
