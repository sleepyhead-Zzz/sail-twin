import { DEFAULT_AUTOPILOT_STATE, normalizeAngle2Pi } from "@/contracts";
import { forceChannel } from "../forceChannel";
import { recordingBuffer } from "../recordingBuffer";
import { telemetryChannel } from "../telemetryChannel";
import { type AppSliceCreator, type SimActions } from "./types";

export const createSimSlice: AppSliceCreator<SimActions> = (set) => ({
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
  setPhysicsEngineStatus: (physicsEngineStatus) => set({ physicsEngineStatus }),

  triggerManeuverAssist: (kind, targetHeadingRad, startedAtSec) => {
    set({
      maneuverAssist: {
        kind,
        targetHeadingRad: normalizeAngle2Pi(targetHeadingRad),
        startedAtSec: startedAtSec ?? telemetryChannel.getLiveFrame().timestampSec,
      },
    });
  },
  clearManeuverAssist: () => set({ maneuverAssist: null }),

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
});
