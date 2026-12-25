import { useEffect } from "react";
import {
  DEG_TO_RAD,
  MAX_RUDDER_RAD,
  type AppMode,
  type ControlInputs,
  type ReefLevel,
} from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";

export const MAX_MAIN_SAIL_RAD = 80 * DEG_TO_RAD;
export const MAX_JIB_SAIL_RAD = 75 * DEG_TO_RAD;

const STEP_RAD = Math.PI / 72;
const SAIL_STEP_RAD = 5 * DEG_TO_RAD;

type HelmKeyTarget = Pick<HTMLElement, "tagName" | "isContentEditable" | "role">;

/** Elements that Space activates or operates when they have focus. */
function usesSpace({ tagName, role }: HelmKeyTarget) {
  return (
    tagName === "BUTTON" ||
    tagName === "A" ||
    tagName === "SUMMARY" ||
    role === "button" ||
    role === "switch" ||
    role === "slider"
  );
}

function isEditableTarget(target: HelmKeyTarget | null): boolean {
  return Boolean(
    target?.isContentEditable ||
    target?.tagName === "INPUT" ||
    target?.tagName === "TEXTAREA" ||
    target?.tagName === "SELECT",
  );
}

export function nextRudderAngle(
  mode: AppMode,
  key: string,
  current: number,
  target: HelmKeyTarget | null,
): number | null {
  if ((mode !== "simulation" && mode !== "training") || isEditableTarget(target)) return null;

  switch (key) {
    case "a":
    case "A":
    case "ArrowLeft":
      return Math.max(-MAX_RUDDER_RAD, current - STEP_RAD);
    case "d":
    case "D":
    case "ArrowRight":
      return Math.min(MAX_RUDDER_RAD, current + STEP_RAD);
    case " ":
      return target && usesSpace(target) ? null : 0;
    default:
      return null;
  }
}

export type SailOrReefKeyAction =
  | { readonly kind: "main"; readonly angleRad: number }
  | { readonly kind: "jib"; readonly angleRad: number }
  | { readonly kind: "reef"; readonly reefLevel: ReefLevel };

/**
 * Maps extended sailing keys in simulation/training modes:
 * - `Q` / `E`: adjust mainsail angle (±5°, switches to manual trim)
 * - `Z` / `C`: adjust jib sail angle (±5°, switches to manual trim)
 * - `R`: cycle reef level `0 -> 1 -> 2 -> 0`
 */
export function nextSailOrReefAction(
  mode: AppMode,
  key: string,
  controls: Pick<ControlInputs, "mainSailAngleRad" | "jibSailAngleRad">,
  reefLevel: ReefLevel,
  target: HelmKeyTarget | null,
): SailOrReefKeyAction | null {
  if ((mode !== "simulation" && mode !== "training") || isEditableTarget(target)) return null;

  switch (key) {
    case "q":
    case "Q":
      return {
        kind: "main",
        angleRad: Math.max(-MAX_MAIN_SAIL_RAD, controls.mainSailAngleRad - SAIL_STEP_RAD),
      };
    case "e":
    case "E":
      return {
        kind: "main",
        angleRad: Math.min(MAX_MAIN_SAIL_RAD, controls.mainSailAngleRad + SAIL_STEP_RAD),
      };
    case "z":
    case "Z":
      return {
        kind: "jib",
        angleRad: Math.max(-MAX_JIB_SAIL_RAD, controls.jibSailAngleRad - SAIL_STEP_RAD),
      };
    case "c":
    case "C":
      return {
        kind: "jib",
        angleRad: Math.min(MAX_JIB_SAIL_RAD, controls.jibSailAngleRad + SAIL_STEP_RAD),
      };
    case "r":
    case "R":
      return {
        kind: "reef",
        reefLevel: ((reefLevel + 1) % 3) as ReefLevel,
      };
    default:
      return null;
  }
}

function hasOpenModalDialog(): boolean {
  const state = useAppStore.getState();
  if (
    state.settingsModalOpen ||
    state.shortcutHelpOpen ||
    state.courseEditorOpen ||
    state.scorecardModalOpen
  ) {
    return true;
  }
  if (typeof document !== "undefined" && typeof document.querySelector === "function") {
    return document.querySelector("dialog[open]") !== null;
  }
  return false;
}

export function handleHelmKeyDown(event: KeyboardEvent) {
  // Shortcuts such as Ctrl+A or Alt+Left belong to the browser.
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (hasOpenModalDialog()) return;
  const {
    mode,
    controls,
    autopilot,
    maneuverAssist,
    reefLevel,
    setControls,
    setAutopilot,
    clearManeuverAssist,
    setReefLevel,
  } = useAppStore.getState();
  const target = event.target instanceof HTMLElement ? event.target : null;
  const autopilotActive = autopilot.mode !== "off";
  const maneuverActive = maneuverAssist !== null;
  const live = telemetryChannel.getLiveFrame();
  const baseRudder =
    autopilotActive || maneuverActive ? live.rudderAngleRad : controls.rudderAngleRad;

  const rudderAngleRad = nextRudderAngle(mode, event.key, baseRudder, target);
  if (rudderAngleRad !== null) {
    event.preventDefault();
    if (autopilotActive) setAutopilot({ mode: "off" });
    if (maneuverActive) clearManeuverAssist();
    setControls({ rudderAngleRad });
    return;
  }

  const baseSails = controls.autoTrim
    ? { mainSailAngleRad: live.mainSailAngleRad, jibSailAngleRad: live.jibSailAngleRad }
    : controls;
  const sailAction = nextSailOrReefAction(mode, event.key, baseSails, reefLevel, target);
  if (!sailAction) return;

  event.preventDefault();
  if (sailAction.kind === "reef") {
    setReefLevel(sailAction.reefLevel);
  } else if (sailAction.kind === "main") {
    setControls({
      autoTrim: false,
      mainSailAngleRad: sailAction.angleRad,
      jibSailAngleRad: baseSails.jibSailAngleRad,
    });
  } else {
    setControls({
      autoTrim: false,
      mainSailAngleRad: baseSails.mainSailAngleRad,
      jibSailAngleRad: sailAction.angleRad,
    });
  }
}

export function useKeyboardHelm() {
  useEffect(() => {
    window.addEventListener("keydown", handleHelmKeyDown);
    return () => window.removeEventListener("keydown", handleHelmKeyDown);
  }, []);
}
