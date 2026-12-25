import { useEffect } from "react";
import type { CameraPreset } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { showcaseTourController } from "../showcaseTour";

const CAMERA_BY_KEY: Readonly<Record<string, CameraPreset>> = {
  "1": "chase",
  "2": "stern",
  "3": "cockpit",
  "4": "overview",
  "5": "cinematic",
};

const REPLAY_STEP_SEC = 1;
const REPLAY_END_EPS_SEC = 1e-3;

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    readonly tagName?: string;
    readonly isContentEditable?: boolean;
    readonly getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  if (el.getAttribute?.("contenteditable") === "true") return true;
  const tag = el.tagName?.toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** Elements that Space activates or operates when they have keyboard focus. */
export function usesSpaceTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    readonly tagName?: string;
    readonly role?: string | null;
    readonly getAttribute?: (name: string) => string | null;
  };
  const tag = el.tagName?.toUpperCase();
  const role = el.role ?? el.getAttribute?.("role");
  return (
    tag === "BUTTON" ||
    tag === "A" ||
    tag === "SUMMARY" ||
    role === "button" ||
    role === "switch" ||
    role === "slider"
  );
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

/**
 * Pure keyboard shortcut dispatcher for the workbench.
 * Strictly ignores editable inputs, never steals `Space` from Sim/Training rudder centering,
 * and allows only `Escape` when a modal dialog is open.
 */
export function handleWorkbenchKeyDown(
  event: Pick<
    KeyboardEvent,
    "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "target" | "preventDefault"
  >,
): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (isEditableEventTarget(event.target)) return false;

  const state = useAppStore.getState();

  if (event.key === "Escape") {
    if (state.showcaseTourActive || showcaseTourController.getSnapshot().active) {
      showcaseTourController.stop();
      return true;
    }
    if (state.shortcutHelpOpen) {
      state.setShortcutHelpOpen(false);
      return true;
    }
    if (state.settingsModalOpen) {
      state.setSettingsModalOpen(false);
      return true;
    }
    if (state.presentationMode) {
      state.setPresentationMode(false);
      return true;
    }
    return false;
  }

  // While a modal dialog is open, do not trigger background workbench shortcuts.
  if (hasOpenModalDialog()) return false;

  if (event.key === "?" || (event.code === "Slash" && event.key === "?")) {
    event.preventDefault();
    state.setShortcutHelpOpen(!state.shortcutHelpOpen);
    return true;
  }

  // Space toggles Play/Pause ONLY in Replay mode (never hijacks Sim/Training rudder center or focused buttons!).
  if (event.code === "Space" || event.key === " ") {
    if (state.mode !== "replay") return false;
    if (usesSpaceTarget(event.target)) return false;
    if (state.playback.durationSec <= 0) return false;
    event.preventDefault();
    const restart = () => {
      const firstFrame = state.activeDataset?.frames[0];
      if (firstFrame) telemetryChannel.publishFrame(firstFrame);
      state.seekPlayback(0);
      state.setPlayback({ isPlaying: true });
    };
    if (state.playback.isPlaying) {
      const liveTimeSec = telemetryChannel.getLiveFrame().timestampSec;
      if (!state.playback.loop && liveTimeSec >= state.playback.durationSec - REPLAY_END_EPS_SEC) {
        restart();
      } else {
        state.setPlayback({
          isPlaying: false,
          timeSec: liveTimeSec,
        });
      }
    } else if (state.playback.timeSec >= state.playback.durationSec - REPLAY_END_EPS_SEC) {
      restart();
    } else {
      state.setPlayback({ isPlaying: true });
    }
    return true;
  }

  if (event.key === "[" || event.key === "]") {
    if (state.mode !== "replay" || state.playback.durationSec <= 0) return false;
    event.preventDefault();
    const baseSec = state.playback.isPlaying
      ? telemetryChannel.getLiveFrame().timestampSec
      : state.playback.timeSec;
    const delta = event.key === "]" ? REPLAY_STEP_SEC : -REPLAY_STEP_SEC;
    state.seekPlayback(baseSec + delta);
    return true;
  }

  const camera = CAMERA_BY_KEY[event.key];
  if (camera) {
    state.setCameraPreset(camera);
    return true;
  }

  const lower = event.key.toLowerCase();
  switch (lower) {
    case "m":
      state.setAudioEnabled(!state.audioEnabled);
      return true;
    case "h":
      state.setLayers({ hud: !state.layers.hud });
      return true;
    case "t":
      state.setTacticalChartOpen(!state.tacticalChartOpen);
      return true;
    case "g":
      state.setAnalyticsDrawerOpen(!state.analyticsDrawerOpen);
      return true;
    case "p":
      state.togglePresentationMode();
      return true;
    default:
      return false;
  }
}

/** Registers global workbench keyboard shortcuts on `window`. */
export function useWorkbenchShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      handleWorkbenchKeyDown(event);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
