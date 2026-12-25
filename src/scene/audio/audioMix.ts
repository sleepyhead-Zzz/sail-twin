import {
  DEG_TO_RAD,
  type CanonicalTelemetryFrame,
  type CollisionKind,
  type SeaStateParams,
  type WeatherPresetId,
} from "@/contracts";

/** Matches the visual luff zone in sailShader.ts (36° onset to 14° full luff). */
const LUFF_ONSET_RAD = 36 * DEG_TO_RAD;
const LUFF_FULL_RAD = 14 * DEG_TO_RAD;
const LUFF_MIN_WIND_MPS = 1.5;

const MASTER_ACTIVE_GAIN = 0.72;
const WIND_MAX_GAIN = 0.38;
const SWELL_MAX_GAIN = 0.46;
const WAKE_MAX_GAIN = 0.3;
const LUFF_MAX_GAIN = 0.28;
const RAIN_BASE_GAIN = 0.22;
const RAIN_WIND_GAIN = 0.14;

export interface OceanAudioMix {
  masterGain: number;
  windGain: number;
  windFreqHz: number;
  swellGain: number;
  swellFreqHz: number;
  wakeGain: number;
  wakeFreqHz: number;
  luffGain: number;
  luffFreqHz: number;
  luffRateHz: number;
  rainGain: number;
  rainFreqHz: number;
}

export interface OceanAudioMixOptions {
  /** Master volume multiplier in [0, 1] (default 1). */
  readonly volume?: number;
  /** Active weather preset driving squall rain ambience. */
  readonly weatherPreset?: WeatherPresetId;
}

export interface CollisionThudParams {
  readonly gain: number;
  readonly startFreqHz: number;
  readonly endFreqHz: number;
  readonly durationSec: number;
}

export interface WinchClickParams {
  readonly gain: number;
  readonly freqHz: number;
  readonly durationSec: number;
}

export interface SailSnapParams {
  readonly gain: number;
  readonly thumpFreqHz: number;
  readonly snapFreqHz: number;
  readonly durationSec: number;
}

export interface AirhornParams {
  readonly gain: number;
  readonly lowFreqHz: number;
  readonly highFreqHz: number;
  readonly cutoffHz: number;
  readonly durationSec: number;
}

export interface MarkChimeParams {
  readonly gain: number;
  readonly firstFreqHz: number;
  readonly secondFreqHz: number;
  readonly secondDelaySec: number;
  readonly durationSec: number;
}

export interface TackSnapDetectorState {
  committedSign: -1 | 0 | 1;
  lastSnapTimeSec: number;
}

export const WINCH_CLICK_THRESHOLD_RAD = 0.035;
export const WINCH_CLICK_COOLDOWN_SEC = 0.085;
export const TACK_HYSTERESIS_RAD = 0.14;
export const TACK_SNAP_MIN_AWS_MPS = 2.5;
export const TACK_SNAP_COOLDOWN_SEC = 1.2;
export const MARK_CHIME_ENTER_RADIUS_M = 13;
export const MARK_CHIME_ARM_RADIUS_M = 18;
export const MARK_CHIME_COOLDOWN_SEC = 1.5;

export interface SfxTrackerState {
  readonly tack: TackSnapDetectorState;
  lastMode: string;
  lastSimReset: number;
  lastCourseId: string;
  lastSeekGeneration: number;
  lastFrameTimestampSec: number;
  lastMissionStatus: string;
  lastMainTrim: number;
  lastJibTrim: number;
  lastWinchSec: number;
  lastMarkChimeSec: number;
  armedMarkMask: number;
  chimeMarkMask: number;
  elapsedSec: number;
}

export interface SfxTriggerOutput {
  airhorn: boolean;
  winchDeltaRad: number;
  sailSnapAwsMps: number;
  markChime: boolean;
}

