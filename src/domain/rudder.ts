import { MAX_RUDDER_RAD } from "@/contracts";
import type { HullLoads } from "./hydrodynamics";

export function addRudder(loads: HullLoads, angle: number): void {
  const sub = loads.submersionRatio;
  if (sub <= 0) return;

  const { velocity, waterVelocity: vw, omega: w, sinH, cosH, vessel } = loads;
  const { rudderAxisZ, rudderDepthM } = vessel.dimensions;
  const r = loads.setArm(0, -rudderDepthM / 2, rudderAxisZ);
  // Include the stern's motion through the water during a turn.
  const vx = velocity.x - vw.x + w.y * r.z - w.z * r.y;
  const vz = velocity.z - vw.z + w.x * r.y - w.y * r.x;
  const forward = vx * sinH - vz * cosH;
  const side = vx * cosH + vz * sinH;
  const delta = Math.max(-MAX_RUDDER_RAD, Math.min(MAX_RUDDER_RAD, angle));
  const sn = Math.sin(delta);
  const cs = Math.cos(delta);
  // Resolve pressure normal to the blade. At positive helm the stern is
  // pushed to port. Authority tends to zero at rest and saturates at speed.
  const speed = Math.hypot(forward, side);
  const normal = forward * sn + side * cs;
  const pressure =
    ((-850 * normal * speed) / (1 + (speed / 6) ** 2)) * vessel.rudderAuthorityScale * sub;
  loads.addHorizontal(pressure * sn, pressure * cs, r);
}
