import { BOAT_RIG_DIMENSIONS, type SeaStateParams } from "@/contracts";
import type { HullLoads } from "./hydrodynamics";
import type { WaveFieldSampler } from "./waves";

const WEIGHT = BOAT_RIG_DIMENSIONS.displacementKg * 9.81;
// Effective displaced volume / waterplane area. Stations are on the waterline.
const REST_DEPTH = 0.8;

export function addBuoyancy(loads: HullLoads, sea: SeaStateParams, waves: WaveFieldSampler) {
  const { state: s, omega: w, velocity } = loads;
  for (const station of BOAT_RIG_DIMENSIONS.buoyancyStations) {
    const r = loads.arm(station.x, station.y, station.z);
    const wave = waves.sample(s.x + r.x, s.z + r.z, s.timestampSec, sea);
    const depth = REST_DEPTH + wave.elevationM - s.y - r.y;
    // Quadratic entry blends into linear displacement with a continuous slope.
    const wet = Math.min(1, Math.max(0, depth / 0.1));
    const submerged = wet * (depth - 0.05 * wet);
    const verticalSpeed = velocity.y + w.z * r.x - w.x * r.z;
    const lift =
      WEIGHT * Math.min(4, submerged / (REST_DEPTH - 0.05)) - 29_000 * wet * verticalSpeed;
    loads.addAt(0, station.weight * Math.max(0, lift), 0, r);
  }

  // Positive roll is negative local Z rotation, so a restoring torque is +Z.
  const roll = s.rollRad;
  loads.addMoment(loads.stern, 22_000 * Math.sin(roll) + 280_000 * roll ** 3);
}
