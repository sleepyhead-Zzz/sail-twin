import type { BoatRigDimensions } from "./boat";
import type { MutableVec3, Vec3 } from "./coordinates";
import type { CanonicalTelemetryFrame, DatasetSeaState } from "./telemetry";

/** Standard gravitational acceleration in m/s² shared across waves, buoyancy, and Rapier. */
export const GRAVITY_MPS2 = 9.80665;

export type AppMode = "replay" | "simulation" | "training" | "live";
export type ViewMode = "showcase" | "pro";
export type CameraPreset = "chase" | "stern" | "cockpit" | "overview" | "cinematic";
export type ManeuverAssistKind = "tack" | "gybe";

export const DEFAULT_VIEW_MODE: ViewMode = "showcase";
export const CAMERA_PRESETS: readonly CameraPreset[] = [
  "chase",
  "stern",
  "cockpit",
  "overview",
  "cinematic",
];
export type PlaybackSpeed = 0.5 | 1 | 2 | 4;
export type SeaStatePresetId = "calm" | "moderate" | "fresh" | "storm";
export type AutopilotMode = "off" | "heading" | "awa";
export type VesselProfileId = "trainer-7m" | "racer-11m" | "cruiser-13m";
export type WeatherPresetId = "midday" | "golden" | "squall" | "dusk";
export type GraphicsQuality = "low" | "medium" | "high";
export type ReefLevel = 0 | 1 | 2;
export type PhysicsEngineStatus = "idle" | "loading" | "ready" | "error";
export type SpeedUnit = "knots" | "mps" | "kmh";
export type AudioStatus = "muted" | "active" | "blocked" | "unsupported";

export interface PersistedSettings {
  readonly speedUnit: SpeedUnit;
  /** Magnetic declination/variation in radians, clamped to [-π/6, π/6] (east positive). */
  readonly magneticVariationRad: number;
  readonly graphicsQuality: GraphicsQuality;
  /** True once the user has picked a quality; adaptive quality then leaves it alone. */
  readonly graphicsQualityLocked: boolean;
  /** Master ocean/interaction audio volume in [0, 1]. */
  readonly audioVolume: number;
  readonly weatherPreset: WeatherPresetId;
}

export const MIN_MAGNETIC_VARIATION_RAD = -Math.PI / 6;
export const MAX_MAGNETIC_VARIATION_RAD = Math.PI / 6;
export const DEFAULT_MAGNETIC_VARIATION_RAD = 0;
export const DEFAULT_AUDIO_VOLUME = 0.75;

export const DEFAULT_PERSISTED_SETTINGS: PersistedSettings = {
  speedUnit: "knots",
  magneticVariationRad: DEFAULT_MAGNETIC_VARIATION_RAD,
  graphicsQuality: "high",
  graphicsQualityLocked: false,
  audioVolume: DEFAULT_AUDIO_VOLUME,
  weatherPreset: "golden",
};

export type WindParams = Pick<CanonicalTelemetryFrame, "trueWindSpeedMps" | "trueWindDirRad">;

/** Deterministic wind gust and oscillating shift modulation layered onto base WindParams. */
export interface WindVariationParams {
  /** Peak gust amplitude in m/s (>= 0). Zero disables gusts. */
  readonly gustAmplitudeMps: number;
  /** Dominant gust period in seconds (> 0). */
  readonly gustPeriodSec: number;
  /** Oscillating direction shift amplitude in rad (>= 0). Zero disables shifts. */
  readonly shiftAmplitudeRad: number;
  /** Dominant shift oscillation period in seconds (> 0). */
  readonly shiftPeriodSec: number;
  /** Deterministic PRNG seed for gust/shift phases. */
  readonly seed: number;
}

export interface WindFieldParams extends WindParams, WindVariationParams {}

export interface CurrentParams {
  /** Steady ocean current speed in m/s (>= 0). */
  readonly speedMps: number;
  /** Set bearing the current flows TOWARD, clockwise from north in [0, 2π) rad. */
  readonly setDirRad: number;
}

export type SeaStateParams = DatasetSeaState;

export interface SeaStatePreset {
  readonly id: SeaStatePresetId;
  readonly trueWindSpeedMps: number;
  readonly waveHeightM: number;
  readonly wavePeriodSec: number;
}

export interface PolarTable {
  /** True wind speed breakpoints in m/s, strictly ascending. */
  readonly twsMps: readonly number[];
  /** True wind angle magnitudes in rad in [0, π], strictly ascending. */
  readonly twaRad: readonly number[];
  /** Target boat speed in m/s indexed as speedsMps[twsIndex][twaIndex]. */
  readonly speedsMps: readonly (readonly number[])[];
}

