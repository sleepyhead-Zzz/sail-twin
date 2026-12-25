import { createDemoComparisonTrack } from "@/adapters";
import { useAppStore } from "@/store";
import { getActiveLocale } from "./i18n";
import { resolveDatasetDisplayName } from "./i18n/sharedLabels";
import { liveController } from "./liveController";
import { selectTrackDataset, switchMode } from "./recording";
import { trainingController } from "./trainingController";

export interface ShowcaseActSpec {
  readonly index: number;
  readonly durationMs: number;
  readonly titleKey: "tour.act1Title" | "tour.act2Title" | "tour.act3Title" | "tour.act4Title";
  readonly descKey: "tour.act1Desc" | "tour.act2Desc" | "tour.act3Desc" | "tour.act4Desc";
}

export const SHOWCASE_ACTS: readonly ShowcaseActSpec[] = [
  { index: 0, durationMs: 8000, titleKey: "tour.act1Title", descKey: "tour.act1Desc" },
  { index: 1, durationMs: 8000, titleKey: "tour.act2Title", descKey: "tour.act2Desc" },
  { index: 2, durationMs: 8000, titleKey: "tour.act3Title", descKey: "tour.act3Desc" },
  { index: 3, durationMs: 8000, titleKey: "tour.act4Title", descKey: "tour.act4Desc" },
];

export interface ShowcaseTourSnapshot {
  readonly active: boolean;
  readonly paused: boolean;
  readonly actIndex: number;
  readonly actProgress: number;
}

const TICK_MS = 100;

/**
 * Orchestrates the 32-second 4-act Auto Showcase Reel.
 * All timers are centrally tracked and strictly cancelled on stop() / Esc so exiting
 * immediately hands full control back to the user without any residual mode switches.
 */