export interface SfxStepInput {
  readonly mode: string;
  readonly simResetVersion: number;
  readonly courseId: string;
  readonly marks: readonly { readonly anchorX: number; readonly anchorZ: number }[];
  readonly seekGeneration: number;
  readonly missionStatus: string;
  readonly autoTrim: boolean;
  readonly mainSailAngleRad: number;
  readonly jibSailAngleRad: number;
  readonly frameX: number;
  readonly frameZ: number;
  readonly frameTimestampSec: number;
  readonly apparentWindAngleRad: number;
  readonly apparentWindSpeedMps: number;
  readonly deltaSec: number;
}

export function createSfxTrackerState(): SfxTrackerState {
  return {
    tack: createTackSnapDetectorState(),
    lastMode: "",
    lastSimReset: -1,
    lastCourseId: "",
    lastSeekGeneration: -1,
    lastFrameTimestampSec: Number.NaN,
    lastMissionStatus: "",
    lastMainTrim: Number.NaN,
    lastJibTrim: Number.NaN,
    lastWinchSec: -1000,
    lastMarkChimeSec: -1000,
    armedMarkMask: 0,
    chimeMarkMask: 0,
    elapsedSec: 0,
  };
}

export function createEmptySfxTriggerOutput(): SfxTriggerOutput {
  return { airhorn: false, winchDeltaRad: 0, sailSnapAwsMps: 0, markChime: false };
}

/**
 * Pure, allocation-free per-frame SFX trigger state machine:
 * - Resets mark masks on course switch, mode switch, or sim reset.
 * - Requires outside-then-inside hysteresis (`> 18m` arm -> `<= 13m` chime) so spawning
 *   within 16m of a leeward mark never false-chimes or permanently mutes its real rounding.
 * - Resets tack snap detector across Replay seeks / loop wraps / timestamp discontinuities.
 * - Accumulates smooth 1°/frame manual sail-trim steps until `WINCH_CLICK_THRESHOLD_RAD` is met.
 */
