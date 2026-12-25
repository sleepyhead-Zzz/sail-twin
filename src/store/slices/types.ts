import type { StateCreator } from "zustand";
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

export interface EnterSimulationOptions {
  readonly mode?: "simulation" | "training";
  readonly handoffPose?: SailboatPoseSnapshot | null;
  readonly wind?: WindParams;
  readonly seaState?: SeaStateParams;
}

export type ToggleComparisonTrackInput = Omit<ComparisonTrackConfig, "color"> & {
  readonly color?: string;
};

/** Single-panel slots enforced mutually exclusive on mobile viewports. */
export type MobilePanelId = "hud" | "chart" | "sim" | "voyages" | "analytics";

export const DEFAULT_APP_STATE = {
  mode: "replay" as AppMode,
  viewMode: DEFAULT_VIEW_MODE,
  showcaseTourActive: false,
  showcaseTourStep: 0,
  maneuverAssist: null as ManeuverAssistState | null,
  audioPromptDismissed: false,
  playback: DEFAULT_PLAYBACK_STATE,
  wind: DEFAULT_WIND_PARAMS,
  windVariation: DEFAULT_WIND_VARIATION,
  current: DEFAULT_CURRENT_PARAMS,
  seaState: DEFAULT_SEA_STATE,
  windWaveCoupled: true,
  controls: DEFAULT_CONTROL_INPUTS,
  reefLevel: 0 as ReefLevel,
  autopilot: DEFAULT_AUTOPILOT_STATE,
  vesselProfileId: "racer-11m" as VesselProfileId,
  weatherPreset: "golden" as WeatherPresetId,
  graphicsQuality: "high" as GraphicsQuality,
  graphicsQualityLocked: false as boolean,
  /** Adaptive multiplier on the device pixel ratio, in (0, 1]. */
  renderScale: 1 as number,
  physicsEngineStatus: "idle" as PhysicsEngineStatus,
  sceneReady: false,
  activeCourse: DEFAULT_COURSE_SPEC,
  customCourses: [] as readonly CourseSpec[],
  activeMissionId: null as MissionId | null,
  missionStatus: "idle" as MissionRunStatus,
  activeScorecard: null as MissionScorecard | null,
  scorecardHistory: [] as readonly MissionScorecard[],
  comparisonTracks: [] as readonly ComparisonTrackConfig[],
  ghostDatasetId: null as string | null,
  cameraPreset: "chase" as CameraPreset,
  layers: DEFAULT_LAYER_VISIBILITY,
  audioEnabled: false,
  audioVolume: DEFAULT_AUDIO_VOLUME as number,
  audioStatus: "muted" as AudioStatus,
  speedUnit: "knots" as SpeedUnit,
  magneticVariationRad: DEFAULT_MAGNETIC_VARIATION_RAD as number,
  presentationMode: false,
  settingsModalOpen: false,
  shortcutHelpOpen: false,
  gamepadConnected: false,
  gamepadName: null as string | null,
  liveStatus: "disconnected" as LiveStreamStatus,
  liveConfig: DEFAULT_LIVE_CONNECTION_CONFIG,
  liveStats: DEFAULT_LIVE_STREAM_STATS,
  tacticalChartOpen: false,
  tacticalChartExpanded: false,
  analyticsDrawerOpen: false,
  voyageLibraryOpen: false,
  chartTileOverlayEnabled: false,
  courseEditorOpen: false,
  trainingPanelOpen: false,
  trainingHudCollapsed: false,
  scorecardModalOpen: false,
  activeMobilePanel: null as MobilePanelId | null,
  datasetRegistry: [] as readonly TelemetryDataset[],
  activeDatasetId: null as string | null,
  activeDataset: null as TelemetryDataset | null,
  activeDatasetMeta: null as TelemetryDatasetMeta | null,
  builtinDataset: null as TelemetryDataset | null,
  recordedDataset: null as TelemetryDataset | null,
  /** Internal replay target preserved across Replay -> Simulation -> Replay switches. */
  preferredReplayDatasetId: null as string | null,
  isRecording: false,
  handoffPose: null as SailboatPoseSnapshot | null,
  simResetVersion: 0,
};

