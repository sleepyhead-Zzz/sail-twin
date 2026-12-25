import { MAX_RUDDER_RAD, type Vec3 } from "@/contracts";
import type { HullLoads } from "./hydrodynamics";
import { clamp } from "./math";

function project(w: Vec3, axis: Vec3): number {
  return w.x * axis.x + w.y * axis.y + w.z * axis.z;
}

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
  const delta = clamp(angle, -MAX_RUDDER_RAD, MAX_RUDDER_RAD);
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

export function addKeelResistance(loads: HullLoads): void {
  const sub = loads.submersionRatio;
  if (sub <= 0) return;

  const {
    velocity: v,
    waterVelocity: vw,
    omega: w,
    sinH,
    cosH,
    starboard,
    up,
    stern,
    vessel,
  } = loads;
  const rx = v.x - vw.x;
  const rz = v.z - vw.z;
  const forward = rx * sinH - rz * cosH;
  const side = rx * cosH + rz * sinH;
  const speed = Math.abs(forward);
  // Wave-making rises steeply near displacement hull speed. The keel gains
  // lateral authority with through-water speed even at small leeway angles.
  const waveMaking = Math.max(0, speed - vessel.hullSpeedMps);
  const drag =
    -forward * (120 + 125 * speed + 2300 * waveMaking * waveMaking) * vessel.hullDragScale * sub;
  const lateral =
    -side * (6500 + 3700 * speed + 11_000 * Math.abs(side)) * vessel.keelAuthorityScale * sub;
  const keelArmY = -0.4047619 * vessel.dimensions.draftM;
  loads.keelLateralN += lateral;
  loads.addHorizontal(drag, lateral, loads.setArm(0, keelArmY, 0));

  const dampScale = vessel.angularDampingScale * sub;
  loads.addMoment(starboard, -42_000 * dampScale * project(w, starboard));
  loads.addMoment(up, -65_000 * dampScale * project(w, up));
  loads.addMoment(stern, -20_000 * dampScale * project(w, stern));
}
