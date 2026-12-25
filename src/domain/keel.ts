import type { Vec3 } from "@/contracts";
import type { HullLoads } from "./hydrodynamics";

function project(w: Vec3, axis: Vec3): number {
  return w.x * axis.x + w.y * axis.y + w.z * axis.z;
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
