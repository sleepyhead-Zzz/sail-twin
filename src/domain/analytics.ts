import {
  DEG_TO_RAD,
  type CanonicalTelemetryFrame,
  type TelemetryDataset,
  type VesselProfile,
} from "@/contracts";
import { normalizeAngle2Pi, shortestAngleDelta } from "./coordinates";
import { computeOptimalVmgAngles, samplePolarSpeedMps } from "./vessels";
import { computeVmgMps } from "./wind";

export const POLAR_MIN_TARGET_SPEED_MPS = 0.25;
export const POLAR_EFFICIENCY_MAX_PCT = 150;
export const HEAD_TO_WIND_AWA_THRESHOLD_RAD = 5 * DEG_TO_RAD;

export const MANEUVER_MIN_SOG_MPS = 0.5;
export const MANEUVER_HYSTERESIS_RAD = 12 * DEG_TO_RAD;
export const TACK_MAX_ABS_TWA_RAD = 60 * DEG_TO_RAD;
export const GYBE_MIN_ABS_TWA_RAD = 120 * DEG_TO_RAD;
export const MANEUVER_COOLDOWN_SEC = 6;
export const MANEUVER_PRE_WINDOW_SEC = 5;
export const MANEUVER_POST_WINDOW_SEC = 10;
export const MANEUVER_RECOVERY_RATIO = 0.9;
export const MANEUVER_MAX_RECOVERY_SEC = 20;

export interface PointPolarMetrics {
  /** Signed true wind angle in [-π, π]; positive = starboard tack, negative = port tack. */
  readonly twaRad: number;
  /** Polar target boat speed in m/s (0 in dead calm or inside no-go zone). */
  readonly targetSpeedMps: number;
  /** Clamped [0, 150] percentage of target speed, or null when targetSpeedMps < 0.25 m/s. */
  readonly polarEfficiencyPct: number | null;
  /** Velocity made good along the true wind axis (m/s, +upwind / -downwind). */
  readonly vmgMps: number;
  readonly optimalUpwindTwaRad: number;
  readonly optimalDownwindTwaRad: number;
  readonly optimalUpwindVmgMps: number;
  readonly optimalDownwindVmgMps: number;
}

export interface ChartPointXZ {
  readonly x: number;
  readonly z: number;
}

export interface LaylineSegment {
  readonly from: ChartPointXZ;
  readonly to: ChartPointXZ;
  /** Heading (rad, clockwise from north) sailed toward the mark along this layline. */
  readonly approachHeadingRad: number;
  /** Bearing (rad, clockwise from north) extending away from the mark to `to`. */
  readonly bearingFromMarkRad: number;
}

export interface LaylinePair {
  readonly mark: ChartPointXZ;
  readonly port: LaylineSegment;
  readonly starboard: LaylineSegment;
}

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

export interface VoyageAnalyticsPoint {
  readonly timestampSec: number;
  readonly x: number;
  readonly z: number;
  readonly sogMps: number;
  readonly vmgMps: number;
  readonly twsMps: number;
  readonly twaRad: number;
  readonly rollRad: number;
  readonly rudderAngleRad: number;
  readonly targetSpeedMps: number;
  readonly polarEfficiencyPct: number | null;
}

export interface VoyageSummary {
  readonly empty: boolean;
  readonly distanceM: number;
  readonly durationSec: number;
  readonly meanSogMps: number;
  readonly maxSogMps: number;
  readonly maxAbsRollRad: number;
  readonly maxTwsMps: number;
  readonly portTackPct: number;
  readonly starboardTackPct: number;
  readonly headToWindPct: number;
  readonly meanPolarEfficiencyPct: number | null;
  readonly validPolarSamples: number;
  readonly totalSamples: number;
  readonly validPolarRatio: number;
  readonly tackCount: number;
  readonly gybeCount: number;
  readonly meanManeuverLossPct: number | null;
  readonly meanManeuverRecoverySec: number | null;
}

export interface VoyageAnalytics {
  readonly points: readonly VoyageAnalyticsPoint[];
  readonly maneuvers: readonly ManeuverEvent[];
  readonly summary: VoyageSummary;
}

