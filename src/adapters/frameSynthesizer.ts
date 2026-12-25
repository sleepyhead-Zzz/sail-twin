import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_WIND_PARAMS,
  DEG_TO_RAD,
  MAX_RUDDER_RAD,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type SeaStateParams,
} from "@/contracts";
import {
  clamp,
  headingToForwardXZ,
  headingToStarboardXZ,
  normalizeAngle2Pi,
  shortestAngleDelta,
  type WaveFieldSampler,
  type WindModel,
} from "@/domain";

/** Minimum differenced track speed (m/s) considered a genuine position displacement. */
export const MIN_TRACK_DISPLACEMENT_MPS = 1e-4;
export const MIN_HEADING_FROM_COG_MPS = 0.2;
export const MIN_STEERAGE_MPS = 0.5;
/** Steering geometry shared by §4 importers and live streams: yaw rate at speed implies this much helm. */
export const RUDDER_PER_YAW_M = 0.65 * BOAT_RIG_DIMENSIONS.loaM;
export const MAX_DERIVED_HEEL_RAD = 35 * DEG_TO_RAD;
export const HEEL_PER_WIND_PRESSURE_RAD = 0.39;
export const REFERENCE_WIND_MPS = 8;
export const HEEL_PER_WAVE_SLOPE = 0.4;

export interface HorizontalVelocityInput {
  readonly diffVx: number;
  readonly diffVz: number;
  readonly measuredSogMps: number | null;
  readonly measuredCogRad: number | null;
  readonly measuredHeadingRad: number | null;
}

/**
 * §4.3 Velocity derivation: uses measured SOG + COG, falling back to track displacement bearing,
 * then measured heading, and finally differenced position velocity.
 */
export function deriveHorizontalVelocity({
  diffVx,
  diffVz,
  measuredSogMps,
  measuredCogRad,
  measuredHeadingRad,
}: HorizontalVelocityInput): { readonly x: number; readonly z: number } {
  const dispSpeed = Math.hypot(diffVx, diffVz);
  if (measuredSogMps !== null) {
    if (measuredCogRad !== null) {
      const dir = headingToForwardXZ(measuredCogRad);
      return { x: measuredSogMps * dir.x, z: measuredSogMps * dir.z };
    }
    if (dispSpeed > MIN_TRACK_DISPLACEMENT_MPS) {
      const trackCog = normalizeAngle2Pi(Math.atan2(diffVx, 0 - diffVz));
      const dir = headingToForwardXZ(trackCog);
      return { x: measuredSogMps * dir.x, z: measuredSogMps * dir.z };
    }
    if (measuredHeadingRad !== null) {
      const dir = headingToForwardXZ(measuredHeadingRad);
      return { x: measuredSogMps * dir.x, z: measuredSogMps * dir.z };
    }
  }
  return { x: diffVx, z: diffVz };
}

/** §4.3 COG derivation: uses measured COG, then velocity bearing, then displacement bearing. */
export function deriveCogRad(
  measuredCogRad: number | null,
  vx: number,
  vz: number,
  diffVx: number,
  diffVz: number,
): number {
  if (measuredCogRad !== null) return measuredCogRad;
  if (Math.hypot(vx, vz) > MIN_TRACK_DISPLACEMENT_MPS) {
    // Subtracting from zero keeps a boat at rest off atan2's -0 branch, which would read as south.
    return normalizeAngle2Pi(Math.atan2(vx, 0 - vz));
  }
  if (Math.hypot(diffVx, diffVz) > MIN_TRACK_DISPLACEMENT_MPS) {
    return normalizeAngle2Pi(Math.atan2(diffVx, 0 - diffVz));
  }
  return 0;
}

/** §4.4 Heading derivation: measured heading, else COG above steerage threshold, else last heading. */
export function deriveHeadingRad(
  measuredHeadingRad: number | null,
  sogMps: number,
  cogRad: number,
  prevHeadingRad: number,
): number {
  return measuredHeadingRad ?? (sogMps > MIN_HEADING_FROM_COG_MPS ? cogRad : prevHeadingRad);
}

export interface HullWaveSample {
  readonly elevationM: number;
  readonly bowSlope: number;
  readonly crossSlope: number;
}

/** Samples the wave field at `(x, z, t)` and projects slopes onto the hull bow and starboard axes. */
export function sampleWaveAtHeading(
  waves: WaveFieldSampler,
  x: number,
  z: number,
  timestampSec: number,
  headingRad: number,
  seaState: SeaStateParams,
): HullWaveSample {
  const { elevationM, slopeX, slopeZ } = waves.sample(x, z, timestampSec, seaState);
  const forward = headingToForwardXZ(headingRad);
  const starboard = headingToStarboardXZ(headingRad);
  return {
    elevationM,
    bowSlope: slopeX * forward.x + slopeZ * forward.z,
    crossSlope: slopeX * starboard.x + slopeZ * starboard.z,
  };
}

/** §4.10 Pitch derivation from local bow wave slope. */
export function derivePitchRad(bowSlope: number): number {
  return clamp(Math.atan(bowSlope), -Math.PI / 2, Math.PI / 2);
}

/** §4.10 Heel derivation: sail loading drives leeward heel, with wave cross-slope faded by loading. */
export function deriveRollRad(
  apparentWindAngleRad: number,
  apparentWindSpeedMps: number,
  crossSlope: number,
): number {
  const side = Math.sin(apparentWindAngleRad);
  const pressure = (apparentWindSpeedMps / REFERENCE_WIND_MPS) ** 2;
  return clamp(
    -side * HEEL_PER_WIND_PRESSURE_RAD * pressure -
      Math.abs(side) * HEEL_PER_WAVE_SLOPE * crossSlope,
    -MAX_DERIVED_HEEL_RAD,
    MAX_DERIVED_HEEL_RAD,
  );
}

