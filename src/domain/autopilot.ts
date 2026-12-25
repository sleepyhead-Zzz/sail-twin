import { MAX_RUDDER_RAD, type AutopilotState, type WindParams } from "@/contracts";
import { shortestAngleDelta } from "./coordinates";
import type { HullState } from "./hydrodynamics";
import { createWindModel } from "./wind";

const windModel = createWindModel();
const AUTOPILOT_KP = 1.8;
const AUTOPILOT_KD = 1.6;

/**
 * PD helm controller for heading hold and apparent-wind-angle hold.
 *
 * Positive heading rotation is clockwise from north, matching -angularVelocityWorld.y
 * and positive rudderAngleRad.
 */
export function computeAutopilotRudder(
  state: HullState,
  wind: WindParams,
  autopilot: AutopilotState,
): number {
  if (autopilot.mode === "off") return 0;
  let errorRad: number;
  if (autopilot.mode === "heading") {
    errorRad = shortestAngleDelta(state.headingRad, autopilot.targetRad);
  } else {
    const { apparentWindAngleRad } = windModel.computeApparentWind(
      wind,
      { x: state.vx, y: state.vy, z: state.vz },
      state.headingRad,
    );
    // Turning right (+heading) decreases AWA, so positive (AWA - target) needs positive rudder.
    errorRad = shortestAngleDelta(autopilot.targetRad, apparentWindAngleRad);
  }
  const yawRateRadPerSec = -state.angularVelocityWorld.y;
  const command = AUTOPILOT_KP * errorRad - AUTOPILOT_KD * yawRateRadPerSec;
  return Math.max(-MAX_RUDDER_RAD, Math.min(MAX_RUDDER_RAD, command));
}
