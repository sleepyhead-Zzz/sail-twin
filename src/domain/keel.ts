import type { Vec3 } from "@/contracts";
import type { HullLoads } from "./hydrodynamics";

function project(w: Vec3, axis: Vec3) {
  return w.x * axis.x + w.y * axis.y + w.z * axis.z;
}

export function addKeelResistance(loads: HullLoads) {
  const { velocity: v, omega: w, sinH, cosH, starboard, up, stern } = loads;
  const forward = v.x * sinH - v.z * cosH;
  const side = v.x * cosH + v.z * sinH;
  const speed = Math.abs(forward);
  // Wave-making rises steeply near displacement hull speed. The keel gains
  // lateral authority with through-water speed even at small leeway angles.
  const drag = -forward * (120 + 125 * speed + 2300 * Math.max(0, speed - 3.4) ** 2);
  const lateral = -side * (6500 + 3700 * speed + 11_000 * Math.abs(side));
  loads.addHorizontal(drag, lateral, loads.arm(0, -0.85, 0));

  loads.addMoment(starboard, -42_000 * project(w, starboard));
  loads.addMoment(up, -65_000 * project(w, up));
  loads.addMoment(stern, -20_000 * project(w, stern));
}