export interface StabilityCurveParams {
  /** Initial metacentric height GM in metres. */
  readonly gmM: number;
  /** Maximum hydrostatic righting arm GZ_max in metres. */
  readonly maxGzM: number;
  /** Heel angle at which GZ_max occurs (rad), typically ~0.85–1.15 rad. */
  readonly maxGzAngleRad: number;
  /** Angle of vanishing stability AVS (rad), typically ~1.85–2.25 rad. */
  readonly avsRad: number;
}

export interface VesselProfile {
  readonly id: VesselProfileId;
  readonly name: string;
  readonly dimensions: BoatRigDimensions;
  /** Principal moments of inertia (pitch, yaw, roll) in kg·m² about the waterline origin. */
  readonly inertiaDiagonal: Vec3;
  readonly mainSailAreaM2: number;
  readonly jibSailAreaM2: number;
  readonly sailCeHeightM: number;
  readonly mainCeZM: number;
  readonly jibCeZM: number;
  /** Minimum close-hauled no-go angle magnitude in rad. */
  readonly noGoRad: number;
  /** Displacement hull speed threshold in m/s where wave-making drag rises steeply. */
  readonly hullSpeedMps: number;
  readonly hullDragScale: number;
  readonly keelAuthorityScale: number;
  readonly rudderAuthorityScale: number;
  readonly angularDampingScale: number;
  readonly stability: StabilityCurveParams;
  readonly polar: PolarTable;
  /** Uniform visual scale factor relative to the 11m reference sloop model. */
  readonly visualScale: number;
}

export interface AutopilotState {
  readonly mode: AutopilotMode;
  /** Heading in [0, 2π) for heading mode, or apparent wind angle in [-π, π] for awa mode. */
  readonly targetRad: number;
}

export interface ControlInputs {
  readonly rudderAngleRad: number;
  readonly mainSailAngleRad: number;
  readonly jibSailAngleRad: number;
  readonly autoTrim: boolean;
}

export type ComparisonAlignment = "timestamp" | "start";

export interface ComparisonTrackConfig {
  readonly datasetId: string;
  readonly label: string;
  readonly color: string;
  readonly alignment: ComparisonAlignment;
  readonly isGhost: boolean;
}

export interface LayerVisibility {
  readonly track: boolean;
  readonly windVectors: boolean;
  readonly hud: boolean;
  readonly laylines: boolean;
  readonly courseOverlay: boolean;
  readonly airflow: boolean;
  readonly forceVectors: boolean;
  readonly bowArc: boolean;
}

export interface ManeuverAssistState {
  readonly kind: ManeuverAssistKind;
  /** Target magnetic/true world heading in [0, 2π) rad on the opposite tack. */
  readonly targetHeadingRad: number;
  /** Simulation or playback timestamp in seconds when the assist was triggered. */
  readonly startedAtSec: number;
}

export interface ForceBreakdownSnapshot {
  /** World-frame aerodynamic drive force along the vessel's heading axis (N). */
  readonly sailDriveWorld: Vec3;
  /** World-frame aerodynamic lateral/heeling force perpendicular to heading (N). */
  readonly sailSideWorld: Vec3;
  /** World-frame hydrodynamic lateral keel resistance force (N). */
  readonly keelSideWorld: Vec3;
  /** World-frame apparent wind velocity vector (m/s, direction airflow travels). */
  readonly apparentWindWorld: Vec3;
  /** True when the snapshot contains active sailing forces rather than a cleared/calm state. */
  readonly active: boolean;
}

export interface MutableForceBreakdownSnapshot {
  readonly sailDriveWorld: MutableVec3;
  readonly sailSideWorld: MutableVec3;
  readonly keelSideWorld: MutableVec3;
  readonly apparentWindWorld: MutableVec3;
  active: boolean;
}

export function createEmptyForceBreakdown(): MutableForceBreakdownSnapshot {
  return {
    sailDriveWorld: { x: 0, y: 0, z: 0 },
    sailSideWorld: { x: 0, y: 0, z: 0 },
    keelSideWorld: { x: 0, y: 0, z: 0 },
    apparentWindWorld: { x: 0, y: 0, z: 0 },
    active: false,
  };
}