export function createShowcaseTourController() {
  let active = false;
  let paused = false;
  let actIndex = 0;
  let elapsedInActMs = 0;
  let act4SwitchedToDusk = false;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let snapshot: ShowcaseTourSnapshot = {
    active: false,
    paused: false,
    actIndex: 0,
    actProgress: 0,
  };
  const listeners = new Set<() => void>();

  function emit() {
    const duration = SHOWCASE_ACTS[actIndex]?.durationMs ?? 8000;
    snapshot = {
      active,
      paused,
      actIndex,
      actProgress: Math.max(0, Math.min(1, elapsedInActMs / duration)),
    };
    for (const listener of listeners) listener();
  }

  function clearTimer() {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function applyActScene(index: number) {
    const store = useAppStore.getState();
    store.setShowcaseTourStep(index);
    store.setPresentationMode(false);
    store.setSettingsModalOpen(false);
    store.setShortcutHelpOpen(false);
    store.setCourseEditorOpen(false);
    store.setScorecardModalOpen(false);
    store.setVoyageLibraryOpen(false);

    if (index === 0) {
      // Act 1: Golden Hour · 3D Aerodynamic Airflow + Real Force Vectors + Bow Arc + Cinematic Camera.
      const builtinId = store.builtinDataset?.meta.id;
      if (builtinId) selectTrackDataset(builtinId);
      else switchMode("replay");
      const next = useAppStore.getState();
      next.setComparisonTracks([]);
      next.setGhostDatasetId(null);
      next.setViewMode("showcase");
      next.setWeatherPreset("golden");
      next.setCameraPreset("cinematic");
      next.setLayers({
        airflow: true,
        forceVectors: true,
        bowArc: true,
        track: true,
        laylines: false,
        courseOverlay: true,
        hud: true,
      });
      next.setAnalyticsDrawerOpen(false);
      next.setTacticalChartOpen(false);
      next.setTrainingPanelOpen(false);
      next.setPlayback({ isPlaying: true, speed: 1, loop: true });
      return;
    }

    if (index === 1) {
      // Act 2: America's Cup Dual-Boat Regatta Debrief & Polar w/ No-Go Zone + Gradient Curves.
      const rival = createDemoComparisonTrack();
      store.upsertPersistedDataset(rival);
      const builtinId = store.builtinDataset?.meta.id;
      if (builtinId) selectTrackDataset(builtinId);
      else switchMode("replay");
      const next = useAppStore.getState();
      next.setComparisonTracks([
        {
          datasetId: rival.meta.id,
          label: resolveDatasetDisplayName(rival.meta, getActiveLocale()),
          color: "#f59e0b",
          alignment: "timestamp",
          isGhost: true,
        },
      ]);
      next.setGhostDatasetId(rival.meta.id);
      next.setViewMode("pro");
      next.setWeatherPreset("golden");
      next.setCameraPreset("chase");
      next.setLayers({ airflow: true, forceVectors: false, bowArc: true, laylines: true });
      next.setTacticalChartOpen(true);
      next.setAnalyticsDrawerOpen(true);
      next.setTrainingPanelOpen(false);
      next.setPlayback({ isPlaying: true, speed: 1, loop: true });
      return;
    }

    if (index === 2) {
      // Act 3: Real-Time Vessel Digital Twin Stream (Offline 5 Hz Live + 2D Chart).
      store.setViewMode("showcase");
      store.setWeatherPreset("midday");
      store.setCameraPreset("overview");
      store.setAnalyticsDrawerOpen(false);
      store.setTrainingPanelOpen(false);
      store.setTacticalChartOpen(true);
      store.setLayers({ airflow: true, forceVectors: false, bowArc: true, track: true });
      liveController.startSimulated(5);
      return;
    }

    // Act 4: Storm Nearshore Harbor Approach -> transitions to Dusk Rotating Lighthouse & COLREGs at 4s.
    act4SwitchedToDusk = false;
    store.setViewMode("showcase");
    store.setAnalyticsDrawerOpen(false);
    store.setTacticalChartOpen(true);
    store.setLayers({ airflow: true, forceVectors: true, bowArc: true, courseOverlay: true });
    trainingController.startMission("harbor-approach", { useCoachGhost: true });
    const next = useAppStore.getState();
    next.setWeatherPreset("squall");
    next.setCameraPreset("chase");
  }

  function startTicker() {
    clearTimer();
    tickTimer = setInterval(() => {
      if (!active || paused) return;
      elapsedInActMs += TICK_MS;
      const spec = SHOWCASE_ACTS[actIndex]!;
      if (actIndex === 3 && !act4SwitchedToDusk && elapsedInActMs >= spec.durationMs / 2) {
        act4SwitchedToDusk = true;
        useAppStore.getState().setWeatherPreset("dusk");
      }
      if (elapsedInActMs >= spec.durationMs) {
        if (actIndex + 1 < SHOWCASE_ACTS.length) {
          goToAct(actIndex + 1);
        } else {
          stop();
        }
        return;
      }
      emit();
    }, TICK_MS);
  }

  function start() {
    active = true;
    paused = false;
    actIndex = 0;
    elapsedInActMs = 0;
    act4SwitchedToDusk = false;
    useAppStore.getState().startShowcaseTour();
    applyActScene(0);
    startTicker();
    emit();
  }

  function stop() {
    clearTimer();
    if (!active && !useAppStore.getState().showcaseTourActive) return;
    active = false;
    paused = false;
    elapsedInActMs = 0;
    act4SwitchedToDusk = false;
    useAppStore.getState().stopShowcaseTour();
    emit();
  }

  function goToAct(nextIndex: number) {
    if (!active) return;
    const clamped = Math.max(0, Math.min(SHOWCASE_ACTS.length - 1, nextIndex));
    actIndex = clamped;
    elapsedInActMs = 0;
    act4SwitchedToDusk = false;
    applyActScene(clamped);
    emit();
  }

  function togglePause() {
    if (!active) return;
    paused = !paused;
    emit();
  }

  return {
    start,
    stop,
    goToAct,
    next: () => {
      if (!active) return;
      if (actIndex + 1 < SHOWCASE_ACTS.length) goToAct(actIndex + 1);
      else stop();
    },
    prev: () => {
      if (!active) return;
      goToAct(Math.max(0, actIndex - 1));
    },
    togglePause,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const showcaseTourController = createShowcaseTourController();