export function stepSfxTriggers(
  state: SfxTrackerState,
  input: SfxStepInput,
  out: SfxTriggerOutput = createEmptySfxTriggerOutput(),
): SfxTriggerOutput {
  out.airhorn = false;
  out.winchDeltaRad = 0;
  out.sailSnapAwsMps = 0;
  out.markChime = false;

  const dt =
    Number.isFinite(input.deltaSec) && input.deltaSec > 0 ? Math.min(input.deltaSec, 0.25) : 0;
  state.elapsedSec += dt;

  const modeChanged = state.lastMode !== input.mode;
  const simResetChanged = state.lastSimReset !== input.simResetVersion;
  const courseChanged = state.lastCourseId !== input.courseId;
  const seekChanged = state.lastSeekGeneration !== input.seekGeneration;
  const prevFrameT = state.lastFrameTimestampSec;
  const frameDiscontinuity =
    Number.isFinite(prevFrameT) &&
    (input.frameTimestampSec < prevFrameT - 0.05 || input.frameTimestampSec - prevFrameT > 0.6);
  const prevMissionStatus = state.lastMissionStatus;

  state.lastMode = input.mode;
  state.lastSimReset = input.simResetVersion;
  state.lastCourseId = input.courseId;
  state.lastSeekGeneration = input.seekGeneration;
  state.lastFrameTimestampSec = input.frameTimestampSec;
  state.lastMissionStatus = input.missionStatus;

  if (modeChanged || simResetChanged || courseChanged) {
    state.armedMarkMask = 0;
    state.chimeMarkMask = 0;
  }

  if (modeChanged || simResetChanged || seekChanged || frameDiscontinuity) {
    resetTackSnapDetectorState(state.tack);
  }

  if (modeChanged || simResetChanged) {
    state.lastMainTrim = input.mainSailAngleRad;
    state.lastJibTrim = input.jibSailAngleRad;
  }

  // 1) Training start race airhorn
  if (
    input.mode === "training" &&
    input.missionStatus === "running" &&
    (simResetChanged || prevMissionStatus !== "running")
  ) {
    out.airhorn = true;
  }

  // 2) Accumulated manual sail-trim winch ratchet clicks (only updates baseline on trigger or autoTrim)
  const isInteractive = input.mode === "simulation" || input.mode === "training";
  if (
    !isInteractive ||
    input.autoTrim ||
    !Number.isFinite(state.lastMainTrim) ||
    !Number.isFinite(state.lastJibTrim)
  ) {
    state.lastMainTrim = input.mainSailAngleRad;
    state.lastJibTrim = input.jibSailAngleRad;
  } else {
    const dMain = input.mainSailAngleRad - state.lastMainTrim;
    const dJib = input.jibSailAngleRad - state.lastJibTrim;
    if (shouldTriggerWinchClick(dMain, dJib, state.elapsedSec - state.lastWinchSec)) {
      state.lastWinchSec = state.elapsedSec;
      state.lastMainTrim = input.mainSailAngleRad;
      state.lastJibTrim = input.jibSailAngleRad;
      out.winchDeltaRad = Math.abs(dMain) + Math.abs(dJib);
    }
  }

  // 3) Hysteretic cross-zero tack/gybe sail snap (suppressed on seek/loop discontinuities above)
  if (
    detectTackSignCross(
      state.tack,
      input.apparentWindAngleRad,
      input.apparentWindSpeedMps,
      state.elapsedSec,
    )
  ) {
    out.sailSnapAwsMps = input.apparentWindSpeedMps;
  }

  // 4) Mission completion or outside-then-inside mark proximity confirmation chime
  let shouldChime =
    input.mode === "training" &&
    prevMissionStatus === "running" &&
    input.missionStatus === "completed";
  if (isInteractive) {
    const armR2 = MARK_CHIME_ARM_RADIUS_M * MARK_CHIME_ARM_RADIUS_M;
    const enterR2 = MARK_CHIME_ENTER_RADIUS_M * MARK_CHIME_ENTER_RADIUS_M;
    const count = Math.min(input.marks.length, 30);
    for (let i = 0; i < count; i++) {
      const bit = 1 << i;
      if ((state.chimeMarkMask & bit) !== 0) continue;
      const m = input.marks[i]!;
      const dx = input.frameX - m.anchorX;
      const dz = input.frameZ - m.anchorZ;
      const dist2 = dx * dx + dz * dz;
      if (dist2 > armR2) {
        state.armedMarkMask |= bit;
      } else if ((state.armedMarkMask & bit) !== 0 && dist2 <= enterR2) {
        state.chimeMarkMask |= bit;
        if (!shouldChime && state.elapsedSec - state.lastMarkChimeSec >= MARK_CHIME_COOLDOWN_SEC) {
          shouldChime = true;
        }
      }
    }
  }
  if (shouldChime) {
    state.lastMarkChimeSec = state.elapsedSec;
    out.markChime = true;
  }

  return out;
}

export function createTackSnapDetectorState(): TackSnapDetectorState {
  return { committedSign: 0, lastSnapTimeSec: -1000 };
}

export function resetTackSnapDetectorState(state: TackSnapDetectorState): void {
  state.committedSign = 0;
  state.lastSnapTimeSec = -1000;
}

/** Returns true when deliberate sail-trim delta exceeds threshold past ratchet cooldown. */
export function shouldTriggerWinchClick(
  deltaMainRad: number,
  deltaJibRad: number,
  elapsedSinceLastSec: number,
): boolean {
  if (!Number.isFinite(deltaMainRad + deltaJibRad + elapsedSinceLastSec)) return false;
  if (elapsedSinceLastSec < WINCH_CLICK_COOLDOWN_SEC) return false;
  return Math.abs(deltaMainRad) + Math.abs(deltaJibRad) >= WINCH_CLICK_THRESHOLD_RAD;
}

/** Pure metallic ratchet pulse parameters for manual sail trimming. */
export function computeWinchClickParams(trimDeltaRad: number, volume = 1): WinchClickParams {
  const vol = clamp01(volume);
  if (vol === 0) return { gain: 0, freqHz: 1850, durationSec: 0.032 };
  const intensity = clamp01(Math.abs(trimDeltaRad) / 0.25);
  return {
    gain: clamp01((0.12 + 0.14 * intensity) * vol),
    freqHz: 1750 + 550 * intensity,
    durationSec: 0.032,
  };
}