export interface PlaybackState {
  readonly timeSec: number;
  readonly durationSec: number;
  readonly isPlaying: boolean;
  readonly speed: PlaybackSpeed;
  readonly loop: boolean;
  /** Monotonic seek counter incremented by explicit seeks to avoid timestamp nudge hacks. */
  readonly seekGeneration: number;
}

/** Independent aerodynamic sail fill/luff state driven by actual trim vs apparent wind. */
export interface SailAerodynamicState {
  /** Mainsail leeward fill fullness in [-1, 1] (negative = port, positive = starboard). */
  readonly mainFill: number;
  /** Mainsail luffing intensity in [0, 1]. */
  readonly mainLuff: number;
  /** Jib leeward fill fullness in [-1, 1] (negative = port, positive = starboard). */
  readonly jibFill: number;
  /** Jib luffing intensity in [0, 1]. */
  readonly jibLuff: number;
}

export interface ForceTorqueResult {
  /** World-frame force in N for Rapier addForce. */
  readonly forceWorld: Vec3;
  /** World-frame torque in N·m for Rapier addTorque. */
  readonly torqueWorld: Vec3;
  /** Submersion ratio in [0, 1] across buoyancy stations (0 when airborne). */
  readonly submersionRatio?: number;
  /** Independent aerodynamic state of mainsail and jib for visual cloth/tell-tales. */
  readonly sailState?: SailAerodynamicState;
}

export type SailboatPoseSnapshot = Pick<
  CanonicalTelemetryFrame,
  "x" | "y" | "z" | "headingRad" | "pitchRad" | "rollRad" | "vx" | "vy" | "vz"
> & {
  /** Optional world-frame angular velocity in rad/s for smooth replay -> simulation handoff. */
  readonly angularVelocityWorld?: Vec3;
  readonly rudderAngleRad?: number;
  readonly mainSailAngleRad?: number;
  readonly jibSailAngleRad?: number;
};

export const SEA_STATE_PRESETS: Readonly<Record<SeaStatePresetId, SeaStatePreset>> = {
  calm: { id: "calm", trueWindSpeedMps: 3.5, waveHeightM: 0.45, wavePeriodSec: 4.5 },
  moderate: { id: "moderate", trueWindSpeedMps: 7.5, waveHeightM: 1.35, wavePeriodSec: 5.8 },
  fresh: { id: "fresh", trueWindSpeedMps: 12.5, waveHeightM: 2.3, wavePeriodSec: 6.8 },
  storm: { id: "storm", trueWindSpeedMps: 18.5, waveHeightM: 3.3, wavePeriodSec: 7.6 },
};

export const DEFAULT_WIND_PARAMS: WindParams = { trueWindSpeedMps: 6, trueWindDirRad: Math.PI / 4 };
export const DEFAULT_WIND_VARIATION: WindVariationParams = {
  gustAmplitudeMps: 0,
  gustPeriodSec: 18,
  shiftAmplitudeRad: 0,
  shiftPeriodSec: 45,
  seed: 2026,
};
export const DEFAULT_CURRENT_PARAMS: CurrentParams = {
  speedMps: 0,
  setDirRad: 0,
};
export const DEFAULT_SEA_STATE: SeaStateParams = {
  waveHeightM: 1.25,
  wavePeriodSec: 5.8,
  waveDirRad: Math.PI / 4,
};
export const DEFAULT_AUTOPILOT_STATE: AutopilotState = {
  mode: "off",
  targetRad: 0,
};
export const DEFAULT_CONTROL_INPUTS: ControlInputs = {
  rudderAngleRad: 0,
  mainSailAngleRad: 0,
  jibSailAngleRad: 0,
  autoTrim: true,
};
/** Showcase keeps the sea clear; the expert view overlays wind, flow and tactical aids. */
export const VIEW_MODE_LAYERS: Readonly<Record<ViewMode, LayerVisibility>> = {
  showcase: {
    track: true,
    windVectors: false,
    hud: true,
    laylines: false,
    courseOverlay: true,
    airflow: false,
    forceVectors: false,
    bowArc: false,
  },
  pro: {
    track: true,
    windVectors: false,
    hud: true,
    laylines: false,
    courseOverlay: true,
    airflow: true,
    forceVectors: false,
    bowArc: true,
  },
};
export const DEFAULT_LAYER_VISIBILITY: LayerVisibility = VIEW_MODE_LAYERS[DEFAULT_VIEW_MODE];
export const DEFAULT_PLAYBACK_STATE: PlaybackState = {
  timeSec: 0,
  durationSec: 0,
  isPlaying: false,
  speed: 1,
  loop: true,
  seekGeneration: 0,
};