export type AppStateValues = typeof DEFAULT_APP_STATE;

export interface SimActions {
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
  setPhysicsEngineStatus(physicsEngineStatus: PhysicsEngineStatus): void;
  triggerManeuverAssist(
    kind: ManeuverAssistKind,
    targetHeadingRad: number,
    startedAtSec?: number,
  ): void;
  clearManeuverAssist(): void;
  requestSimReset(): void;
}

export interface ReplayActions {
  setPlayback(patch: Partial<PlaybackState>): void;
  setPlaybackLoop(loop: boolean): void;
  seekPlayback(timeSec: number): void;
  toggleComparisonTrack(track: ToggleComparisonTrackInput): void;
  setComparisonTracks(tracks: readonly ComparisonTrackConfig[]): void;
  setGhostDatasetId(datasetId: string | null): void;
  registerDataset(dataset: TelemetryDataset): void;
  upsertPersistedDataset(dataset: TelemetryDataset): void;
  renameDataset(id: string, name: string): boolean;
  selectDataset(id: string): boolean;
  removeDataset(id: string): void;
  setActiveDataset(dataset: TelemetryDataset | null): void;
  setRecordedDataset(dataset: TelemetryDataset | null): void;
  setRecording(isRecording: boolean): void;
}

export interface TrainingActions {
  setActiveCourse(activeCourse: CourseSpec): void;
  saveCustomCourse(course: CourseSpec): void;
  deleteCustomCourse(courseId: string): void;
  setCustomCourses(courses: readonly CourseSpec[]): void;
  setActiveMission(missionId: MissionId | null): void;
  setMissionStatus(missionStatus: MissionRunStatus): void;
  setActiveScorecard(scorecard: MissionScorecard | null): void;
  addScorecardHistory(scorecard: MissionScorecard): void;
  setScorecardHistory(history: readonly MissionScorecard[]): void;
}

export interface LiveActions {
  setLiveStatus(liveStatus: LiveStreamStatus): void;
  setLiveConfig(patch: Partial<LiveConnectionConfig>): void;
  setLiveStats(patch: Partial<LiveStreamStats>): void;
  resetLiveSession(): void;
}

export interface UiActions {
  setViewMode(viewMode: ViewMode): void;
  toggleViewMode(): void;
  startShowcaseTour(): void;
  stopShowcaseTour(): void;
  setShowcaseTourStep(step: number): void;
  dismissAudioPrompt(): void;
  /** A choice by the user: fixes the tier at full resolution until `unlockGraphicsQuality`. */
  setGraphicsQuality(graphicsQuality: GraphicsQuality): void;
  /** Hands quality back to the adaptive governor, starting from the default tier. */
  unlockGraphicsQuality(): void;
  /** The governor's own adjustment; ignored while the user's choice is locked. */
  adaptGraphics(step: { readonly quality: GraphicsQuality; readonly renderScale: number }): void;
  setSceneReady(sceneReady: boolean): void;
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
  setActiveMobilePanel(panel: MobilePanelId | null): void;
  toggleMobilePanel(panel: MobilePanelId): void;
}

export interface ModeActions {
  setMode(mode: AppMode): void;
  enterSimulation(options?: EnterSimulationOptions): void;
  enterReplay(): void;
  enterTraining(options?: Omit<EnterSimulationOptions, "mode">): void;
  enterLive(): void;
}

export type AppState = AppStateValues &
  SimActions &
  ReplayActions &
  TrainingActions &
  LiveActions &
  UiActions &
  ModeActions;

export type AppSliceCreator<T> = StateCreator<AppState, [], [], T>;