/**
 * Hysteretic cross-zero detector for tack/gybe sail snap.
 * Requires the boat to have been firmly established on the opposite tack (`|AWA| >= 0.14 rad`)
 * so small head-to-wind oscillation on the same tack never false-triggers.
 */
export function detectTackSignCross(
  state: TackSnapDetectorState,
  apparentWindAngleRad: number,
  apparentWindSpeedMps: number,
  nowSec: number,
): boolean {
  if (!Number.isFinite(apparentWindAngleRad + apparentWindSpeedMps + nowSec)) return false;
  if (Math.abs(apparentWindAngleRad) < TACK_HYSTERESIS_RAD) return false;
  const sign: -1 | 1 = apparentWindAngleRad > 0 ? 1 : -1;
  if (state.committedSign === 0) {
    state.committedSign = sign;
    return false;
  }
  if (sign === state.committedSign) return false;
  state.committedSign = sign;
  if (
    apparentWindSpeedMps < TACK_SNAP_MIN_AWS_MPS ||
    nowSec - state.lastSnapTimeSec < TACK_SNAP_COOLDOWN_SEC
  ) {
    return false;
  }
  state.lastSnapTimeSec = nowSec;
  return true;
}

/** Pure transient cloth-snap & boom-thump parameters for tack/gybe transitions. */
export function computeSailSnapParams(apparentWindSpeedMps: number, volume = 1): SailSnapParams {
  const vol = clamp01(volume);
  if (vol === 0) return { gain: 0, thumpFreqHz: 120, snapFreqHz: 680, durationSec: 0.22 };
  const windNorm = clamp01((Math.max(0, apparentWindSpeedMps) - 1.5) / 14);
  return {
    gain: clamp01((0.16 + 0.22 * windNorm) * vol),
    thumpFreqHz: 105 + 45 * windNorm,
    snapFreqHz: 560 + 480 * windNorm,
    durationSec: 0.18 + 0.1 * windNorm,
  };
}

/** Dual-detuned brass airhorn blast parameters for training mission start. */
export function computeAirhornParams(volume = 1): AirhornParams {
  const vol = clamp01(volume);
  return {
    gain: clamp01(0.32 * vol),
    lowFreqHz: 238,
    highFreqHz: 301,
    cutoffHz: 980,
    durationSec: 0.65,
  };
}

/** Crisp two-tone nautical confirmation chime for mark rounding & mission completion. */
export function computeMarkChimeParams(volume = 1): MarkChimeParams {
  const vol = clamp01(volume);
  return {
    gain: clamp01(0.26 * vol),
    firstFreqHz: 880,
    secondFreqHz: 1318.5,
    secondDelaySec: 0.11,
    durationSec: 0.42,
  };
}

