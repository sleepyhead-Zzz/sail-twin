import { DEG_TO_RAD, type CanonicalTelemetryFrame } from "@/contracts";
import { shortestAngleDelta } from "../coordinates";

export const MANEUVER_MIN_SOG_MPS = 0.5;
export const MANEUVER_HYSTERESIS_RAD = 12 * DEG_TO_RAD;
export const TACK_MAX_ABS_TWA_RAD = 60 * DEG_TO_RAD;
export const GYBE_MIN_ABS_TWA_RAD = 120 * DEG_TO_RAD;
export const MANEUVER_COOLDOWN_SEC = 6;
export const MANEUVER_PRE_WINDOW_SEC = 5;
export const MANEUVER_POST_WINDOW_SEC = 10;
export const MANEUVER_RECOVERY_RATIO = 0.9;
export const MANEUVER_MAX_RECOVERY_SEC = 20;

export type ManeuverKind = "tack" | "gybe";
export type ManeuverStatus = "complete" | "pending";
export type TackSide = "port" | "starboard";

export interface ManeuverEvent {
  readonly id: string;
  readonly kind: ManeuverKind;
  readonly status: ManeuverStatus;
  readonly timestampSec: number;
  readonly frameIndex: number;
  readonly fromTack: TackSide;
  readonly toTack: TackSide;
  readonly preSpeedMps: number;
  readonly minSpeedMps: number;
  readonly speedLossPct: number;
  readonly recoverySec: number | null;
  readonly worldX: number;
  readonly worldZ: number;
}

/** Classifies a signed TWA into starboard (+1), port (-1), or deadband (0) using hysteresis. */
export function classifyStableTackSide(twaRad: number): -1 | 0 | 1 {
  const absTwa = Math.abs(twaRad);
  if (absTwa < MANEUVER_HYSTERESIS_RAD || absTwa > Math.PI - MANEUVER_HYSTERESIS_RAD) return 0;
  return twaRad > 0 ? 1 : -1;
}

export interface LiveManeuverDetectorState {
  readonly stableTackSide: -1 | 0 | 1;
  readonly lastTwaRad: number;
  readonly lastManeuverTimeSec: number;
}

export function createLiveManeuverDetectorState(): LiveManeuverDetectorState {
  return {
    stableTackSide: 0,
    lastTwaRad: 0,
    lastManeuverTimeSec: -Infinity,
  };
}

/**
 * Pure single-step streaming tack/gybe detector shared by real-time training runtime.
 * Applies the same hysteresis band, TWA classification, speed gate, and cooldown as `detectManeuvers`.
 */
export function stepLiveManeuverDetector(
  state: LiveManeuverDetectorState,
  twaRad: number,
  sogMps: number,
  timestampSec: number,
): { readonly state: LiveManeuverDetectorState; readonly maneuver: ManeuverKind | null } {
  let { stableTackSide, lastManeuverTimeSec } = state;
  let maneuver: ManeuverKind | null = null;
  const absTwa = Math.abs(twaRad);
  const currStableSide = classifyStableTackSide(twaRad);

  if (currStableSide !== 0) {
    if (stableTackSide === 0) {
      stableTackSide = currStableSide;
    } else if (currStableSide !== stableTackSide) {
      const prevAbsTwa = Math.abs(state.lastTwaRad);
      const sumAbs = prevAbsTwa + absTwa;
      const cooledDown = timestampSec - lastManeuverTimeSec >= MANEUVER_COOLDOWN_SEC;
      if (sogMps > MANEUVER_MIN_SOG_MPS && cooledDown) {
        if (sumAbs <= Math.PI && Math.min(prevAbsTwa, absTwa) <= TACK_MAX_ABS_TWA_RAD) {
          maneuver = "tack";
          lastManeuverTimeSec = timestampSec;
        } else if (sumAbs > Math.PI && Math.max(prevAbsTwa, absTwa) >= GYBE_MIN_ABS_TWA_RAD) {
          maneuver = "gybe";
          lastManeuverTimeSec = timestampSec;
        }
      }
      stableTackSide = currStableSide;
    }
  }

  return {
    state: {
      stableTackSide,
      lastTwaRad: twaRad,
      lastManeuverTimeSec,
    },
    maneuver,
  };
}

/**
 * Detects Tack (0° crossing, |TWA| <= 60°) and Gybe (±180° crossing, |TWA| >= 120°) maneuvers
 * with hysteresis, speed gate (> 0.5 m/s), 6 s deduplication cooldown, [t-5s, t+10s] speed loss,
 * and 90% pre-speed recovery timing (20 s cap; window-truncated unrecovered maneuvers marked pending).
 */
