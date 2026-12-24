import type { ControlInputs, WindParams } from "@/contracts";
import type { HullLoads } from "./hydrodynamics";
import { createWindModel } from "./wind";

const windModel = createWindModel();
const NO_GO_RAD = 0.56;

export function addSails(loads: HullLoads, wind: WindParams, controls: ControlInputs) {
  const { state: s } = loads;
  const { apparentWindSpeedMps: speed, apparentWindAngleRad: awa } = windModel.computeApparentWind(
    wind,
    loads.velocity,
    s.headingRad,
  );
  const trim = controls.autoTrim ? windModel.computeAutoSailTrim(awa) : controls;
  const pressure = 0.5 * 1.225 * Math.min(speed, 45) ** 2 * Math.cos(s.rollRad) ** 2;
  const t = Math.max(0, Math.min(1, (Math.abs(awa) - NO_GO_RAD) / 0.14));
  const filled = t * t * (3 - 2 * t);
  const across = Math.sin(awa),
    along = Math.cos(awa);

  function sheet(angle: number, area: number, z: number) {
    // The chord points aft, so a leeward (negative) sheet reduces positive AWA.
    const chord = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, angle));
    const alpha = awa + chord;
    const load = pressure * area;
    // With the wind abaft the beam the separated-flow force acts normal to
    // the chord. Extra circulation lift builds only with wind ahead of it.
    const lift =
      load * filled * (1.05 + 1.25 * Math.max(0, along)) * Math.sin(alpha) * Math.cos(alpha);
    const drag = load * (0.045 + filled * 1.05 * Math.sin(alpha) ** 2);
    loads.addHorizontal(
      lift * across - drag * along,
      -lift * along - drag * across,
      loads.arm(0, 5.2, z),
    );
  }

  // Separate centers of effort let main and jib trim shift the helm balance.
  sheet(trim.mainSailAngleRad, 38, 1.25);
  sheet(trim.jibSailAngleRad, 27, -1.9);
}