export function createSilentOceanAudioMix(): OceanAudioMix {
  return {
    masterGain: 0,
    windGain: 0,
    windFreqHz: 260,
    swellGain: 0,
    swellFreqHz: 85,
    wakeGain: 0,
    wakeFreqHz: 950,
    luffGain: 0,
    luffFreqHz: 140,
    luffRateHz: 4.5,
    rainGain: 0,
    rainFreqHz: 2600,
  };
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smoothstep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/** Synthesizes damped low-frequency hull/buoy/dock impact thud envelope parameters. */
export function computeCollisionThudParams(
  kind: CollisionKind,
  impactSpeedMps: number,
  volume = 1,
): CollisionThudParams {
  const speedNorm = clamp01(Math.max(0, impactSpeedMps) / 7);
  const vol = clamp01(volume);
  const baseGain = kind === "breakwater" || kind === "dock" ? 0.55 : kind === "buoy" ? 0.42 : 0.22;
  const gain = clamp01(baseGain * (0.35 + 0.65 * speedNorm) * vol);
  const startFreqHz = kind === "buoy" ? 135 : kind === "boundary" ? 180 : 95;
  const endFreqHz = kind === "buoy" ? 48 : kind === "boundary" ? 90 : 34;
  const durationSec = kind === "breakwater" || kind === "dock" ? 0.32 : 0.22;
  return { gain, startFreqHz, endFreqHz, durationSec };
}

/**
 * Pure five-layer acoustic mix for the procedural ocean soundscape:
 *  1) Wind rush (apparent wind speed -> bandpass pink noise)
 *  2) Ocean swell / surf (sea state + live heave -> lowpass brown-weighted noise)
 *  3) Bow water / wake hiss (SOG + bow pitch plunge -> highpass spray noise)
 *  4) Sail luffing flutter (head-to-wind zone -> LFO-modulated resonant noise)
 *  5) Squall rain ambience (bandpass rain sheen active in `"squall"` weather)
 */
export function computeOceanAudioMix(
  frame: CanonicalTelemetryFrame,
  seaState: SeaStateParams,
  active: boolean,
  out: OceanAudioMix = createSilentOceanAudioMix(),
  options?: OceanAudioMixOptions,
): OceanAudioMix {
  const volume = clamp01(options?.volume ?? 1);
  if (!active || volume === 0) {
    out.masterGain = 0;
    out.windGain = 0;
    out.windFreqHz = 260;
    out.swellGain = 0;
    out.swellFreqHz = 85;
    out.wakeGain = 0;
    out.wakeFreqHz = 950;
    out.luffGain = 0;
    out.luffFreqHz = 140;
    out.luffRateHz = 4.5;
    out.rainGain = 0;
    out.rainFreqHz = 2600;
    return out;
  }

  const aws = Math.max(0, frame.apparentWindSpeedMps);
  const windNorm = 1 - Math.exp(-aws / 12);
  const windGain = WIND_MAX_GAIN * windNorm ** 1.35;
  const windFreqHz = 260 + 1140 * windNorm;

  const baseWave = Math.max(0, seaState.waveHeightM);
  const liveWave = Math.abs(frame.waveHeightM);
  const effectiveWave = baseWave + 0.45 * liveWave;
  const swellNorm = 1 - Math.exp(-effectiveWave / 2.2);
  const swellGain = SWELL_MAX_GAIN * swellNorm;
  const swellFreqHz = 85 + 295 * swellNorm;

  const sog = Math.max(0, frame.sogMps);
  // Bow down is negative pitchRad in the YXZ boat frame.
  const bowPlunge = Math.max(0, -frame.pitchRad);
  const wakeDrive = sog / 4.5 + bowPlunge * (1.2 + 0.5 * Math.min(sog, 15));
  const wakeNorm = 1 - Math.exp(-wakeDrive);
  const wakeGain = WAKE_MAX_GAIN * wakeNorm;
  const wakeFreqHz = 950 + 2450 * wakeNorm;

  const absAwa = Math.abs(frame.apparentWindAngleRad);
  const luffAngleFactor = smoothstep01(
    (LUFF_ONSET_RAD - absAwa) / (LUFF_ONSET_RAD - LUFF_FULL_RAD),
  );
  const luffWindExcess = Math.max(0, aws - LUFF_MIN_WIND_MPS);
  const luffWindFactor = 1 - Math.exp(-luffWindExcess / 6);
  const luffIntensity = luffAngleFactor * luffWindFactor;
  const luffGain = LUFF_MAX_GAIN * luffIntensity;
  const luffFreqHz = 140 + 180 * luffWindFactor;
  const luffRateHz = 4.5 + 7.5 * luffWindFactor;

  const isSquall = options?.weatherPreset === "squall";
  const rainGain = isSquall ? RAIN_BASE_GAIN + RAIN_WIND_GAIN * windNorm : 0;
  const rainFreqHz = isSquall ? 2400 + 1400 * windNorm : 2600;

  out.masterGain = MASTER_ACTIVE_GAIN * volume;
  out.windGain = windGain;
  out.windFreqHz = windFreqHz;
  out.swellGain = swellGain;
  out.swellFreqHz = swellFreqHz;
  out.wakeGain = wakeGain;
  out.wakeFreqHz = wakeFreqHz;
  out.luffGain = luffGain;
  out.luffFreqHz = luffFreqHz;
  out.luffRateHz = luffRateHz;
  out.rainGain = rainGain;
  out.rainFreqHz = rainFreqHz;
  return out;
}
