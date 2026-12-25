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

function hasRenderedOpenDialog(): boolean {
  if (typeof document !== "undefined" && typeof document.querySelector === "function") {
    return document.querySelector("dialog[open]") !== null;
  }
  return false;
}

function hasOpenHeaderMenu(): boolean {
  if (typeof document !== "undefined" && typeof document.querySelector === "function") {
    return (
      document.querySelector('[data-header-menu-open="true"]') !== null ||
      document.querySelector('[data-viewport-popover-open="true"]') !== null ||
      document.querySelector('[data-onboarding-open="true"]') !== null
    );
  }
  return false;
}

function hasOpenModalDialog(): boolean {
  const state = useAppStore.getState();
  if (state.presentationMode) {
    // In presentation mode only ShortcutHelpModal & SettingsModal can be mounted;
    // ignore unrendered store modal flags (e.g. scorecardModalOpen) so P/Esc never deadlock.
    return state.shortcutHelpOpen || state.settingsModalOpen || hasRenderedOpenDialog();
  }
  if (
    state.settingsModalOpen ||
    state.shortcutHelpOpen ||
    state.courseEditorOpen ||
    state.scorecardModalOpen ||
    state.trainingPanelOpen
  ) {
    return true;
  }
  return hasRenderedOpenDialog();
}

/**
 * Pure keyboard shortcut dispatcher for the workbench.
 * Strictly ignores editable inputs, never steals `Space` from Sim/Training rudder centering,
 * and enforces a single-layer `Escape` stack:
 * 1) Open `<dialog>` -> close ONLY the dialog (never also cancel showcase tour or presentation).
 * 2) Open header dropdown / popover / onboarding card (`[data-header-menu-open="true"]`, `[data-viewport-popover-open="true"]`, `[data-onboarding-open="true"]`) -> let it close ONLY itself.
 * 3) Active 30s Showcase Tour -> stop tour.
 * 4) Active Presentation Mode -> exit presentation.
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
    // Layer 1: Open modal dialogs — close ONLY one modal layer, never cascading to tour/presentation.
    if (state.shortcutHelpOpen) {
      state.setShortcutHelpOpen(false);
      return true;
    }
    if (state.settingsModalOpen) {
      state.setSettingsModalOpen(false);
      return true;
    }
    if (!state.presentationMode && state.courseEditorOpen) {
      state.setCourseEditorOpen(false);
      return true;
    }
    if (!state.presentationMode && state.scorecardModalOpen) {
      state.setScorecardModalOpen(false);
      return true;
    }
    if (!state.presentationMode && state.trainingPanelOpen) {
      state.setTrainingPanelOpen(false);
      return true;
    }
    if (hasRenderedOpenDialog()) {
      // Let native `<dialog>` Escape handler close ImportModal / LiveConnectModal / auto-opened MissionHall ONLY.
      return false;
    }

    // Layer 2: Open header dropdown menu — let its own Escape listener close ONLY the menu.
    if (hasOpenHeaderMenu()) {
      return false;
    }

    // Layer 3: Active 30s Showcase Tour.
    if (state.showcaseTourActive || showcaseTourController.getSnapshot().active) {
      showcaseTourController.stop();
      return true;
    }

    // Layer 4: Full-bleed Presentation Mode.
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