function clampPolarEfficiency(sogMps: number, targetSpeedMps: number): number | null {
  if (!Number.isFinite(sogMps) || !Number.isFinite(targetSpeedMps)) return null;
  if (targetSpeedMps < POLAR_MIN_TARGET_SPEED_MPS) return null;
  const pct = (Math.max(0, sogMps) / targetSpeedMps) * 100;
  return Math.max(0, Math.min(POLAR_EFFICIENCY_MAX_PCT, pct));
}

/**
 * Computes instantaneous polar target speed, %Polar efficiency, VMG, and optimal VMG angles.
 * Returns `polarEfficiencyPct: null` whenever `targetSpeedMps < 0.25` (never NaN/Infinity).
 */
export function computePointPolarMetrics(
  frame: Pick<
    CanonicalTelemetryFrame,
    "sogMps" | "vx" | "vz" | "headingRad" | "trueWindSpeedMps" | "trueWindDirRad"
  >,
  vessel: VesselProfile,
): PointPolarMetrics {
  const twaRad = shortestAngleDelta(frame.headingRad, frame.trueWindDirRad);
  const targetSpeedMps = samplePolarSpeedMps(vessel, frame.trueWindSpeedMps, twaRad);
  const polarEfficiencyPct = clampPolarEfficiency(frame.sogMps, targetSpeedMps);
  const vmgMps = computeVmgMps(frame);
  const optimal = computeOptimalVmgAngles(vessel, frame.trueWindSpeedMps);

  return {
    twaRad,
    targetSpeedMps,
    polarEfficiencyPct,
    vmgMps,
    optimalUpwindTwaRad: optimal.upwindTwaRad,
    optimalDownwindTwaRad: optimal.downwindTwaRad,
    optimalUpwindVmgMps: optimal.upwindVmgMps,
    optimalDownwindVmgMps: optimal.downwindVmgMps,
  };
}

/**
 * Computes port- and starboard-approach layline segments extending away from a mark.
 * Works symmetrically for upwind marks (`optimalTwaRad < π/2`) and leeward marks (`> π/2`).
 */
export function computeLaylines(
  markPos: ChartPointXZ,
  trueWindDirRad: number,
  optimalTwaRad: number,
  lengthM: number,
): LaylinePair {
  const len = Math.max(0, lengthM);
  const absTwa = Math.max(0, Math.min(Math.PI, Math.abs(optimalTwaRad)));

  // Starboard tack/gybe approaches the mark with wind on starboard (+TWA): heading = windDir - TWA.
  const starboardHeading = normalizeAngle2Pi(trueWindDirRad - absTwa);
  const starboardBearingFromMark = normalizeAngle2Pi(starboardHeading + Math.PI);

  // Port tack/gybe approaches the mark with wind on port (-TWA): heading = windDir + TWA.
  const portHeading = normalizeAngle2Pi(trueWindDirRad + absTwa);
  const portBearingFromMark = normalizeAngle2Pi(portHeading + Math.PI);

  const from: ChartPointXZ = { x: markPos.x, z: markPos.z };
  return {
    mark: from,
    starboard: {
      from,
      to: {
        x: markPos.x + len * Math.sin(starboardBearingFromMark),
        z: markPos.z - len * Math.cos(starboardBearingFromMark),
      },
      approachHeadingRad: starboardHeading,
      bearingFromMarkRad: starboardBearingFromMark,
    },
    port: {
      from,
      to: {
        x: markPos.x + len * Math.sin(portBearingFromMark),
        z: markPos.z - len * Math.cos(portBearingFromMark),
      },
      approachHeadingRad: portHeading,
      bearingFromMarkRad: portBearingFromMark,
    },
  };
}

