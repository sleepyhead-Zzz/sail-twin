import { create } from "zustand";
import { DEFAULT_AUTOPILOT_STATE, type SailboatPoseSnapshot, type WindParams } from "@/contracts";
import { forceChannel } from "./forceChannel";
import { multiVesselChannel } from "./multiVesselChannel";
import { createLiveSlice } from "./slices/liveSlice";
import {
  buildActiveDatasetPatch,
  createReplaySlice,
  resolveReplayDataset,
} from "./slices/replaySlice";
import { createSimSlice } from "./slices/simSlice";
import { createTrainingSlice } from "./slices/trainingSlice";
import {
  DEFAULT_APP_STATE,
  type AppState,
  type EnterSimulationOptions,
  type MobilePanelId,
  type ToggleComparisonTrackInput,
} from "./slices/types";
import { createUiSlice } from "./slices/uiSlice";
import { telemetryChannel } from "./telemetryChannel";

export type { AppState, EnterSimulationOptions, MobilePanelId, ToggleComparisonTrackInput };

function snapshotLiveHandoff(): { handoffPose: SailboatPoseSnapshot; wind: WindParams } {
  const { x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz, trueWindSpeedMps, trueWindDirRad } =
    telemetryChannel.getLiveFrame();
  return {
    handoffPose: { x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz },
    wind: { trueWindSpeedMps, trueWindDirRad },
  };
}

function buildReplayTransition(state: AppState) {
  forceChannel.clear();
  const target = resolveReplayDataset(state);
  return {
    mode: "replay" as const,
    ...buildActiveDatasetPatch(target, state.playback.loop),
    preferredReplayDatasetId: target?.meta.id ?? null,
    isRecording: false,
    handoffPose: null,
    autopilot: DEFAULT_AUTOPILOT_STATE,
    maneuverAssist: null,
    trainingHudCollapsed: false,
  };
}

function buildLiveTransition(state: AppState) {
  forceChannel.clear();
  multiVesselChannel.clearAll();
  return {
    mode: "live" as const,
    playback: { ...state.playback, isPlaying: false },
    isRecording: false,
    handoffPose: null,
    autopilot: DEFAULT_AUTOPILOT_STATE,
    maneuverAssist: null,
    trainingHudCollapsed: false,
  };
}

function buildSimulationTransition(state: AppState, options: EnterSimulationOptions) {
  forceChannel.clear();
  const targetMode = options.mode ?? "simulation";
  const playback = { ...state.playback, isPlaying: false };
  const liveSnapshot = telemetryChannel.size > 0 ? snapshotLiveHandoff() : null;
  const handoffPose =
    options.handoffPose !== undefined ? options.handoffPose : (liveSnapshot?.handoffPose ?? null);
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
}

export const useAppStore = create<AppState>((set, get, store) => ({
  ...DEFAULT_APP_STATE,
  ...createSimSlice(set, get, store),
  ...createReplaySlice(set, get, store),
  ...createTrainingSlice(set, get, store),
  ...createLiveSlice(set, get, store),
  ...createUiSlice(set, get, store),

  setMode: (mode) => {
    if (mode === "replay") {
      set(buildReplayTransition);
      return;
    }
    if (mode === "live") {
      set(buildLiveTransition);
      return;
    }
    set((state) => {
      const playback = { ...state.playback, isPlaying: false };
      if (mode === state.mode) return state.playback.isPlaying ? { playback } : state;
      return buildSimulationTransition(state, { mode });
    });
  },

  enterSimulation: (options = {}) => set((state) => buildSimulationTransition(state, options)),
  enterReplay: () => set(buildReplayTransition),
  enterTraining: (options = {}) =>
    set((state) => buildSimulationTransition(state, { ...options, mode: "training" })),
  enterLive: () => set(buildLiveTransition),
}));
