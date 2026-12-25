import type { CollisionKind } from "@/contracts";
import { clamp01 } from "./ambientMix";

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

export function createTackSnapDetectorState(): TackSnapDetectorState {
  return { committedSign: 0, lastSnapTimeSec: -1000 };
}

export function resetTackSnapDetectorState(state: TackSnapDetectorState): void {
  state.committedSign = 0;
  state.lastSnapTimeSec = -1000;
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

  if (
    input.mode === "training" &&
    input.missionStatus === "running" &&
    (simResetChanged || prevMissionStatus !== "running")
  ) {
    out.airhorn = true;
  }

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