/** §4.8 Rudder angle derivation from yaw rate and speed over ground. */
export function deriveRudderAngleRad(yawRateRadPerSec: number, sogMps: number): number {
  return clamp(
    (RUDDER_PER_YAW_M * yawRateRadPerSec) / Math.max(sogMps, MIN_STEERAGE_MPS),
    -MAX_RUDDER_RAD,
    MAX_RUDDER_RAD,
  );
}

export interface LiveFrameSynthesisInput {
  readonly timestampSec: number;
  readonly dt: number;
  readonly x: number;
  readonly z: number;
  readonly prevX: number;
  readonly prevZ: number;
  readonly prevY: number;
  readonly prevHeadingRad: number;
  readonly vx: number | null;
  readonly vy: number | null;
  readonly vz: number | null;
  readonly y: number | null;
  readonly waveHeightM: number | null;
  readonly sogMps: number | null;
  readonly cogRad: number | null;
  readonly headingRad: number | null;
  readonly pitchRad: number | null;
  readonly rollRad: number | null;
  readonly trueWindSpeedMps: number | null;
  readonly trueWindDirRad: number | null;
  readonly apparentWindSpeedMps: number | null;
  readonly apparentWindAngleRad: number | null;
  readonly rudderAngleRad: number | null;
  readonly mainSailAngleRad: number | null;
  readonly jibSailAngleRad: number | null;
}

export interface FrameSynthesisDeps {
  readonly seaState: SeaStateParams;
  readonly wind: WindModel;
  readonly waves: WaveFieldSampler;
}

/**
 * Single-step §4 frame synthesizer used by live streaming decoders (`signalk` / `json` / `nmea-ws`).
 * Shares every derivation formula and constant with the batch CSV/JSON/NMEA/GPX importer.
 */
export function synthesizeLiveTelemetryFrame(
  input: LiveFrameSynthesisInput,
  { seaState, wind, waves }: FrameSynthesisDeps,
): CanonicalTelemetryFrame {
  const diffVx = input.dt > 0 ? (input.x - input.prevX) / input.dt : 0;
  const diffVz = input.dt > 0 ? (input.z - input.prevZ) / input.dt : 0;

  let vx = input.vx;
  let vz = input.vz;
  if (vx === null || vz === null) {
    const derived = deriveHorizontalVelocity({
      diffVx,
      diffVz,
      measuredSogMps: input.sogMps,
      measuredCogRad: input.cogRad,
      measuredHeadingRad: input.headingRad,
    });
    vx = vx ?? derived.x;
    vz = vz ?? derived.z;
  }

  const sogMps = input.sogMps ?? Math.hypot(vx, vz);
  const cogRad = deriveCogRad(input.cogRad, vx, vz, diffVx, diffVz);
  const headingRad = deriveHeadingRad(input.headingRad, sogMps, cogRad, input.prevHeadingRad);

  const trueWindSpeedMps = input.trueWindSpeedMps ?? DEFAULT_WIND_PARAMS.trueWindSpeedMps;
  const trueWindDirRad = input.trueWindDirRad ?? DEFAULT_WIND_PARAMS.trueWindDirRad;

  const computedApparent = wind.computeApparentWind(
    { trueWindSpeedMps, trueWindDirRad },
    { x: vx, y: 0, z: vz },
    headingRad,
  );
  const apparentWindSpeedMps = input.apparentWindSpeedMps ?? computedApparent.apparentWindSpeedMps;
  const apparentWindAngleRad = input.apparentWindAngleRad ?? computedApparent.apparentWindAngleRad;

  const autoTrim = wind.computeAutoSailTrim(apparentWindAngleRad);
  const mainSailAngleRad = input.mainSailAngleRad ?? autoTrim.mainSailAngleRad;
  const jibSailAngleRad = input.jibSailAngleRad ?? autoTrim.jibSailAngleRad;

  const wave = sampleWaveAtHeading(
    waves,
    input.x,
    input.z,
    input.timestampSec,
    headingRad,
    seaState,
  );
  const y = input.y ?? wave.elevationM;
  const waveHeightM = input.waveHeightM ?? wave.elevationM;
  const vy = input.vy ?? (input.dt > 0 ? (y - input.prevY) / input.dt : 0);

  const pitchRad = input.pitchRad ?? derivePitchRad(wave.bowSlope);
  const rollRad =
    input.rollRad ?? deriveRollRad(apparentWindAngleRad, apparentWindSpeedMps, wave.crossSlope);

  const yawRate =
    input.dt > 0 ? shortestAngleDelta(input.prevHeadingRad, headingRad) / input.dt : 0;
  const rudderAngleRad = input.rudderAngleRad ?? deriveRudderAngleRad(yawRate, sogMps);

  return createNeutralTelemetryFrame({
    timestampSec: input.timestampSec,
    x: input.x,
    y,
    z: input.z,
    headingRad,
    pitchRad,
    rollRad,
    sogMps,
    cogRad,
    vx,
    vy,
    vz,
    trueWindSpeedMps,
    trueWindDirRad,
    apparentWindSpeedMps,
    apparentWindAngleRad,
    rudderAngleRad,
    mainSailAngleRad,
    jibSailAngleRad,
    waveHeightM,
  });
}
