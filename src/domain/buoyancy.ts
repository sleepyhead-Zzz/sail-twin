import {
  BOAT_RIG_DIMENSIONS,
  GRAVITY_MPS2,
  type SeaStateParams,
  type StabilityCurveParams,
} from "@/contracts";
import type { HullLoads } from "./hydrodynamics";
import type { InPlaceWaveSampler, WaveFieldSampler } from "./waves";

// Effective displaced volume / waterplane area for the 11m reference hull.
const BASE_REST_DEPTH = 0.8;
const HEAVE_DAMPING_PER_KG = 29_000 / BOAT_RIG_DIMENSIONS.displacementKg;
// Depth-attenuated Froude-Krylov slope force and subsurface orbital velocity coupling.
const FROUDE_KRYLOV_GAIN = 0.42;
const FROUDE_KRYLOV_DEPTH_M = 0.8;
const ORBITAL_COUPLING_GAIN = 0.75;
const ORBITAL_DEPTH_M = 1.1;
const INVERTED_GZ_RATIO = 0.22;

function isInPlaceWaveSampler(waves: WaveFieldSampler): waves is InPlaceWaveSampler {
  return "sampleInto" in waves && typeof waves.sampleInto === "function";
}

/**
 * Hydrostatic righting arm GZ (metres) as a C¹-smooth function of absolute heel angle |φ| ∈ [0, π].
 * - [0, maxGzAngleRad]: Hermite cubic with initial slope GM and peak GZ_max.
 * - (maxGzAngleRad, avsRad]: Smooth cosine decay to 0 at the Angle of Vanishing Stability (AVS).
 * - (avsRad, π]: Bounded negative righting arm (inverted knockdown stability pocket).
 */
export function evaluateGzCurve(absRollRad: number, stability: StabilityCurveParams): number {
  const angle = Math.max(0, Math.min(Math.PI, absRollRad));
  if (angle === 0) return 0;

  const { gmM, maxGzM, maxGzAngleRad, avsRad } = stability;
  if (angle <= maxGzAngleRad) {
    const u = angle / maxGzAngleRad;
    const u2 = u * u;
    const u3 = u2 * u;
    return maxGzM * (3 * u2 - 2 * u3) + gmM * maxGzAngleRad * (u3 - 2 * u2 + u);
  }
  if (angle <= avsRad) {
    const v = (angle - maxGzAngleRad) / Math.max(1e-6, avsRad - maxGzAngleRad);
    return maxGzM * 0.5 * (1 + Math.cos(Math.PI * v));
  }
  const w = (angle - avsRad) / Math.max(1e-6, Math.PI - avsRad);
  return -INVERTED_GZ_RATIO * maxGzM * Math.sin(Math.PI * w);
}

export function addBuoyancy(loads: HullLoads, sea: SeaStateParams, waves: WaveFieldSampler): void {
  const { state: s, omega: w, velocity, vessel, waveTarget } = loads;
  const { dimensions } = vessel;
  const weight = dimensions.displacementKg * GRAVITY_MPS2;
  const restDepth = BASE_REST_DEPTH * (dimensions.draftM / BOAT_RIG_DIMENSIONS.draftM);
  const heaveDamping = HEAVE_DAMPING_PER_KG * dimensions.displacementKg;

  const peakOmega = (2 * Math.PI) / sea.wavePeriodSec;
  const peakK = (peakOmega * peakOmega) / GRAVITY_MPS2;
  const fkFactor = FROUDE_KRYLOV_GAIN * Math.exp(-peakK * FROUDE_KRYLOV_DEPTH_M);
  const orbitalFactor = ORBITAL_COUPLING_GAIN * Math.exp(-peakK * ORBITAL_DEPTH_M);

  const inPlace = isInPlaceWaveSampler(waves);
  const stations = dimensions.buoyancyStations;

  let wetWeightSum = 0;
  let orbX = 0;
  let orbZ = 0;

  for (let i = 0; i < stations.length; i++) {
    const station = stations[i]!;
    const r = loads.setArm(station.x, station.y, station.z);
    const wx = s.x + r.x;
    const wz = s.z + r.z;

    let elevationM: number;
    let normalX: number;
    let normalZ: number;
    let orbVelX: number;
    let orbVelY: number;
    let orbVelZ: number;

    if (inPlace) {
      waves.sampleInto(waveTarget, wx, wz, s.timestampSec, sea);
      elevationM = waveTarget.elevationM;
      const invNorm = 1 / Math.hypot(waveTarget.slopeX, 1, waveTarget.slopeZ);
      normalX = -waveTarget.slopeX * invNorm;
      normalZ = -waveTarget.slopeZ * invNorm;
      orbVelX = waveTarget.orbitalVelocity.x;
      orbVelY = waveTarget.orbitalVelocity.y;
      orbVelZ = waveTarget.orbitalVelocity.z;
    } else {
      const sample = waves.sample(wx, wz, s.timestampSec, sea);
      elevationM = sample.elevationM;
      normalX = sample.normal.x;
      normalZ = sample.normal.z;
      orbVelX = sample.orbitalVelocity.x;
      orbVelY = sample.orbitalVelocity.y;
      orbVelZ = sample.orbitalVelocity.z;
    }

    const depth = restDepth + elevationM - s.y - r.y;
    // Quadratic entry blends into linear displacement with a continuous slope.
    const wet = Math.min(1, Math.max(0, depth / 0.1));
    const submerged = wet * (depth - 0.05 * wet);
    const verticalSpeed = velocity.y + w.z * r.x - w.x * r.z;
    const relativeVerticalSpeed = verticalSpeed - orbVelY;
    const buoyant = weight * Math.min(4, submerged / Math.max(0.05, restDepth - 0.05));
    const lift = Math.max(0, buoyant - heaveDamping * wet * relativeVerticalSpeed);
    const fkScale = station.weight * lift * fkFactor;
    loads.addAt(fkScale * normalX, station.weight * lift, fkScale * normalZ, r);

    const wWet = station.weight * wet;
    wetWeightSum += wWet;
    orbX += wWet * orbVelX;
    orbZ += wWet * orbVelZ;
  }

  const submersionRatio = Math.min(1, Math.max(0, wetWeightSum));
  loads.submersionRatio = submersionRatio;

  if (wetWeightSum > 0) {
    const scale = orbitalFactor / wetWeightSum;
    loads.waterVelocity.x = orbX * scale + loads.currentVelocity.x;
    loads.waterVelocity.z = orbZ * scale + loads.currentVelocity.z;
  } else {
    loads.waterVelocity.x = loads.currentVelocity.x;
    loads.waterVelocity.z = loads.currentVelocity.z;
  }

  // Positive roll is negative local Z rotation, so a restoring torque is +Z.
  // Scale by submersionRatio so an airborne hull receives zero hydrostatic righting moment.
  if (submersionRatio > 0 && s.rollRad !== 0) {
    const gzM = evaluateGzCurve(Math.abs(s.rollRad), vessel.stability);
    loads.addMoment(loads.stern, Math.sign(s.rollRad) * weight * gzM * submersionRatio);
  }
}
