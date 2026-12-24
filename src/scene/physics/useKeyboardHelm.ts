import { useEffect } from "react";
import { MAX_RUDDER_RAD, type AppMode } from "@/contracts";
import { useAppStore } from "@/store";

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
    mode !== "simulation" ||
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
  const { mode, controls, setControls } = useAppStore.getState();
  const target = event.target instanceof HTMLElement ? event.target : null;
  const rudderAngleRad = nextRudderAngle(mode, event.key, controls.rudderAngleRad, target);
  if (rudderAngleRad === null) return;
  event.preventDefault();
  setControls({ rudderAngleRad });
}

export function useKeyboardHelm() {
  useEffect(() => {
    window.addEventListener("keydown", handleHelmKeyDown);
    return () => window.removeEventListener("keydown", handleHelmKeyDown);
  }, []);
}
