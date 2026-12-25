import {
  DEG_TO_RAD,
  type CanonicalTelemetryFrame,
  type TelemetryDataset,
  type VesselProfile,
} from "@/contracts";
import { normalizeAngle2Pi, shortestAngleDelta } from "../coordinates";
import { clamp } from "../math";
import { computeOptimalVmgAngles, samplePolarSpeedMps } from "../vessels";
import { computeVmgMps } from "../wind";
import { detectManeuvers, type ManeuverEvent } from "./maneuvers";

export const POLAR_MIN_TARGET_SPEED_MPS = 0.25;
export const POLAR_EFFICIENCY_MAX_PCT = 150;
export const HEAD_TO_WIND_AWA_THRESHOLD_RAD = 5 * DEG_TO_RAD;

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
  if (targetSpeedMps < POLAR_MIN_TARGET_SPEED_MPS) return null;
  const pct = (Math.max(0, sogMps) / targetSpeedMps) * 100;
  return clamp(pct, 0, POLAR_EFFICIENCY_MAX_PCT);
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
  const absTwa = clamp(Math.abs(optimalTwaRad), 0, Math.PI);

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
