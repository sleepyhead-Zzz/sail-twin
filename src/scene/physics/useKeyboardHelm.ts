import { useEffect } from "react";
import { MAX_RUDDER_RAD, type AppMode } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";

const STEP_RAD = Math.PI / 72;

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

export function nextRudderAngle(
  mode: AppMode,
  key: string,
  current: number,
  target: HelmKeyTarget | null,
): number | null {
  if (
    (mode !== "simulation" && mode !== "training") ||
    target?.isContentEditable ||
    target?.tagName === "INPUT" ||
    target?.tagName === "TEXTAREA" ||
    target?.tagName === "SELECT"
  )
    return null;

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

export function handleHelmKeyDown(event: KeyboardEvent) {
  // Shortcuts such as Ctrl+A or Alt+Left belong to the browser.
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const { mode, controls, autopilot, setControls, setAutopilot } = useAppStore.getState();
  const target = event.target instanceof HTMLElement ? event.target : null;
  const autopilotActive = autopilot.mode !== "off";
  const baseRudder = autopilotActive
    ? telemetryChannel.getLiveFrame().rudderAngleRad
    : controls.rudderAngleRad;
  const rudderAngleRad = nextRudderAngle(mode, event.key, baseRudder, target);
  if (rudderAngleRad === null) return;
  event.preventDefault();
  if (autopilotActive) setAutopilot({ mode: "off" });
  setControls({ rudderAngleRad });
}

export function useKeyboardHelm() {
  useEffect(() => {
    window.addEventListener("keydown", handleHelmKeyDown);
    return () => window.removeEventListener("keydown", handleHelmKeyDown);
  }, []);
}
