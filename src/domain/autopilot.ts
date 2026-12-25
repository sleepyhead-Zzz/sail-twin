import {
  MAX_RUDDER_RAD,
  type AutopilotMode,
  type AutopilotState,
  type WindParams,
} from "@/contracts";
import { shortestAngleDelta } from "./coordinates";
import type { HullState } from "./hydrodynamics";
import { createWindModel, type MutableApparentWindResult } from "./wind";

const windModel = createWindModel();
const AUTOPILOT_KP = 1.8;
const AUTOPILOT_KI = 0.65;
const AUTOPILOT_KD = 1.6;
const MAX_INTEGRAL_RAD_SEC = MAX_RUDDER_RAD / AUTOPILOT_KI;
const TARGET_JUMP_RESET_RAD = 0.35;
const MAX_DT_SEC = 0.2;

const apparentScratch: MutableApparentWindResult = {
  apparentWindSpeedMps: 0,
  apparentWindAngleRad: 0,
};
const velocityScratch = { x: 0, y: 0, z: 0 };

export interface AutopilotPidState {
  integralRadSec: number;
  lastMode: AutopilotMode;
  lastTargetRad: number;
}

export interface AutopilotController {
  computeRudder(
    state: HullState,
    wind: WindParams,
    autopilot: AutopilotState,
    dtSec?: number,
  ): number;
  reset(): void;
  getIntegral(): number;
}

export function createAutopilotPidState(): AutopilotPidState {
  return {
    integralRadSec: 0,
    lastMode: "off",
    lastTargetRad: 0,
  };
}

/**
 * PID helm controller with anti-windup for heading hold and apparent-wind-angle hold.
 *
 * Positive heading rotation is clockwise from north, matching -angularVelocityWorld.y
 * and positive rudderAngleRad.
 *
 * When `pidState` is omitted, operates as a pure stateless PD controller for direct snapshot queries.
 */
export function computeAutopilotRudder(
  state: HullState,
  wind: WindParams,
  autopilot: AutopilotState,
  pidState?: AutopilotPidState,
  dtSec = 1 / 60,
): number {
  if (autopilot.mode === "off") {
    if (pidState) {
      pidState.integralRadSec = 0;
      pidState.lastMode = "off";
      pidState.lastTargetRad = autopilot.targetRad;
    }
    return 0;
  }

  let errorRad: number;
  if (autopilot.mode === "heading") {
    errorRad = shortestAngleDelta(state.headingRad, autopilot.targetRad);
  } else {
    velocityScratch.x = state.vx;
    velocityScratch.y = state.vy;
    velocityScratch.z = state.vz;
    windModel.computeApparentWind(wind, velocityScratch, state.headingRad, apparentScratch);
    // Turning right (+heading) decreases AWA, so positive (AWA - target) needs positive rudder.
    errorRad = shortestAngleDelta(autopilot.targetRad, apparentScratch.apparentWindAngleRad);
  }

  const yawRateRadPerSec = -state.angularVelocityWorld.y;
  let integralTerm = 0;

  if (pidState) {
    if (
      pidState.lastMode !== autopilot.mode ||
      Math.abs(shortestAngleDelta(pidState.lastTargetRad, autopilot.targetRad)) >
        TARGET_JUMP_RESET_RAD
    ) {
      pidState.integralRadSec = 0;
    }
    pidState.lastMode = autopilot.mode;
    pidState.lastTargetRad = autopilot.targetRad;

    const dt = Math.max(0, Math.min(MAX_DT_SEC, dtSec));
    const provisional =
      AUTOPILOT_KP * errorRad +
      AUTOPILOT_KI * pidState.integralRadSec -
      AUTOPILOT_KD * yawRateRadPerSec;
    const saturatedHigh = provisional >= MAX_RUDDER_RAD && errorRad > 0;
    const saturatedLow = provisional <= -MAX_RUDDER_RAD && errorRad < 0;
    if (dt > 0 && !saturatedHigh && !saturatedLow) {
      pidState.integralRadSec = Math.max(
        -MAX_INTEGRAL_RAD_SEC,
        Math.min(MAX_INTEGRAL_RAD_SEC, pidState.integralRadSec + errorRad * dt),
      );
    }
    integralTerm = AUTOPILOT_KI * pidState.integralRadSec;
  }

  const command = AUTOPILOT_KP * errorRad + integralTerm - AUTOPILOT_KD * yawRateRadPerSec;
  return Math.max(-MAX_RUDDER_RAD, Math.min(MAX_RUDDER_RAD, command));
}

/** Stateful PID autopilot controller with anti-windup and zero per-step allocations. */
export function createAutopilotController(): AutopilotController {
  const pidState = createAutopilotPidState();
  return {
    computeRudder(state, wind, autopilot, dtSec = 1 / 60): number {
      return computeAutopilotRudder(state, wind, autopilot, pidState, dtSec);
    },
    reset(): void {
      pidState.integralRadSec = 0;
      pidState.lastMode = "off";
      pidState.lastTargetRad = 0;
    },
    getIntegral(): number {
      return pidState.integralRadSec;
    },
  };
}
