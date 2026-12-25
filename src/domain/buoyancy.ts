import { BOAT_RIG_DIMENSIONS, type SeaStateParams } from "@/contracts";
import type { HullLoads } from "./hydrodynamics";
import type { WaveFieldSampler } from "./waves";

const WEIGHT = BOAT_RIG_DIMENSIONS.displacementKg * 9.81;
// Effective displaced volume / waterplane area. Stations are on the waterline.
const REST_DEPTH = 0.8;
// Depth-attenuated Froude-Krylov slope force and subsurface orbital velocity coupling.
const FROUDE_KRYLOV_GAIN = 0.42;
const FROUDE_KRYLOV_DEPTH_M = 0.8;
const ORBITAL_COUPLING_GAIN = 0.75;
const ORBITAL_DEPTH_M = 1.1;

export function addBuoyancy(loads: HullLoads, sea: SeaStateParams, waves: WaveFieldSampler) {
  const { state: s, omega: w, velocity } = loads;
  const peakOmega = (2 * Math.PI) / sea.wavePeriodSec;
  const peakK = (peakOmega * peakOmega) / 9.81;
  const fkFactor = FROUDE_KRYLOV_GAIN * Math.exp(-peakK * FROUDE_KRYLOV_DEPTH_M);
  const orbitalFactor = ORBITAL_COUPLING_GAIN * Math.exp(-peakK * ORBITAL_DEPTH_M);

  let wetWeightSum = 0;
  let orbX = 0;
  let orbZ = 0;

  for (const station of BOAT_RIG_DIMENSIONS.buoyancyStations) {
    const r = loads.arm(station.x, station.y, station.z);
    const wave = waves.sample(s.x + r.x, s.z + r.z, s.timestampSec, sea);
    const depth = REST_DEPTH + wave.elevationM - s.y - r.y;
    // Quadratic entry blends into linear displacement with a continuous slope.
    const wet = Math.min(1, Math.max(0, depth / 0.1));
    const submerged = wet * (depth - 0.05 * wet);
    const verticalSpeed = velocity.y + w.z * r.x - w.x * r.z;
    const relativeVerticalSpeed = verticalSpeed - wave.orbitalVelocity.y;
    const buoyant = WEIGHT * Math.min(4, submerged / (REST_DEPTH - 0.05));
    const lift = Math.max(0, buoyant - 29_000 * wet * relativeVerticalSpeed);
    const fkScale = station.weight * lift * fkFactor;
    loads.addAt(fkScale * wave.normal.x, station.weight * lift, fkScale * wave.normal.z, r);

    const wWet = station.weight * wet;
    wetWeightSum += wWet;
    orbX += wWet * wave.orbitalVelocity.x;
    orbZ += wWet * wave.orbitalVelocity.z;
  }

  if (wetWeightSum > 0) {
    const scale = orbitalFactor / wetWeightSum;
    loads.waterVelocity.x = orbX * scale;
    loads.waterVelocity.z = orbZ * scale;
  }

  // Positive roll is negative local Z rotation, so a restoring torque is +Z.
  const roll = s.rollRad;
  loads.addMoment(loads.stern, 22_000 * Math.sin(roll) + 280_000 * roll ** 3);
}
