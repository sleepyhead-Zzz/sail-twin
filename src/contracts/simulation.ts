import type { Vec3 } from "./coordinates";
import type { CanonicalTelemetryFrame } from "./telemetry";

export type AppMode = "replay" | "simulation";
export type CameraPreset = "chase" | "stern" | "overview";
export type PlaybackSpeed = 0.5 | 1 | 2 | 4;

export type WindParams = Pick<CanonicalTelemetryFrame, "trueWindSpeedMps" | "trueWindDirRad">;

export interface SeaStateParams {
  readonly waveHeightM: number;
  readonly wavePeriodSec: number;
  /** Meteorological COMING FROM bearing, clockwise from north in [0, 2π), like trueWindDirRad. */
  readonly waveDirRad: number;
}

export interface ControlInputs {
  readonly rudderAngleRad: number;
  readonly mainSailAngleRad: number;
  readonly jibSailAngleRad: number;
  readonly autoTrim: boolean;
}

export interface LayerVisibility {
  readonly track: boolean;
  readonly windVectors: boolean;
  readonly hud: boolean;
}

export interface PlaybackState {
  readonly timeSec: number;
  readonly durationSec: number;
  readonly isPlaying: boolean;
  readonly speed: PlaybackSpeed;
}

export interface ForceTorqueResult {
  /** World-frame force in N for Rapier addForce. */
  readonly forceWorld: Vec3;
  /** World-frame torque in N·m for Rapier addTorque. */
  readonly torqueWorld: Vec3;
}

export type SailboatPoseSnapshot = Pick<
  CanonicalTelemetryFrame,
  "x" | "y" | "z" | "headingRad" | "pitchRad" | "rollRad" | "vx" | "vy" | "vz"
>;

export const DEFAULT_WIND_PARAMS: WindParams = { trueWindSpeedMps: 6, trueWindDirRad: Math.PI / 4 };
export const DEFAULT_SEA_STATE: SeaStateParams = {
  waveHeightM: 0.65,
  wavePeriodSec: 6.5,
  waveDirRad: Math.PI / 4,
};
export const DEFAULT_CONTROL_INPUTS: ControlInputs = {
  rudderAngleRad: 0,
  mainSailAngleRad: 0,
  jibSailAngleRad: 0,
  autoTrim: true,
};
export const DEFAULT_LAYER_VISIBILITY: LayerVisibility = {
  track: true,
  windVectors: false,
  hud: true,
};
export const DEFAULT_PLAYBACK_STATE: PlaybackState = {
  timeSec: 0,
  durationSec: 0,
  isPlaying: false,
  speed: 1,
};
