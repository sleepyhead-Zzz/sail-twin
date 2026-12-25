import { create } from "zustand";
import {
  DEFAULT_AUTOPILOT_STATE,
  DEFAULT_CONTROL_INPUTS,
  DEFAULT_LAYER_VISIBILITY,
  DEFAULT_PLAYBACK_STATE,
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_PARAMS,
  type AppMode,
  type AutopilotState,
  type CameraPreset,
  type ControlInputs,
  type LayerVisibility,
  type PlaybackState,
  type SailboatPoseSnapshot,
  type SeaStateParams,
  type TelemetryDataset,
  type TelemetryDatasetMeta,
  type WindParams,
} from "@/contracts";
import { recordingBuffer } from "./recordingBuffer";
import { telemetryChannel } from "./telemetryChannel";

export interface AppState {
  mode: AppMode;
  playback: PlaybackState;
  wind: WindParams;
  seaState: SeaStateParams;
  windWaveCoupled: boolean;
  controls: ControlInputs;
  autopilot: AutopilotState;
  cameraPreset: CameraPreset;
  layers: LayerVisibility;
  audioEnabled: boolean;
  activeDataset: TelemetryDataset | null;
  activeDatasetMeta: TelemetryDatasetMeta | null;
  builtinDataset: TelemetryDataset | null;
  recordedDataset: TelemetryDataset | null;
  isRecording: boolean;
  handoffPose: SailboatPoseSnapshot | null;
  simResetVersion: number;
  setMode(mode: AppMode): void;
  setPlayback(patch: Partial<PlaybackState>): void;
  setWind(patch: Partial<WindParams>): void;
  setSeaState(patch: Partial<SeaStateParams>): void;
  setWindWaveCoupled(windWaveCoupled: boolean): void;
  setControls(patch: Partial<ControlInputs>): void;
  setAutopilot(patch: Partial<AutopilotState>): void;
  setCameraPreset(cameraPreset: CameraPreset): void;
  setLayers(patch: Partial<LayerVisibility>): void;
  setAudioEnabled(audioEnabled: boolean): void;
  setActiveDataset(dataset: TelemetryDataset | null): void;
  setRecordedDataset(dataset: TelemetryDataset | null): void;
  setRecording(isRecording: boolean): void;
  requestSimReset(): void;
}

function selectDataset(dataset: TelemetryDataset | null) {
  return {
    activeDataset: dataset,
    activeDatasetMeta: dataset?.meta ?? null,
    playback: dataset
      ? { ...DEFAULT_PLAYBACK_STATE, durationSec: dataset.meta.durationSec }
      : DEFAULT_PLAYBACK_STATE,
  };
}

export const useAppStore = create<AppState>((set) => ({
  mode: "replay",
  playback: DEFAULT_PLAYBACK_STATE,
  wind: DEFAULT_WIND_PARAMS,
  seaState: DEFAULT_SEA_STATE,
  windWaveCoupled: true,
  controls: DEFAULT_CONTROL_INPUTS,
  autopilot: DEFAULT_AUTOPILOT_STATE,
  cameraPreset: "chase",
  layers: DEFAULT_LAYER_VISIBILITY,
  audioEnabled: false,
  activeDataset: null,
  activeDatasetMeta: null,
  builtinDataset: null,
  recordedDataset: null,
  isRecording: false,
  handoffPose: null,
  simResetVersion: 0,

  setMode: (mode) =>
    set((state) => {
      if (mode === "replay") {
        return {
          mode,
          ...selectDataset(state.recordedDataset ?? state.builtinDataset),
          isRecording: false,
          handoffPose: null,
          autopilot: DEFAULT_AUTOPILOT_STATE,
        };
      }
      const playback = { ...state.playback, isPlaying: false };
      if (mode === state.mode) return state.playback.isPlaying ? { playback } : state;
      if (telemetryChannel.size === 0) return { mode, playback, handoffPose: null };
      const {
        x,
        y,
        z,
        headingRad,
        pitchRad,
        rollRad,
        vx,
        vy,
        vz,
        trueWindSpeedMps,
        trueWindDirRad,
      } = telemetryChannel.getLiveFrame();
      return {
        mode,
        playback,
        handoffPose: { x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz },
        wind: { trueWindSpeedMps, trueWindDirRad },
      };
    }),
  setPlayback: (patch) => set(({ playback }) => ({ playback: { ...playback, ...patch } })),
  setWind: (patch) => set(({ wind }) => ({ wind: { ...wind, ...patch } })),
  setSeaState: (patch) => set(({ seaState }) => ({ seaState: { ...seaState, ...patch } })),
  setWindWaveCoupled: (windWaveCoupled) => set({ windWaveCoupled }),
  setControls: (patch) => set(({ controls }) => ({ controls: { ...controls, ...patch } })),
  setAutopilot: (patch) => set(({ autopilot }) => ({ autopilot: { ...autopilot, ...patch } })),
  setCameraPreset: (cameraPreset) => set({ cameraPreset }),
  setLayers: (patch) => set(({ layers }) => ({ layers: { ...layers, ...patch } })),
  setAudioEnabled: (audioEnabled) => set({ audioEnabled }),
  setActiveDataset: (dataset) =>
    set((state) => ({
      ...selectDataset(dataset),
      builtinDataset: dataset?.meta.source === "builtin" ? dataset : state.builtinDataset,
    })),
  setRecordedDataset: (recordedDataset) => set({ recordedDataset }),
  setRecording: (isRecording) => set({ isRecording }),
  requestSimReset: () => {
    // The simulation clock restarts at zero, so later frames cannot extend the same take.
    recordingBuffer.stop();
    set(({ simResetVersion }) => ({
      simResetVersion: simResetVersion + 1,
      handoffPose: null,
      isRecording: false,
      autopilot: DEFAULT_AUTOPILOT_STATE,
    }));
  },
}));
