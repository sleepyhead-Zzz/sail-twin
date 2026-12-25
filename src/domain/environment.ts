import type { CurrentParams, SeaStateParams, Vec3, WindFieldParams, WindParams } from "@/contracts";
import { normalizeAngle2Pi } from "./coordinates";
import type { MutableVec3 } from "./waves";

export interface EnvironmentState {
  readonly wind: WindParams | WindFieldParams;
  readonly seaState: SeaStateParams;
  readonly current?: CurrentParams;
}

export interface MutableWindSample {
  trueWindSpeedMps: number;
  trueWindDirRad: number;
}

const TAU = Math.PI * 2;

function hasWindVariation(wind: WindParams | WindFieldParams): wind is WindFieldParams {
  return "gustAmplitudeMps" in wind || "shiftAmplitudeRad" in wind;
}

/** Deterministic pure phase hash in [0, 2π) for repeatable seeded wind fields. */
function seededPhase(seed: number, channel: number): number {
  const x = Math.sin(seed * 12.9898 + channel * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * TAU;
}

/**
 * Evaluates instantaneous true wind speed and bearing at `(timeSec, worldX, worldZ)`.
 * Deterministic for a given seed; bounded by base ± gustAmplitude and base ± shiftAmplitude.
 * Pass `out` to avoid per-frame heap allocations.
 */
export function evaluateWindAt(
  wind: WindParams | WindFieldParams,
  timeSec: number,
  worldX = 0,
  worldZ = 0,
  out: MutableWindSample = { trueWindSpeedMps: 0, trueWindDirRad: 0 },
): WindParams {
  const baseSpeed = Math.max(0, wind.trueWindSpeedMps);
  const baseDir = normalizeAngle2Pi(wind.trueWindDirRad);

  if (!hasWindVariation(wind)) {
    out.trueWindSpeedMps = baseSpeed;
    out.trueWindDirRad = baseDir;
    return out;
  }

  const gustAmp = Math.max(0, wind.gustAmplitudeMps);
  const shiftAmp = Math.max(0, wind.shiftAmplitudeRad);
  if (gustAmp === 0 && shiftAmp === 0) {
    out.trueWindSpeedMps = baseSpeed;
    out.trueWindDirRad = baseDir;
    return out;
  }

  const seed = wind.seed;
  // Wind propagates downwind along (-sin(dir), cos(dir)).
  const downwindProj = -Math.sin(baseDir) * worldX + Math.cos(baseDir) * worldZ;
  const advectionSpeed = Math.max(2, baseSpeed * 0.8);

  let speedMps = baseSpeed;
  if (gustAmp > 0) {
    const period = Math.max(1, wind.gustPeriodSec);
    const omega = TAU / period;
    const k = omega / advectionSpeed;
    const advected = omega * timeSec - k * downwindProj;
    const g1 = Math.sin(advected + seededPhase(seed, 1));
    const g2 = Math.sin(1.6180339887 * advected + seededPhase(seed, 2));
    const g3 = Math.sin(2.7182818284 * advected + seededPhase(seed, 3));
    speedMps = Math.max(0, baseSpeed + gustAmp * (0.55 * g1 + 0.3 * g2 + 0.15 * g3));
  }

  let dirRad = baseDir;
  if (shiftAmp > 0) {
    const period = Math.max(2, wind.shiftPeriodSec);
    const omega = TAU / period;
    const k = (omega / advectionSpeed) * 0.35;
    const advected = omega * timeSec - k * downwindProj;
    const s1 = Math.sin(advected + seededPhase(seed, 4));
    const s2 = Math.sin(1.7320508076 * advected + seededPhase(seed, 5));
    dirRad = normalizeAngle2Pi(baseDir + shiftAmp * (0.72 * s1 + 0.28 * s2));
  }

  out.trueWindSpeedMps = speedMps;
  out.trueWindDirRad = dirRad;
  return out;
}

/**
 * Resolves steady ocean current parameters into a world-frame velocity vector (m/s).
 * Current `setDirRad` is the bearing the water flows TOWARD (0 = north / -Z, π/2 = east / +X).
 * Pass `out` to avoid per-frame heap allocations.
 */
export function evaluateCurrentVector(
  current: CurrentParams | undefined,
  out: MutableVec3 = { x: 0, y: 0, z: 0 },
): Vec3 {
  const speed = current ? Math.max(0, current.speedMps) : 0;
  if (speed === 0 || !current) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    return out;
  }
  out.x = speed * Math.sin(current.setDirRad);
  out.y = 0;
  out.z = -speed * Math.cos(current.setDirRad);
  return out;
}