export function detectManeuvers(
  frames: readonly CanonicalTelemetryFrame[],
): readonly ManeuverEvent[] {
  const n = frames.length;
  if (n < 2) return [];

  const twas = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const f = frames[i]!;
    twas[i] = shortestAngleDelta(f.headingRad, f.trueWindDirRad);
  }

  const lastTimestampSec = frames[n - 1]!.timestampSec;
  const events: ManeuverEvent[] = [];

  let establishedSide: -1 | 0 | 1 = 0;
  let lastEstablishedIndex = -1;
  let lastEventTimeSec = -Infinity;

  for (let i = 0; i < n; i++) {
    const twa = twas[i]!;
    const side = classifyStableTackSide(twa);
    if (side === 0) continue;

    if (establishedSide === 0) {
      establishedSide = side;
      lastEstablishedIndex = i;
      continue;
    }

    if (side === establishedSide) {
      lastEstablishedIndex = i;
      continue;
    }

    // Opposite stable tack reached: locate exact crossing frame between lastEstablishedIndex and i.
    let crossIndex = i;
    let passedHeadToWind = false;
    let passedDeadDownwind = false;
    let minAbsTwa = Math.PI;
    let maxAbsTwa = 0;

    for (let j = lastEstablishedIndex + 1; j <= i; j++) {
      const prevTwa = twas[j - 1]!;
      const currTwa = twas[j]!;
      minAbsTwa = Math.min(minAbsTwa, Math.abs(prevTwa), Math.abs(currTwa));
      maxAbsTwa = Math.max(maxAbsTwa, Math.abs(prevTwa), Math.abs(currTwa));

      const prevSide = prevTwa >= 0 ? 1 : -1;
      const currSide = currTwa >= 0 ? 1 : -1;
      if (prevSide !== currSide || currTwa === 0) {
        const sumAbs = Math.abs(prevTwa) + Math.abs(currTwa);
        if (sumAbs <= Math.PI) {
          passedHeadToWind = true;
          crossIndex = Math.abs(currTwa) <= Math.abs(prevTwa) ? j : j - 1;
        } else {
          passedDeadDownwind = true;
          crossIndex = Math.PI - Math.abs(currTwa) <= Math.PI - Math.abs(prevTwa) ? j : j - 1;
        }
        break;
      }
    }

    const fromSide = establishedSide;
    establishedSide = side;
    lastEstablishedIndex = i;

    let kind: ManeuverKind | null = null;
    if (passedHeadToWind && minAbsTwa <= TACK_MAX_ABS_TWA_RAD) {
      kind = "tack";
    } else if (passedDeadDownwind && maxAbsTwa >= GYBE_MIN_ABS_TWA_RAD) {
      kind = "gybe";
    }
    if (kind === null) continue;

    const crossFrame = frames[crossIndex]!;
    if (crossFrame.sogMps <= MANEUVER_MIN_SOG_MPS) continue;
    if (crossFrame.timestampSec - lastEventTimeSec < MANEUVER_COOLDOWN_SEC) continue;

    const tCross = crossFrame.timestampSec;
    const preStart = tCross - MANEUVER_PRE_WINDOW_SEC;
    let preSum = 0;
    let preCount = 0;
    for (let j = crossIndex - 1; j >= 0; j--) {
      const f = frames[j]!;
      if (f.timestampSec < preStart) break;
      preSum += f.sogMps;
      preCount++;
    }
    const preSpeedMps = preCount > 0 ? preSum / preCount : crossFrame.sogMps;

    const postMinEnd = tCross + MANEUVER_POST_WINDOW_SEC;
    let minSpeedMps = crossFrame.sogMps;
    let minIndex = crossIndex;
    for (let j = crossIndex + 1; j < n; j++) {
      const f = frames[j]!;
      if (f.timestampSec > postMinEnd) break;
      if (f.sogMps < minSpeedMps) {
        minSpeedMps = f.sogMps;
        minIndex = j;
      }
    }

    const speedLossPct = Math.max(
      0,
      ((preSpeedMps - minSpeedMps) / Math.max(preSpeedMps, MANEUVER_MIN_SOG_MPS)) * 100,
    );

    const recoveryTarget = MANEUVER_RECOVERY_RATIO * preSpeedMps;
    const recoveryEnd = tCross + MANEUVER_MAX_RECOVERY_SEC;
    let recoveredAtSec: number | null = null;
    for (let j = minIndex; j < n; j++) {
      const f = frames[j]!;
      if (f.timestampSec > recoveryEnd) break;
      if (f.sogMps >= recoveryTarget) {
        recoveredAtSec = Math.max(0, f.timestampSec - tCross);
        break;
      }
    }

    let status: ManeuverStatus;
    let recoverySec: number | null;
    if (recoveredAtSec !== null) {
      status = "complete";
      recoverySec = Math.min(MANEUVER_MAX_RECOVERY_SEC, recoveredAtSec);
    } else if (lastTimestampSec < recoveryEnd) {
      status = "pending";
      recoverySec = null;
    } else {
      status = "complete";
      recoverySec = MANEUVER_MAX_RECOVERY_SEC;
    }

    lastEventTimeSec = tCross;
    events.push({
      id: `${kind}-${events.length + 1}`,
      kind,
      status,
      timestampSec: tCross,
      frameIndex: crossIndex,
      fromTack: fromSide > 0 ? "starboard" : "port",
      toTack: side > 0 ? "starboard" : "port",
      preSpeedMps,
      minSpeedMps,
      speedLossPct,
      recoverySec,
      worldX: crossFrame.x,
      worldZ: crossFrame.z,
    });
  }

  return events;
}
