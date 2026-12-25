import { DEG_TO_RAD } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";

export const MAX_RUDDER_DEG = 35;
export const MAX_MAIN_DEG = 80;
export const MAX_JIB_DEG = 75;

/** Clamps a signed angle in radians symmetrically to `[-limitDeg, +limitDeg]`. */
export function clampRad(rad: number, limitDeg: number): number {
  const limitRad = limitDeg * DEG_TO_RAD;
  return Math.max(-limitRad, Math.min(limitRad, rad));
}

/**
 * Takes manual rudder control, always cancelling any active 1-click maneuver assist
 * and disengaging autopilot before clamping and applying the requested rudder angle.
 */
export function applyManualRudder(rudderAngleRad: number): void {
  const { autopilot, maneuverAssist, clearManeuverAssist, setAutopilot, setControls } =
    useAppStore.getState();
  if (maneuverAssist !== null) clearManeuverAssist();
  if (autopilot.mode !== "off") setAutopilot({ mode: "off" });
  setControls({ rudderAngleRad: clampRad(rudderAngleRad, MAX_RUDDER_DEG) });
}

/** Reads the live helm rudder when assisted (autopilot/maneuver), or manual control otherwise. */
export function readLiveOrManualRudderRad(): number {
  const state = useAppStore.getState();
  const isAssisted = state.autopilot.mode !== "off" || state.maneuverAssist !== null;
  return isAssisted
    ? clampRad(telemetryChannel.getLiveFrame().rudderAngleRad, MAX_RUDDER_DEG)
    : state.controls.rudderAngleRad;
}

/**
 * Toggles auto-trim; when handing back to manual trim, seeds sliders from the current
 * live sail angles so the sails do not snap amidships.
 */
export function toggleAutoTrim(): void {
  const { controls, setControls } = useAppStore.getState();
  if (!controls.autoTrim) {
    setControls({ autoTrim: true });
    return;
  }
  const { mainSailAngleRad, jibSailAngleRad } = telemetryChannel.getLiveFrame();
  setControls({
    autoTrim: false,
    mainSailAngleRad: clampRad(mainSailAngleRad, MAX_MAIN_DEG),
    jibSailAngleRad: clampRad(jibSailAngleRad, MAX_JIB_DEG),
  });
}