function stableTackSide(twaRad: number): -1 | 0 | 1 {
  const absTwa = Math.abs(twaRad);
  if (absTwa < MANEUVER_HYSTERESIS_RAD || absTwa > Math.PI - MANEUVER_HYSTERESIS_RAD) return 0;
  return twaRad > 0 ? 1 : -1;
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
    const side = stableTackSide(twa);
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

/**
 * Computes full-voyage time series, tack/gybe maneuvers, and summary KPIs for a dataset.
 * Safely handles empty (0-frame) and single-frame datasets without NaN or crashes.
 */
export function computeVoyageAnalytics(
  dataset: TelemetryDataset,
  vessel: VesselProfile,
): VoyageAnalytics {
  const { frames } = dataset;
  const totalSamples = frames.length;
  if (totalSamples === 0) {
    return {
      points: [],
      maneuvers: [],
      summary: {
        empty: true,
        distanceM: 0,
        durationSec: 0,
        meanSogMps: 0,
        maxSogMps: 0,
        maxAbsRollRad: 0,
        maxTwsMps: 0,
        portTackPct: 0,
        starboardTackPct: 0,
        headToWindPct: 0,
        meanPolarEfficiencyPct: null,
        validPolarSamples: 0,
        totalSamples: 0,
        validPolarRatio: 0,
        tackCount: 0,
        gybeCount: 0,
        meanManeuverLossPct: null,
        meanManeuverRecoverySec: null,
      },
    };
  }

  const points: VoyageAnalyticsPoint[] = new Array<VoyageAnalyticsPoint>(totalSamples);
  let distanceM = 0;
  let sogSum = 0;
  let maxSogMps = 0;
  let maxAbsRollRad = 0;
  let maxTwsMps = 0;
  let portCount = 0;
  let starboardCount = 0;
  let headToWindCount = 0;
  let polarSum = 0;
  let validPolarSamples = 0;

  for (let i = 0; i < totalSamples; i++) {
    const f = frames[i]!;
    if (i > 0) {
      const prev = frames[i - 1]!;
      distanceM += Math.hypot(f.x - prev.x, f.z - prev.z);
    }

    const twaRad = shortestAngleDelta(f.headingRad, f.trueWindDirRad);
    const targetSpeedMps = samplePolarSpeedMps(vessel, f.trueWindSpeedMps, twaRad);
    const polarEfficiencyPct = clampPolarEfficiency(f.sogMps, targetSpeedMps);
    const vmgMps = computeVmgMps(f);

    if (polarEfficiencyPct !== null) {
      polarSum += polarEfficiencyPct;
      validPolarSamples++;
    }

    sogSum += f.sogMps;
    if (f.sogMps > maxSogMps) maxSogMps = f.sogMps;
    const absRoll = Math.abs(f.rollRad);
    if (absRoll > maxAbsRollRad) maxAbsRollRad = absRoll;
    if (f.trueWindSpeedMps > maxTwsMps) maxTwsMps = f.trueWindSpeedMps;

    if (Math.abs(f.apparentWindAngleRad) > HEAD_TO_WIND_AWA_THRESHOLD_RAD) {
      if (f.apparentWindAngleRad > 0) starboardCount++;
      else portCount++;
    } else {
      headToWindCount++;
    }

    points[i] = {
      timestampSec: f.timestampSec,
      x: f.x,
      z: f.z,
      sogMps: f.sogMps,
      vmgMps,
      twsMps: f.trueWindSpeedMps,
      twaRad,
      rollRad: f.rollRad,
      rudderAngleRad: f.rudderAngleRad,
      targetSpeedMps,
      polarEfficiencyPct,
    };
  }

  const maneuvers = detectManeuvers(frames);
  let tackCount = 0;
  let gybeCount = 0;
  let completeCount = 0;
  let lossSum = 0;
  let recoverySum = 0;

  for (let i = 0; i < maneuvers.length; i++) {
    const m = maneuvers[i]!;
    if (m.kind === "tack") tackCount++;
    else gybeCount++;
    if (m.status === "complete") {
      completeCount++;
      lossSum += m.speedLossPct;
      recoverySum += m.recoverySec ?? 0;
    }
  }

  const durationSec = Math.max(0, frames[totalSamples - 1]!.timestampSec - frames[0]!.timestampSec);

  return {
    points,
    maneuvers,
    summary: {
      empty: false,
      distanceM,
      durationSec,
      meanSogMps: sogSum / totalSamples,
      maxSogMps,
      maxAbsRollRad,
      maxTwsMps,
      portTackPct: (portCount / totalSamples) * 100,
      starboardTackPct: (starboardCount / totalSamples) * 100,
      headToWindPct: (headToWindCount / totalSamples) * 100,
      meanPolarEfficiencyPct: validPolarSamples > 0 ? polarSum / validPolarSamples : null,
      validPolarSamples,
      totalSamples,
      validPolarRatio: validPolarSamples / totalSamples,
      tackCount,
      gybeCount,
      meanManeuverLossPct: completeCount > 0 ? lossSum / completeCount : null,
      meanManeuverRecoverySec: completeCount > 0 ? recoverySum / completeCount : null,
    },
  };
}
