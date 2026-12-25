// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultVoyageRepository } from "@/adapters";
import {
  DEFAULT_PERSISTED_SETTINGS,
  DEG_TO_RAD,
  createNeutralTelemetryFrame,
  type TelemetryDataset,
} from "@/contracts";
import { getCoursePreset } from "@/domain";
import { collisionChannel, telemetryChannel, useAppStore } from "@/store";
import { makeTestSailingDataset, makeTestScorecard } from "@/testHelpers/telemetryFixtures";
import { HudRoot } from "../HudRoot";
import { GlossaryTerm } from "../components/GlossaryTerm";
import { ImportModal } from "../components/import/ImportModal";
import { LiveConnectModal } from "../components/LiveConnectModal";
import { LiveStoryBanner } from "../components/LiveStoryBanner";
import { PolarDiagram } from "../components/polar/PolarDiagram";
import { ScorecardModal } from "../components/ScorecardModal";
import { ShortcutHelpModal } from "../components/ShortcutHelpModal";
import { SimControlPanel } from "../components/sim/SimControlPanel";
import { TactileHelmBar } from "../components/TactileHelmBar";
import { TacticalChart2D } from "../components/chart/TacticalChart2D";
import { TelemetryHud } from "../components/telemetry/TelemetryHud";
import { TimelineBar } from "../components/TimelineBar";
import { MissionSelectionHallModal, TrainingMissionHud } from "../components/TrainingMissionPanel";
import { ViewportPopover } from "../components/ViewportPopover";
import { VoyageChartsDrawer } from "../components/charts/VoyageChartsDrawer";
import { VoyageLibraryDrawer } from "../components/VoyageLibraryDrawer";
import { i18next, setAppLocale } from "../i18n";
import { Z_LAYER } from "../layers";
import { markOnboardingDismissed } from "../onboardingPersistence";
import { switchMode } from "../recording";
import { SETTINGS_STORAGE_KEY, loadPersistedSettings } from "../settingsPersistence";
import { showcaseTourController } from "../showcaseTour";
import { trainingController } from "../trainingController";
import { getVesselProfile } from "@/domain";

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nextProvider i18n={i18next}>{ui}</I18nextProvider>);
}

const makeTestDataset = makeTestSailingDataset;

function resetWorkbenchState() {
  showcaseTourController.stop();
  trainingController.reset();
  telemetryChannel.reset();
  collisionChannel.reset();
  window.localStorage.clear();

  const ds = makeTestDataset();
  useAppStore.setState((state) => ({
    ...state,
    mode: "replay",
    viewMode: "showcase",
    showcaseTourActive: false,
    showcaseTourStep: 0,
    maneuverAssist: null,
    audioPromptDismissed: false,
    builtinDataset: ds,
    activeDataset: ds,
    datasetRegistry: [ds],
    comparisonTracks: [],
    ghostDatasetId: null,
    cameraPreset: "chase",
    layers: {
      track: true,
      windVectors: true,
      laylines: false,
      courseOverlay: true,
      hud: true,
      airflow: true,
      forceVectors: false,
      bowArc: true,
    },
    playback: {
      isPlaying: false,
      timeSec: 10,
      durationSec: ds.meta.durationSec,
      speed: 1,
      loop: false,
      seekGeneration: 0,
    },
    audioEnabled: false,
    audioStatus: "muted",
    presentationMode: false,
    settingsModalOpen: false,
    shortcutHelpOpen: false,
    analyticsDrawerOpen: false,
    tacticalChartOpen: false,
    voyageLibraryOpen: false,
    courseEditorOpen: false,
    trainingPanelOpen: false,
    scorecardModalOpen: false,
    activeScorecard: null,
    activeMissionId: null,
    missionStatus: "idle",
    scorecardHistory: [],
    gamepadConnected: false,
    gamepadName: null,
    ...DEFAULT_PERSISTED_SETTINGS,
  }));
}

beforeEach(async () => {
  await i18next.changeLanguage("en");
  resetWorkbenchState();
});

afterEach(() => {
  showcaseTourController.stop();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("SettingsModal + localStorage persistence", () => {
  it("updates store and persists speed unit, magnetic variation, weather, quality, and volume to localStorage", async () => {
    renderWithI18n(<HudRoot />);

    fireEvent.click(screen.getByTestId("btn-header-more"));
    fireEvent.click(screen.getByTestId("btn-open-settings"));
    expect(await screen.findByTestId("settings-modal")).toBeTruthy();

    fireEvent.click(screen.getByTestId("btn-setting-speed-kmh"));
    fireEvent.click(screen.getByTestId("btn-setting-weather-dusk"));
    fireEvent.click(screen.getByTestId("btn-setting-quality-low"));
    fireEvent.change(screen.getByTestId("slider-setting-volume"), { target: { value: "0.4" } });
    fireEvent.change(screen.getByTestId("slider-setting-magvar"), { target: { value: "12" } });

    const store = useAppStore.getState();
    expect(store.speedUnit).toBe("kmh");
    expect(store.weatherPreset).toBe("dusk");
    expect(store.graphicsQuality).toBe("low");
    expect(store.audioVolume).toBeCloseTo(0.4, 5);
    expect(store.magneticVariationRad).toBeCloseTo(12 * DEG_TO_RAD, 10);

    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    expect(raw).not.toBeNull();
    const persisted = JSON.parse(raw!) as Record<string, unknown>;
    expect(persisted).toMatchObject({
      speedUnit: "kmh",
      weatherPreset: "dusk",
      graphicsQuality: "low",
      audioVolume: 0.4,
    });
    expect(persisted.magneticVariationRad).toBeCloseTo(12 * DEG_TO_RAD, 10);

    // Reflects real audioStatus blocked warning inside SettingsModal & header button.
    useAppStore.getState().setAudioStatus("blocked");
    await waitFor(() => {
      const statusEl = screen.getByTestId("setting-audio-status");
      expect(statusEl.getAttribute("data-audio-status")).toBe("blocked");
      expect(statusEl.textContent).toContain("Blocked");
    });
    expect(screen.getByTestId("btn-toggle-audio").getAttribute("data-audio-status")).toBe(
      "blocked",
    );

    // Seed a persisted scorecard and custom course, then verify Clear Local Data deletes them too.
    const repo = getDefaultVoyageRepository();
    const customCourse = {
      ...getCoursePreset("windward-leeward"),
      id: "custom-clear-test",
      name: "Clear Test Course",
      presetId: "custom" as const,
    };
    await repo.saveCourse(customCourse);
    await repo.saveScorecard(
      makeTestScorecard({
        id: "sc-clear-test",
        courseId: customCourse.id,
        vesselProfileId: "trainer-7m",
        durationSec: 1,
        distanceM: 0,
        completionStatus: "incomplete",
        totalScore: 40,
        grade: "Incomplete",
        meanPolarEfficiencyPct: null,
        validPolarRatio: 0,
        maxAbsRollRad: 0,
      }),
    );
    expect((await repo.listCourses()).length).toBeGreaterThan(0);
    expect((await repo.listScorecards()).length).toBeGreaterThan(0);

    // Clear saved voyages & reset settings removes persisted localStorage, scorecards, and courses.
    fireEvent.click(screen.getByTestId("btn-setting-clear-data"));
    await waitFor(async () => {
      expect(useAppStore.getState().speedUnit).toBe("knots");
      expect(useAppStore.getState().weatherPreset).toBe("golden");
      expect(useAppStore.getState().magneticVariationRad).toBe(0);
      expect(await repo.listScorecards()).toEqual([]);
      expect(await repo.listCourses()).toEqual([]);
    });
    expect(window.localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull();
  });

  it("keeps a hand-picked quality across sessions, but never an adapted one", () => {
    const load = (saved: object) => {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(saved));
      const { graphicsQuality, graphicsQualityLocked } = loadPersistedSettings();
      return { graphicsQuality, graphicsQualityLocked };
    };
    const picked = { graphicsQuality: "low", graphicsQualityLocked: true };
    expect(load(picked)).toEqual(picked);
    expect(load({ graphicsQuality: "low", graphicsQualityLocked: false })).toEqual({
      graphicsQuality: "high",
      graphicsQualityLocked: false,
    });
    // Files from before the lock existed: only a tier other than the default was a choice.
    expect(load({ graphicsQuality: "medium" })).toEqual({
      graphicsQuality: "medium",
      graphicsQualityLocked: true,
    });
    expect(load({ graphicsQuality: "high" })).toEqual({
      graphicsQuality: "high",
      graphicsQualityLocked: false,
    });
  });

  it("offers Auto in the settings, and hands quality back to it", async () => {
    renderWithI18n(<HudRoot />);
    fireEvent.click(screen.getByTestId("btn-header-more"));
    fireEvent.click(screen.getByTestId("btn-open-settings"));
    fireEvent.click(await screen.findByTestId("btn-setting-quality-low"));
    expect(useAppStore.getState().graphicsQualityLocked).toBe(true);
    fireEvent.click(screen.getByTestId("btn-setting-quality-auto"));
    expect(useAppStore.getState()).toMatchObject({
      graphicsQuality: "high",
      graphicsQualityLocked: false,
    });
  });

  it("hydrates persisted settings from localStorage on mount and applies speedUnit + magnetic variation in TelemetryHud", async () => {
    window.localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        speedUnit: "mps",
        magneticVariationRad: 10 * DEG_TO_RAD,
        graphicsQuality: "high",
        audioVolume: 0.25,
        weatherPreset: "squall",
      }),
    );

    const frame = createNeutralTelemetryFrame();
    frame.sogMps = 5.0;
    frame.headingRad = 45 * DEG_TO_RAD;
    telemetryChannel.publishFrame(frame);

    renderWithI18n(<HudRoot />);

    await waitFor(() => {
      const state = useAppStore.getState();
      expect(state.speedUnit).toBe("mps");
      expect(state.magneticVariationRad).toBeCloseTo(10 * DEG_TO_RAD, 10);
      expect(state.weatherPreset).toBe("squall");
      expect(state.audioVolume).toBeCloseTo(0.25, 5);
    });

    // 45°T with +10°E variation -> 035°M
    expect(screen.getByTestId("hud-heading").textContent).toContain("035°M");
    expect(screen.getByTestId("hud-speed").textContent).toContain("5.0m/s");
  });
});

describe("TimelineBar DOM interactions", () => {
  it("toggles Play/Pause, Loop, speed, and scrubs playback position via seekPlayback", () => {
    renderWithI18n(<TimelineBar />);

    const playBtn = screen.getByTestId("btn-play-pause");
    fireEvent.click(playBtn);
    expect(useAppStore.getState().playback.isPlaying).toBe(true);

    fireEvent.click(playBtn);
    expect(useAppStore.getState().playback.isPlaying).toBe(false);

    const loopBtn = screen.getByTestId("btn-toggle-loop");
    expect(loopBtn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(loopBtn);
    expect(useAppStore.getState().playback.loop).toBe(true);
    expect(loopBtn.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("btn-speed-2"));
    expect(useAppStore.getState().playback.speed).toBe(2);

    const genBefore = useAppStore.getState().playback.seekGeneration;
    const scrubber = screen.getByTestId("timeline-scrubber");
    fireEvent.change(scrubber, { target: { value: "42.5" } });
    expect(useAppStore.getState().playback.timeSec).toBeCloseTo(42.5, 5);
    expect(useAppStore.getState().playback.seekGeneration).toBe(genBefore + 1);
  });

  it("5: auto-pauses when non-loop replay reaches durationSec and restarts from 0 in one Play click", async () => {
    useAppStore.getState().setPlayback({ isPlaying: true, timeSec: 0, loop: false });
    renderWithI18n(<TimelineBar />);

    const playBtn = screen.getByTestId("btn-play-pause");
    expect(playBtn.getAttribute("aria-label")).toBe("Pause");

    // Simulate replay driver arriving at end of track (durationSec = 60).
    const endFrame = createNeutralTelemetryFrame({ timestampSec: 60, sogMps: 5 });
    telemetryChannel.publishFrame(endFrame);

    await waitFor(() => {
      expect(useAppStore.getState().playback.isPlaying).toBe(false);
      expect(playBtn.getAttribute("aria-label")).toBe("Play");
    });

    // Clicking Play once at end must seek to 0 and start playing cleanly without re-pausing.
    const genBefore = useAppStore.getState().playback.seekGeneration;
    fireEvent.click(playBtn);
    expect(useAppStore.getState().playback.isPlaying).toBe(true);
    expect(useAppStore.getState().playback.timeSec).toBe(0);
    expect(useAppStore.getState().playback.seekGeneration).toBe(genBefore + 1);
  });
});

describe("ImportModal DOM interactions", () => {
  it("loads Sample CSV, Sample NMEA, and Sample GPX with preview, then loads GPX into Replay", async () => {
    const onClose = vi.fn();
    renderWithI18n(<ImportModal onClose={onClose} />);

    // Sample CSV
    fireEvent.click(screen.getByTestId("btn-load-sample"));
    await waitFor(() => {
      expect(screen.getByTestId("import-source-name").textContent).toBe("sample-voyage.csv");
      expect(screen.getByTestId("import-preview")).toBeTruthy();
      expect((screen.getByTestId("btn-import-load") as HTMLButtonElement).disabled).toBe(false);
    });

    // Sample NMEA
    fireEvent.click(screen.getByTestId("btn-load-sample-nmea"));
    await waitFor(() => {
      expect(screen.getByTestId("import-source-name").textContent).toBe("sample-coastal.nmea");
      expect(screen.getByTestId("import-preview")).toBeTruthy();
      expect((screen.getByTestId("btn-import-load") as HTMLButtonElement).disabled).toBe(false);
    });

    // Sample GPX + Load into Replay
    fireEvent.click(screen.getByTestId("btn-load-sample-gpx"));
    await waitFor(() => {
      expect(screen.getByTestId("import-source-name").textContent).toBe("sample-coastal.gpx");
      expect(screen.getByTestId("import-preview")).toBeTruthy();
      expect((screen.getByTestId("btn-import-load") as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(screen.getByTestId("btn-import-load"));
    expect(onClose).toHaveBeenCalledTimes(1);
    const active = useAppStore.getState().activeDataset;
    expect(active).not.toBeNull();
    expect(active!.meta.source).toBe("imported-gpx");
    expect(active!.frames.length).toBeGreaterThan(0);
    expect(useAppStore.getState().mode).toBe("replay");
  });
});

describe("TrainingMissionPanel + ScorecardModal DOM interactions", () => {
  it("starts a mission, renders live objectives, finishes early, and opens Incomplete ScorecardModal with 5 dimensions", async () => {
    useAppStore.getState().setTrainingPanelOpen(true);
    renderWithI18n(
      <>
        <MissionSelectionHallModal />
        <TrainingMissionHud />
        <ScorecardModal />
      </>,
    );

    expect(screen.getByTestId("training-mission-hall")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-start-mission-tack-drill"));

    await waitFor(() => {
      expect(screen.getByTestId("training-mission-hud")).toBeTruthy();
      expect(screen.getByTestId("training-objectives")).toBeTruthy();
    });
    expect(useAppStore.getState().mode).toBe("training");
    expect(useAppStore.getState().activeMissionId).toBe("tack-drill");

    fireEvent.click(screen.getByTestId("btn-finish-mission"));

    await waitFor(() => {
      expect(screen.getByTestId("scorecard-modal")).toBeTruthy();
    });

    expect(screen.getByTestId("scorecard-status").textContent).toContain("Incomplete");
    const totalScore = Number.parseFloat(
      screen.getByTestId("scorecard-total-score").textContent ?? "100",
    );
    expect(totalScore).toBeLessThanOrEqual(59.9);

    const modalText = screen.getByTestId("scorecard-modal").textContent ?? "";
    expect(modalText).toContain("Course Completion");
    expect(modalText).toContain("Polar Efficiency");
    expect(modalText).toContain("VMG & Pacing");
    expect(modalText).toContain("Safety & Heel Control");
    expect(modalText).toContain("Maneuver Quality");

    // Closing the modal leaves btn-finish-mission disabled for the already-finished run.
    fireEvent.click(screen.getByTestId("btn-scorecard-close"));
    expect((screen.getByTestId("btn-finish-mission") as HTMLButtonElement).disabled).toBe(true);
  });

  it("1b: Training mode does not render btn-record-toggle and SimControlPanel Reset restarts the active mission", async () => {
    renderWithI18n(<HudRoot />);
    trainingController.startMission("tack-drill", { useCoachGhost: false });

    await waitFor(() => {
      expect(screen.getByTestId("training-bottom-bar")).toBeTruthy();
      expect(screen.getByTestId("sim-control-panel")).toBeTruthy();
    });
    expect(screen.queryByTestId("btn-record-toggle")).toBeNull();
    expect(screen.queryByTestId("record-bar")).toBeNull();

    const restartSpy = vi.spyOn(trainingController, "restartMission");
    // In Showcase mode SimControlPanel starts collapsed; expand it via Physics Lab toggle first.
    expect(screen.queryByTestId("btn-reset-origin")).toBeNull();
    fireEvent.click(screen.getByTestId("btn-helm-physics-lab"));
    const resetBtn = screen.getByTestId("btn-reset-origin");
    fireEvent.click(resetBtn);
    expect(restartSpy).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().mode).toBe("training");
    expect(useAppStore.getState().activeMissionId).toBe("tack-drill");
    expect(useAppStore.getState().isRecording).toBe(true);
  });
});

describe("useWorkbenchShortcuts + ShortcutHelpModal + Presentation Mode", () => {
  it("handles P/Esc presentation toggle, 1-4 cameras, ? help modal, Replay-only Space/[/], and ignores focused inputs", async () => {
    renderWithI18n(<HudRoot />);

    // Enter Presentation Mode with P
    fireEvent.keyDown(window, { key: "p" });
    await waitFor(() => {
      expect(screen.getByTestId("presentation-watermark")).toBeTruthy();
      expect(screen.getByTestId("btn-exit-presentation")).toBeTruthy();
    });
    expect(screen.queryByTestId("hud-panel")).toBeNull();

    // Exit Presentation Mode with Escape
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.getByTestId("hud-panel")).toBeTruthy();
    });
    expect(screen.queryByTestId("presentation-watermark")).toBeNull();

    // Camera presets 1-5 (including Cinematic)
    fireEvent.keyDown(window, { key: "2" });
    expect(useAppStore.getState().cameraPreset).toBe("stern");
    fireEvent.keyDown(window, { key: "3" });
    expect(useAppStore.getState().cameraPreset).toBe("cockpit");
    fireEvent.keyDown(window, { key: "4" });
    expect(useAppStore.getState().cameraPreset).toBe("overview");
    fireEvent.keyDown(window, { key: "5" });
    expect(useAppStore.getState().cameraPreset).toBe("cinematic");
    fireEvent.keyDown(window, { key: "1" });
    expect(useAppStore.getState().cameraPreset).toBe("chase");

    // Panel/audio toggles H, T, G, M
    fireEvent.keyDown(window, { key: "h" });
    expect(useAppStore.getState().layers.hud).toBe(false);
    fireEvent.keyDown(window, { key: "h" });
    expect(useAppStore.getState().layers.hud).toBe(true);
    fireEvent.keyDown(window, { key: "t" });
    expect(useAppStore.getState().tacticalChartOpen).toBe(true);
    fireEvent.keyDown(window, { key: "g" });
    expect(useAppStore.getState().analyticsDrawerOpen).toBe(true);
    fireEvent.keyDown(window, { key: "m" });
    expect(useAppStore.getState().audioEnabled).toBe(true);

    // Shortcut help modal with ? and close with Escape
    fireEvent.keyDown(window, { key: "?" });
    await waitFor(() => {
      expect(screen.getByTestId("shortcut-help-modal")).toBeTruthy();
    });
    // Background shortcuts are suppressed while dialog is open
    fireEvent.keyDown(window, { key: "2" });
    expect(useAppStore.getState().cameraPreset).toBe("chase");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("shortcut-help-modal")).toBeNull();
    });

    // Replay-only Space toggles Play/Pause and [ / ] step ±1s
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(useAppStore.getState().playback.isPlaying).toBe(true);
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(useAppStore.getState().playback.isPlaying).toBe(false);

    // Space on a focused <button> or role="switch" MUST NOT hijack Tab+Space activation
    const btn = document.createElement("button");
    document.body.appendChild(btn);
    btn.focus();
    const btnSpaceEv = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    });
    btn.dispatchEvent(btnSpaceEv);
    expect(btnSpaceEv.defaultPrevented).toBe(false);
    expect(useAppStore.getState().playback.isPlaying).toBe(false);
    document.body.removeChild(btn);

    const switchEl = document.createElement("div");
    switchEl.setAttribute("role", "switch");
    switchEl.tabIndex = 0;
    document.body.appendChild(switchEl);
    switchEl.focus();
    const switchSpaceEv = new KeyboardEvent("keydown", {
      key: " ",
      code: "Space",
      bubbles: true,
      cancelable: true,
    });
    switchEl.dispatchEvent(switchSpaceEv);
    expect(switchSpaceEv.defaultPrevented).toBe(false);
    expect(useAppStore.getState().playback.isPlaying).toBe(false);
    document.body.removeChild(switchEl);

    useAppStore.getState().seekPlayback(20);
    fireEvent.keyDown(window, { key: "]" });
    expect(useAppStore.getState().playback.timeSec).toBeCloseTo(21, 5);
    fireEvent.keyDown(window, { key: "[" });
    expect(useAppStore.getState().playback.timeSec).toBeCloseTo(20, 5);

    // In Simulation mode, Space MUST NOT hijack Play/Pause (reserved for rudder center)
    useAppStore.getState().setMode("simulation");
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(useAppStore.getState().playback.isPlaying).toBe(false);

    // Shortcuts dispatched inside a focused <input> MUST be ignored
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: "p" });
    fireEvent.keyDown(input, { key: "?" });
    fireEvent.keyDown(input, { key: "3" });
    expect(useAppStore.getState().presentationMode).toBe(false);
    expect(useAppStore.getState().shortcutHelpOpen).toBe(false);
    expect(useAppStore.getState().cameraPreset).toBe("chase");
    document.body.removeChild(input);
  });

  it("keeps the 12Hz training mission ticker running while in Presentation Mode", async () => {
    const tickSpy = vi.spyOn(trainingController, "tickMission");
    renderWithI18n(<HudRoot />);

    trainingController.startMission("tack-drill", { useCoachGhost: false });
    fireEvent.keyDown(window, { key: "p" });

    await waitFor(() => {
      expect(screen.getByTestId("presentation-watermark")).toBeTruthy();
      expect(screen.queryByTestId("training-mission-hud")).toBeNull();
    });

    tickSpy.mockClear();
    await waitFor(
      () => {
        expect(tickSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      },
      { timeout: 1000 },
    );
  });
});

describe("DerivedBadge keyboard & click accessibility", () => {
  it("reveals the provenance formula popover on keyboard focus and toggles on click in Pro view", () => {
    const derivedDs = makeTestDataset({ derivedSog: true });
    useAppStore.setState({ mode: "replay", viewMode: "pro", activeDataset: derivedDs });

    renderWithI18n(<TelemetryHud />);

    const badge = screen.getByTestId("badge-derived-sogMps");
    expect(badge.tagName).toBe("BUTTON");
    expect(screen.queryByTestId("tooltip-derived-sogMps")).toBeNull();

    // Keyboard focus opens tooltip with formula
    fireEvent.focus(badge);
    const tooltip = screen.getByTestId("tooltip-derived-sogMps");
    expect(tooltip.getAttribute("role")).toBe("tooltip");
    expect(tooltip.textContent).toContain("hypot(vx, vz)");

    // Blur dismisses tooltip
    fireEvent.blur(badge);
    expect(screen.queryByTestId("tooltip-derived-sogMps")).toBeNull();

    // Touch / click toggles pinned tooltip
    fireEvent.click(badge);
    expect(screen.getByTestId("tooltip-derived-sogMps").textContent).toContain("hypot(vx, vz)");
    fireEvent.click(badge);
    expect(screen.queryByTestId("tooltip-derived-sogMps")).toBeNull();
  });
});

describe("UX Slice C: Showcase vs Pro, Glossary, Story Banner, Tactile Helm, Polar No-Go, 30s Tour", () => {
  it("switches between Showcase (<= 1 derived label) and Pro view, and opens Glossary plain-language popover", async () => {
    await i18next.changeLanguage("zh-CN");
    const derivedDs = makeTestDataset({ derivedSog: true });
    useAppStore.setState({ mode: "replay", viewMode: "showcase", activeDataset: derivedDs });

    renderWithI18n(<HudRoot />);

    // Showcase mode renders compact card with at most 1 derived summary badge and zero per-field badges.
    const hud = screen.getByTestId("hud-panel");
    expect(hud.getAttribute("data-view-mode")).toBe("showcase");
    expect(screen.getByTestId("hud-derived-summary")).toBeTruthy();
    expect(screen.queryAllByTestId(/^badge-derived-/)).toHaveLength(0);
    const derivedMatches = (hud.textContent ?? "").match(/推算/g) ?? [];
    expect(derivedMatches.length).toBeLessThanOrEqual(1);

    // Glossary trigger opens plain-language What + How popover on focus/click and closes on Escape.
    const polarGlossary = screen.getByTestId("glossary-trigger-polar");
    fireEvent.focus(polarGlossary);
    const popover = screen.getByTestId("glossary-popover-polar");
    expect(popover.textContent).toContain("这是什么");
    expect(popover.textContent).toContain("怎么看");
    fireEvent.keyDown(polarGlossary, { key: "Escape" });
    expect(screen.queryByTestId("glossary-popover-polar")).toBeNull();

    // OnboardingCard is shown on fresh mount and is strictly mutually exclusive with AudioUnlockInvite.
    expect(screen.getByTestId("onboarding-card")).toBeTruthy();
    expect(screen.queryByTestId("audio-unlock-invite")).toBeNull();

    // Dismissing OnboardingCard without enabling audio reveals AudioUnlockInvite.
    fireEvent.click(screen.getByTestId("btn-onboarding-explore"));
    expect(screen.queryByTestId("onboarding-card")).toBeNull();
    expect(screen.getByTestId("audio-unlock-invite")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-audio-unlock-invite"));
    expect(useAppStore.getState().audioEnabled).toBe(true);
    expect(useAppStore.getState().audioPromptDismissed).toBe(true);
    expect(screen.queryByTestId("audio-unlock-invite")).toBeNull();

    // Switching to Pro view via top-bar segmented toggle reveals full 20-field TelemetryHud.
    fireEvent.click(screen.getByTestId("btn-view-pro"));
    await waitFor(() => {
      expect(screen.getByTestId("hud-panel").getAttribute("data-view-mode")).toBe("pro");
      expect(screen.getByTestId("badge-derived-sogMps")).toBeTruthy();
      expect(screen.getByTestId("hud-vmg")).toBeTruthy();
    });
  });

  it("renders localized vessel names (zero raw racer-11m IDs) in TrainingMissionPanel", async () => {
    await i18next.changeLanguage("zh-CN");
    useAppStore.getState().setTrainingPanelOpen(true);

    renderWithI18n(<MissionSelectionHallModal />);

    const hallText = screen.getByTestId("training-mission-hall").textContent ?? "";
    expect(hallText).not.toContain("racer-11m");
    expect(hallText).not.toContain("trainer-7m");
    expect(hallText).not.toContain("cruiser-13m");
    expect(hallText).toContain("7m 龙骨训练艇");
    expect(hallText).toContain("11m 龙骨赛船");
    expect(hallText).toContain("13m 远航巡航艇");
  });

  it("renders LiveStoryBanner commentary and actionable helm hint when in irons during Simulation", async () => {
    await i18next.changeLanguage("zh-CN");
    useAppStore.setState({ mode: "simulation" });
    // Head straight into the wind (heading 0, wind from 0) -> irons!
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 0,
        trueWindDirRad: 0,
        trueWindSpeedMps: 8,
        sogMps: 0.4,
      }),
    );

    renderWithI18n(<LiveStoryBanner />);

    const banner = screen.getByTestId("live-story-banner");
    expect(banner.getAttribute("data-point-of-sail")).toBe("irons");
    expect(banner.textContent).toContain("进入禁风区");
    expect(screen.getByTestId("live-story-hint").textContent).toContain("一键迎风换舷");
  });

  it("steers smoothly via TactileHelmBar pointer drag and triggers/cancels 1-click Tack & Gybe", () => {
    useAppStore.setState({ mode: "simulation" });
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 45 * DEG_TO_RAD,
        trueWindDirRad: 0,
        trueWindSpeedMps: 8,
        sogMps: 4.5,
      }),
    );
    const onToggleSim = vi.fn();

    renderWithI18n(<TactileHelmBar simPanelOpen={false} onToggleSimPanel={onToggleSim} />);

    // Pointer drag to the right steers rudder to starboard (+rad).
    const wheel = screen.getByTestId("tactile-helm-wheel");
    fireEvent.pointerDown(wheel, { clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(wheel, { clientX: 134, pointerId: 1 });
    fireEvent.pointerUp(wheel, { clientX: 134, pointerId: 1 });
    expect(useAppStore.getState().controls.rudderAngleRad).toBeGreaterThan(0.2);

    // Center button zeroes rudder.
    fireEvent.click(screen.getByTestId("btn-helm-center"));
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(0);

    // 1-Click Tack triggers maneuverAssist targeting opposite tack, clicking again cancels.
    fireEvent.click(screen.getByTestId("btn-helm-tack"));
    expect(useAppStore.getState().maneuverAssist?.kind).toBe("tack");
    fireEvent.click(screen.getByTestId("btn-helm-tack"));
    expect(useAppStore.getState().maneuverAssist).toBeNull();

    // 1-Click Gybe triggers maneuverAssist, and steering manually cancels it.
    fireEvent.click(screen.getByTestId("btn-helm-gybe"));
    expect(useAppStore.getState().maneuverAssist?.kind).toBe("gybe");
    fireEvent.click(screen.getByTestId("btn-helm-port"));
    expect(useAppStore.getState().maneuverAssist).toBeNull();
    expect(useAppStore.getState().controls.rudderAngleRad).toBeLessThan(0);

    // Physics Lab button invokes callback.
    fireEvent.click(screen.getByTestId("btn-helm-physics-lab"));
    expect(onToggleSim).toHaveBeenCalledTimes(1);
  });

  it("renders PolarDiagram No-Go Zone sector, legend, and VoyageChartsDrawer gradient area fills", () => {
    const vessel = getVesselProfile("racer-11m");
    const frame = createNeutralTelemetryFrame({
      sogMps: 4.5,
      trueWindSpeedMps: 8,
      trueWindDirRad: 0,
      headingRad: 60 * DEG_TO_RAD,
    });
    const { container } = renderWithI18n(
      <PolarDiagram vessel={vessel} frame={frame} points={[]} />,
    );
    expect(screen.getByTestId("polar-nogo-sector")).toBeTruthy();
    expect(screen.getByTestId("polar-legend")).toBeTruthy();
    expect(container.querySelector("path[data-testid='polar-nogo-sector']")).not.toBeNull();

    // VoyageChartsDrawer includes linearGradient area fills.
    useAppStore.getState().setAnalyticsDrawerOpen(true);
    const charts = renderWithI18n(<VoyageChartsDrawer />);
    expect(charts.container.querySelector("linearGradient")).not.toBeNull();
  });

  it("runs the 30s Auto Showcase Tour across acts and cancels ALL timers cleanly on Escape", () => {
    vi.useFakeTimers();
    renderWithI18n(<HudRoot />);

    // Start 30s Showcase Tour from header CTA.
    fireEvent.click(screen.getByTestId("btn-showcase-tour"));
    expect(useAppStore.getState().showcaseTourActive).toBe(true);
    expect(useAppStore.getState().cameraPreset).toBe("cinematic");
    expect(useAppStore.getState().layers.forceVectors).toBe(true);
    expect(screen.getByTestId("showcase-tour-overlay")).toBeTruthy();
    expect(screen.getByTestId("showcase-tour-overlay").getAttribute("data-tour-act")).toBe("0");

    // Advance 8s -> transitions automatically to Act 2 (Dual-Boat Regatta + Analytics Drawer).
    vi.advanceTimersByTime(8100);
    expect(useAppStore.getState().showcaseTourStep).toBe(1);
    expect(useAppStore.getState().analyticsDrawerOpen).toBe(true);
    expect(useAppStore.getState().comparisonTracks).toHaveLength(1);

    // Pause keeps act frozen even if time advances.
    fireEvent.click(screen.getByTestId("btn-tour-pause"));
    vi.advanceTimersByTime(10000);
    expect(useAppStore.getState().showcaseTourStep).toBe(1);

    // Press Escape -> immediately exits tour and clears ALL timers so later time NEVER hijacks mode!
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().showcaseTourActive).toBe(false);
    expect(screen.queryByTestId("showcase-tour-overlay")).toBeNull();

    useAppStore.getState().setMode("simulation");
    vi.advanceTimersByTime(30000);
    expect(useAppStore.getState().mode).toBe("simulation");
    expect(useAppStore.getState().showcaseTourActive).toBe(false);
  });

  it("uses crisp inline SVG icons (no emoji tofu), non-overlapping left column, and hides VoyageChartsDrawer outside Replay", async () => {
    markOnboardingDismissed();
    useAppStore.setState({
      mode: "replay",
      viewMode: "pro",
      analyticsDrawerOpen: true,
      audioEnabled: false,
      audioPromptDismissed: false,
    });
    renderWithI18n(<HudRoot />);

    // Inline SVG icons replace emoji characters on Showcase CTA and Audio Unlock Invite.
    const tourBtn = screen.getByTestId("btn-showcase-tour");
    const audioBtn = screen.getByTestId("btn-audio-unlock-invite");
    expect(tourBtn.querySelector("svg")).not.toBeNull();
    expect(tourBtn.textContent ?? "").not.toContain("✨");
    expect(audioBtn.querySelector("svg")).not.toBeNull();
    expect(audioBtn.textContent ?? "").not.toContain("🔊");

    // Left column hosts TelemetryHud and AudioUnlockInvite in a single non-overlapping flex column.
    const leftCol = screen.getByTestId("hud-left-column");
    expect(leftCol.contains(screen.getByTestId("hud-panel"))).toBe(true);
    expect(leftCol.contains(screen.getByTestId("audio-unlock-invite"))).toBe(true);

    // VoyageChartsDrawer is lazy-loaded and open in Replay, then hides immediately when leaving Replay.
    expect(await screen.findByTestId("analytics-drawer")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-mode-simulation"));
    expect(useAppStore.getState().mode).toBe("simulation");
    expect(useAppStore.getState().analyticsDrawerOpen).toBe(false);
    expect(screen.queryByTestId("analytics-drawer")).toBeNull();

    // Even if analyticsDrawerOpen is toggled on outside Replay, VoyageChartsDrawer stays hidden.
    useAppStore.getState().setAnalyticsDrawerOpen(true);
    expect(screen.queryByTestId("analytics-drawer")).toBeNull();
  });
});

describe("Layering Fix regressions (D1–D15 & No-Go Story)", () => {
  it("D1: Header uses z-30 above Stage z-10 and Bottom Dock z-20", () => {
    const { container } = renderWithI18n(<HudRoot />);
    const header = container.querySelector("header");
    expect(header).not.toBeNull();
    expect(header!.className).toContain(Z_LAYER.HEADER);

    const bottomDock = screen.getByTestId("bottom-dock");
    expect(bottomDock.className).toContain(Z_LAYER.BOTTOM_DOCK);

    const stage = screen.getByTestId("hud-left-column").parentElement;
    expect(stage).not.toBeNull();
    expect(stage!.className).toContain(Z_LAYER.STAGE);
  });

  it("D2/D3/D4: GlossaryTerm and DerivedBadge portal directly into document.body outside overflow-y-auto panels", () => {
    const derivedDs = makeTestDataset({ derivedSog: true });
    useAppStore.setState({ mode: "replay", viewMode: "pro", activeDataset: derivedDs });

    renderWithI18n(
      <>
        <TelemetryHud />
        <SimControlPanel />
      </>,
    );

    const hudPanel = screen.getByTestId("hud-panel");
    const simPanel = screen.getByTestId("sim-control-panel");
    expect(simPanel.className).toContain("min-h-0");
    fireEvent.click(screen.getByTestId("btn-toggle-sim-panel"));
    expect(simPanel.className).toContain("shrink-0");
    fireEvent.click(screen.getByTestId("btn-toggle-sim-panel"));

    // GlossaryTerm inside TelemetryHud portals to document.body (NOT inside hud-panel).
    const sogTrigger = screen.getByTestId("glossary-trigger-sog");
    fireEvent.focus(sogTrigger);
    const sogPopover = screen.getByTestId("glossary-popover-sog");
    expect(sogPopover.parentElement).toBe(document.body);
    expect(hudPanel.contains(sogPopover)).toBe(false);
    expect(sogPopover.className).toContain(Z_LAYER.PORTAL_POPOVER);
    fireEvent.blur(sogTrigger);

    // DerivedBadge inside TelemetryHud portals to document.body (NOT inside hud-panel).
    const derivedTrigger = screen.getByTestId("badge-derived-sogMps");
    fireEvent.focus(derivedTrigger);
    const derivedTooltip = screen.getByTestId("tooltip-derived-sogMps");
    expect(derivedTooltip.parentElement).toBe(document.body);
    expect(hudPanel.contains(derivedTooltip)).toBe(false);
    expect(derivedTooltip.className).toContain(Z_LAYER.PORTAL_POPOVER);
    fireEvent.blur(derivedTrigger);

    // GlossaryTerm inside SimControlPanel (autopilot & reef) portals to document.body.
    const apTrigger = screen.getByTestId("glossary-trigger-autopilot");
    fireEvent.click(apTrigger);
    const apPopover = screen.getByTestId("glossary-popover-autopilot");
    expect(apPopover.parentElement).toBe(document.body);
    expect(simPanel.contains(apPopover)).toBe(false);
  });

  it("draws harbor obstacles on the chart only when the 3D scene shows them", () => {
    let breakwaters = 0;
    const context = new Proxy({} as Record<string, unknown>, {
      get: (target, key: string) => {
        if (key in target) return target[key];
        if (key === "measureText") return () => ({ width: 10 });
        if (key === "fillRect") {
          return () => {
            if (target.fillStyle === "rgba(100, 116, 139, 0.85)") breakwaters++;
          };
        }
        return () => ({ addColorStop() {} });
      },
    });
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(context as unknown as null);
    try {
      const harbor = getCoursePreset("nearshore-harbor");
      const dataset = makeTestDataset();
      const inHarbor = { ...dataset, meta: { ...dataset.meta, courseId: harbor.id } };
      const drawnFor = (patch: Partial<ReturnType<typeof useAppStore.getState>>) => {
        useAppStore.setState({ tacticalChartOpen: true, activeCourse: harbor, ...patch });
        breakwaters = 0;
        renderWithI18n(<TacticalChart2D />);
        const count = breakwaters;
        cleanup();
        return count;
      };
      expect(drawnFor({ mode: "simulation", activeDataset: dataset })).toBeGreaterThanOrEqual(4);
      expect(drawnFor({ mode: "replay", activeDataset: inHarbor })).toBeGreaterThanOrEqual(4);
      expect(drawnFor({ mode: "replay", activeDataset: dataset })).toBe(0);
      expect(drawnFor({ mode: "live", activeDataset: inHarbor })).toBe(0);
    } finally {
      getContext.mockRestore();
    }
  });

  it("D5/D9: TacticalChart2D locks section width to canvas and auto-collapses Training HUD on expand", () => {
    useAppStore.setState({
      mode: "training",
      tacticalChartOpen: true,
      tacticalChartExpanded: false,
      trainingHudCollapsed: false,
    });
    renderWithI18n(<TacticalChart2D />);

    const panel = screen.getByTestId("tactical-chart-panel");
    const canvas = screen.getByTestId("tactical-chart-canvas");
    expect(panel.className).toContain("w-[310px]");
    expect(canvas.style.width).toBe("308px");

    fireEvent.click(screen.getByTestId("btn-chart-expand"));
    expect(useAppStore.getState().tacticalChartExpanded).toBe(true);
    expect(useAppStore.getState().trainingHudCollapsed).toBe(true);
    expect(panel.className).toContain("w-[432px]");
    expect(canvas.style.width).toBe("430px");
  });

  it("D7: switchMode closes voyageLibraryOpen & trainingPanelOpen and MissionSelectionHall uses <dialog>", () => {
    useAppStore.setState({ mode: "replay", voyageLibraryOpen: true, analyticsDrawerOpen: true });
    switchMode("simulation");
    expect(useAppStore.getState().voyageLibraryOpen).toBe(false);
    expect(useAppStore.getState().analyticsDrawerOpen).toBe(false);

    useAppStore.setState({ mode: "training", trainingPanelOpen: true });
    renderWithI18n(<MissionSelectionHallModal />);
    const hall = screen.getByTestId("training-mission-hall");
    expect(hall.tagName).toBe("DIALOG");

    switchMode("replay");
    expect(useAppStore.getState().trainingPanelOpen).toBe(false);
  });

  it("D10: VoyageChartsDrawer crosshair hover tooltip and PolarDiagram tooltip portal to document.body", () => {
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 60 * DEG_TO_RAD,
        trueWindDirRad: 0,
        trueWindSpeedMps: 8,
        sogMps: 4.5,
      }),
    );
    useAppStore.setState({ mode: "replay", analyticsDrawerOpen: true });
    renderWithI18n(<VoyageChartsDrawer />);

    const drawer = screen.getByTestId("analytics-drawer");
    const sogSvg = screen.getByTestId("series-chart-sog").querySelector("svg")!;
    fireEvent.mouseMove(sogSvg, { clientX: 120, clientY: 16 });
    const chartTip = screen.getByTestId("analytics-hover-tooltip");
    expect(chartTip.parentElement).toBe(document.body);
    expect(drawer.contains(chartTip)).toBe(false);
    fireEvent.mouseLeave(sogSvg);
    expect(screen.queryByTestId("analytics-hover-tooltip")).toBeNull();

    // PolarDiagram hover tooltip also portals to document.body.
    const polarSvg = screen.getByTestId("polar-diagram").querySelector("svg")!;
    vi.spyOn(polarSvg, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 106,
      height: 106,
      right: 106,
      bottom: 106,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.mouseMove(polarSvg, { clientX: 80, clientY: 40 });
    const polarTip = screen.getByTestId("polar-hover-tooltip");
    expect(polarTip.parentElement).toBe(document.body);
    expect(drawer.contains(polarTip)).toBe(false);
  });

  it("D11: Header dropdown menus are strictly mutually exclusive and close on Escape", () => {
    renderWithI18n(<HudRoot />);

    fireEvent.click(screen.getByTestId("btn-demo-packs"));
    expect(screen.getByTestId("demo-packs-menu")).toBeTruthy();
    expect(screen.queryByTestId("header-more-menu")).toBeNull();

    // Opening More menu automatically closes Demo Packs menu.
    fireEvent.click(screen.getByTestId("btn-header-more"));
    expect(screen.getByTestId("header-more-menu")).toBeTruthy();
    expect(screen.queryByTestId("demo-packs-menu")).toBeNull();

    // Pressing Escape closes the open header menu cleanly.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("header-more-menu")).toBeNull();
    expect(screen.queryByTestId("demo-packs-menu")).toBeNull();
  });

  it("D12: Single-layer Escape closes <dialog> without stopping Showcase Tour, and ScorecardModal closes other modals", async () => {
    renderWithI18n(<HudRoot />);

    // Start Showcase Tour, then open ShortcutHelpModal.
    fireEvent.click(screen.getByTestId("btn-showcase-tour"));
    expect(useAppStore.getState().showcaseTourActive).toBe(true);

    fireEvent.keyDown(window, { key: "?" });
    await waitFor(() => {
      expect(screen.getByTestId("shortcut-help-modal")).toBeTruthy();
    });

    // Pressing Escape while dialog is open must NOT cancel showcaseTourActive!
    const dialog = screen.getByTestId("shortcut-help-modal") as HTMLDialogElement;
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().showcaseTourActive).toBe(true);

    // Native dialog cancel/close closes only the modal; a second Escape stops the tour.
    dialog.close();
    await waitFor(() => {
      expect(screen.queryByTestId("shortcut-help-modal")).toBeNull();
    });
    expect(useAppStore.getState().showcaseTourActive).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().showcaseTourActive).toBe(false);

    // Opening ScorecardModal via finishMission closes any open store modal (e.g. settings).
    trainingController.startMission("tack-drill", { useCoachGhost: false });
    useAppStore.getState().setSettingsModalOpen(true);
    expect(useAppStore.getState().settingsModalOpen).toBe(true);
    await trainingController.finishMission();
    expect(useAppStore.getState().scorecardModalOpen).toBe(true);
    expect(useAppStore.getState().settingsModalOpen).toBe(false);
  });

  it("D14: <dialog> drag starting inside and releasing on backdrop does NOT close modal, while backdrop pointerdown+click DOES", () => {
    const onClose = vi.fn();
    renderWithI18n(<ImportModal onClose={onClose} />);

    const dialog = screen.getByTestId("import-modal");
    const innerBtn = screen.getByTestId("btn-load-sample");

    // Drag gesture: pointerdown inside content, click bubbling to dialog backdrop -> must NOT close!
    fireEvent.pointerDown(innerBtn);
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();

    // True backdrop click: pointerdown directly on dialog backdrop + click on dialog backdrop -> closes!
    fireEvent.pointerDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("D15: CollisionNotice renders independently in HudRoot even when layers.hud === false", () => {
    useAppStore.getState().enterSimulation({ mode: "simulation" });
    useAppStore.getState().setLayers({ hud: false });
    const firstMark = useAppStore.getState().activeCourse.marks[0]!;
    collisionChannel.pushFields("buoy", firstMark.id, 2.8, 12, 0, 0);

    renderWithI18n(<HudRoot />);

    expect(screen.queryByTestId("hud-panel")).toBeNull();
    const notice = screen.getByTestId("collision-indicator");
    expect(notice).toBeTruthy();
    expect(notice.textContent).toContain(firstMark.label);
  });

  it("No-Go / low-target LiveStoryBanner renders '—' instead of '0%' when polarEfficiencyPct is null", async () => {
    vi.useFakeTimers();
    await i18next.changeLanguage("zh-CN");
    useAppStore.setState({ mode: "simulation", vesselProfileId: "racer-11m" });
    const racer = getVesselProfile("racer-11m");
    const noGoEdgeDeg = Math.floor(racer.noGoRad * (180 / Math.PI)) - 1;

    // Start close-hauled at 40° so hysteresis keeps pointOfSail = "close-hauled".
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 40 * DEG_TO_RAD,
        trueWindDirRad: 0,
        trueWindSpeedMps: 8,
        sogMps: 3.2,
      }),
    );

    renderWithI18n(<LiveStoryBanner />);

    // Pinch 1° inside no-go zone while maintaining speed -> polarEfficiencyPct === null, polarPct === null!
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: noGoEdgeDeg * DEG_TO_RAD,
        trueWindDirRad: 0,
        trueWindSpeedMps: 8,
        sogMps: 2.0,
      }),
    );
    act(() => {
      vi.advanceTimersByTime(550);
    });

    const banner = screen.getByTestId("live-story-banner");
    expect(banner.getAttribute("data-point-of-sail")).toBe("close-hauled");
    expect(banner.textContent).toContain("极速效能 —");
    expect(banner.textContent).not.toContain("0%");
  });
});

describe("i18n overhaul DOM regressions (punctuation, grades, autoName, units, modals)", () => {
  it("isolates GlossaryTerm colon punctuation (: in en without ：, ： in zh-CN)", async () => {
    await i18next.changeLanguage("en");
    renderWithI18n(<GlossaryTerm term="sog" />);

    const trigger = screen.getByTestId("glossary-trigger-sog");
    fireEvent.focus(trigger);
    const enPopover = screen.getByTestId("glossary-popover-sog");
    expect(enPopover.textContent).toContain("What it is: ");
    expect(enPopover.textContent).toContain("How to read it: ");
    expect(enPopover.textContent).not.toContain("：");

    await act(async () => {
      await i18next.changeLanguage("zh-CN");
    });
    const zhPopover = screen.getByTestId("glossary-popover-sog");
    expect(zhPopover.textContent).toContain("这是什么：");
    expect(zhPopover.textContent).toContain("怎么看：");
  });

  it("renders ScorecardModal incomplete grade as 未完赛 in zh-CN and Incomplete in en", async () => {
    trainingController.startMission("tack-drill", { useCoachGhost: false });
    await trainingController.finishMission();

    await i18next.changeLanguage("zh-CN");
    renderWithI18n(<ScorecardModal />);
    expect(screen.getByTestId("scorecard-grade").textContent).toBe("未完赛");
    expect(screen.getByTestId("scorecard-grade").textContent).not.toContain("Incomplete");

    await act(async () => {
      await i18next.changeLanguage("en");
    });
    expect(screen.getByTestId("scorecard-grade").textContent).toBe("Incomplete");
  });

  it("dynamically localizes autoName voyages in VoyageLibraryDrawer and preserves manual renames across locale switches", async () => {
    const base = makeTestDataset({ id: "rec-auto-1" });
    const recordedAuto: TelemetryDataset = {
      ...base,
      meta: {
        ...base.meta,
        id: "rec-auto-1",
        name: "仿真录制 12:34:56",
        source: "recorded",
        autoName: { kind: "recorded", stamp: "12:34:56" },
      },
    };
    const missionAuto: TelemetryDataset = {
      ...base,
      meta: {
        ...base.meta,
        id: "mission-auto-1",
        name: "迎风抢风换舷专练 12:35:00",
        source: "recorded",
        autoName: { kind: "mission", missionId: "tack-drill", stamp: "12:35:00" },
      },
    };

    useAppStore.getState().registerDataset(recordedAuto);
    useAppStore.getState().registerDataset(missionAuto);
    useAppStore.getState().setVoyageLibraryOpen(true);

    await act(async () => {
      setAppLocale("zh-CN");
    });
    renderWithI18n(<VoyageLibraryDrawer />);

    expect(screen.getByTestId("voyage-item-rec-auto-1").textContent).toContain("仿真录制 12:34:56");
    expect(screen.getByTestId("voyage-item-mission-auto-1").textContent).toContain(
      "迎风抢风换舷专练 12:35:00",
    );

    // Switching locale to English immediately re-translates both auto-named voyages.
    await act(async () => {
      setAppLocale("en");
    });
    expect(screen.getByTestId("voyage-item-rec-auto-1").textContent).toContain(
      "Recorded simulation 12:34:56",
    );
    expect(screen.getByTestId("voyage-item-mission-auto-1").textContent).toContain(
      "Upwind Tack Drill 12:35:00",
    );

    // No-op Enter in switched locale (without changing draft text) MUST preserve autoName!
    fireEvent.click(screen.getByTestId("btn-voyage-rename-mission-auto-1"));
    const missionInput = screen.getByTestId("input-rename-mission-auto-1") as HTMLInputElement;
    expect(missionInput.value).toBe("Upwind Tack Drill 12:35:00");
    fireEvent.submit(missionInput.closest("form")!);

    expect(
      useAppStore.getState().datasetRegistry.find((d) => d.meta.id === "mission-auto-1")?.meta
        .autoName,
    ).toEqual({ kind: "mission", missionId: "tack-drill", stamp: "12:35:00" });

    // Manually renaming clears autoName and freezes the custom label across locale switches.
    fireEvent.click(screen.getByTestId("btn-voyage-rename-rec-auto-1"));
    const renameInput = screen.getByTestId("input-rename-rec-auto-1") as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: "Qingdao Morning Practice" } });
    fireEvent.submit(renameInput.closest("form")!);

    await waitFor(() => {
      expect(screen.getByTestId("voyage-item-rec-auto-1").textContent).toContain(
        "Qingdao Morning Practice",
      );
    });

    await act(async () => {
      setAppLocale("zh-CN");
    });
    expect(screen.getByTestId("voyage-item-rec-auto-1").textContent).toContain(
      "Qingdao Morning Practice",
    );
    // The untouched mission voyage (even after no-op Enter in English) still follows locale!
    expect(screen.getByTestId("voyage-item-mission-auto-1").textContent).toContain(
      "迎风抢风换舷专练 12:35:00",
    );
  });

  it("formats TrainingMissionPanel coaching cue values for harbor-slow-approach and boundary-warning across speedUnits and locales", async () => {
    trainingController.startMission("harbor-approach", { useCoachGhost: false });
    useAppStore.getState().setSpeedUnit("knots");
    // Harbor boundary radius = 280m centered at (0,0): z=262 triggers boundary-warning (18m)
    // and z>5 with sogMps=5.0 triggers harbor-slow-approach (5.0 m/s = 9.7 kn / 18.0 km/h).
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        timestampSec: 12,
        x: 0,
        z: 262,
        sogMps: 5.0,
        headingRad: Math.PI,
      }),
    );
    trainingController.tickMission();

    await i18next.changeLanguage("zh-CN");
    renderWithI18n(<TrainingMissionHud />);

    expect(screen.getByTestId("coaching-cue-boundary-warning").textContent).toContain("18 米");
    expect(screen.getByTestId("coaching-cue-harbor-slow-approach").textContent).toContain("9.7 节");

    await act(async () => {
      await i18next.changeLanguage("en");
    });
    expect(screen.getByTestId("coaching-cue-boundary-warning").textContent).toContain("18 m");
    expect(screen.getByTestId("coaching-cue-harbor-slow-approach").textContent).toContain("9.7 kn");

    act(() => {
      useAppStore.getState().setSpeedUnit("mps");
    });
    expect(screen.getByTestId("coaching-cue-harbor-slow-approach").textContent).toContain(
      "5.0 m/s",
    );

    act(() => {
      useAppStore.getState().setSpeedUnit("kmh");
    });
    expect(screen.getByTestId("coaching-cue-harbor-slow-approach").textContent).toContain(
      "18.0 km/h",
    );
  });

  it("formats LiveStoryBanner speed values according to speedUnit and active locale", async () => {
    useAppStore.setState({ mode: "simulation", speedUnit: "knots" });
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 90 * DEG_TO_RAD,
        trueWindDirRad: 0,
        trueWindSpeedMps: 8.0,
        sogMps: 4.5,
      }),
    );

    await i18next.changeLanguage("zh-CN");
    renderWithI18n(<LiveStoryBanner />);
    expect(screen.getByTestId("live-story-banner").textContent).toContain("节");

    await act(async () => {
      await i18next.changeLanguage("en");
    });
    expect(screen.getByTestId("live-story-banner").textContent).toContain("kn");

    act(() => {
      useAppStore.getState().setSpeedUnit("mps");
    });
    expect(screen.getByTestId("live-story-banner").textContent).toContain("m/s");

    act(() => {
      useAppStore.getState().setSpeedUnit("kmh");
    });
    expect(screen.getByTestId("live-story-banner").textContent).toContain("km/h");
  });

  it("localizes ShortcutHelpModal Space keycaps as 空格 in zh-CN and Space in en", async () => {
    useAppStore.getState().setShortcutHelpOpen(true);

    await i18next.changeLanguage("zh-CN");
    renderWithI18n(<ShortcutHelpModal />);
    const zhModal = screen.getByTestId("shortcut-help-modal");
    expect(zhModal.textContent).toContain("空格");
    expect(zhModal.textContent).not.toContain("Space");

    await act(async () => {
      await i18next.changeLanguage("en");
    });
    const enModal = screen.getByTestId("shortcut-help-modal");
    expect(enModal.textContent).toContain("Space");
    expect(enModal.textContent).not.toContain("空格");
  });

  it("opens Showcase Layers popover, obeys single-layer Escape during Showcase Tour, and resets cleanly across Showcase -> Pro -> Showcase", () => {
    markOnboardingDismissed();
    useAppStore.getState().setViewMode("showcase");
    renderWithI18n(<HudRoot />);

    // Open layers popover in Showcase mode
    const trigger = screen.getByTestId("btn-layers-popover");
    fireEvent.click(trigger);
    expect(screen.getByTestId("layers-popover")).toBeDefined();
    expect(screen.getByTestId("btn-toggle-airflow")).toBeDefined();

    // Start 30s Showcase Tour while popover is open -> first Escape closes ONLY the popover, NOT the tour!
    act(() => {
      showcaseTourController.start();
    });
    expect(useAppStore.getState().showcaseTourActive).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("layers-popover")).toBeNull();
    expect(useAppStore.getState().showcaseTourActive).toBe(true);

    // Second Escape stops the Showcase Tour.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().showcaseTourActive).toBe(false);

    // Re-open popover, switch viewMode showcase -> pro -> showcase: popover must stay closed (no stale leak).
    fireEvent.click(screen.getByTestId("btn-layers-popover"));
    expect(screen.getByTestId("layers-popover")).toBeDefined();
    act(() => {
      useAppStore.getState().setViewMode("pro");
    });
    expect(screen.queryByTestId("layers-popover")).toBeNull();
    expect(screen.getByTestId("btn-toggle-airflow")).toBeDefined();
    act(() => {
      useAppStore.getState().setViewMode("showcase");
    });
    expect(screen.queryByTestId("layers-popover")).toBeNull();

    // Passive hover tooltips (ViewportPopover without onClose) must NEVER block Escape from stopping Showcase Tour.
    renderWithI18n(
      <ViewportPopover
        open
        interactive={false}
        role="tooltip"
        data-testid="passive-hover-tooltip"
        virtualRect={{ left: 120, top: 120, width: 20, height: 20 }}
      >
        <span>hover</span>
      </ViewportPopover>,
    );
    expect(screen.getByTestId("passive-hover-tooltip")).toBeDefined();
    act(() => {
      showcaseTourController.start();
    });
    expect(useAppStore.getState().showcaseTourActive).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().showcaseTourActive).toBe(false);
  });

  it("renders localized LiveConnectModal error messages from liveStats.lastErrorDetail", async () => {
    useAppStore.getState().setLiveStats({
      lastError: 'Unsupported WebSocket scheme "http:" (expected ws:// or wss://).',
      lastErrorDetail: {
        code: "unsupported-scheme",
        params: { scheme: "http:" },
      },
    });

    await i18next.changeLanguage("zh-CN");
    renderWithI18n(<LiveConnectModal onClose={vi.fn()} />);
    const zhBanner = screen.getByTestId("live-error-banner");
    expect(zhBanner.textContent).toContain("不支持的 WebSocket 协议");
    expect(zhBanner.textContent).toContain("http:");

    await act(async () => {
      await i18next.changeLanguage("en");
    });
    const enBanner = screen.getByTestId("live-error-banner");
    expect(enBanner.textContent).toContain('Unsupported WebSocket scheme "http:"');
  });

  it("displays non-blocking SceneLoadingPill until sceneReady becomes true and lazily mounts all split modals/drawers", async () => {
    markOnboardingDismissed();
    useAppStore.getState().setSceneReady(false);
    renderWithI18n(<HudRoot />);

    // SceneLoadingPill renders inside floating-status-stack while sceneReady === false.
    const pill = screen.getByTestId("scene-loading-pill");
    expect(screen.getByTestId("floating-status-stack").contains(pill)).toBe(true);

    act(() => {
      useAppStore.getState().setSceneReady(true);
    });
    expect(screen.queryByTestId("scene-loading-pill")).toBeNull();

    // Reappears on WebGL context recovery reset.
    act(() => {
      useAppStore.getState().setSceneReady(false);
    });
    expect(screen.getByTestId("scene-loading-pill")).toBeTruthy();
    act(() => {
      useAppStore.getState().setSceneReady(true);
    });

    // Lazy ImportModal + VoyageLibraryDrawer + VoyageChartsDrawer
    fireEvent.click(screen.getByTestId("btn-header-more"));
    fireEvent.click(screen.getByTestId("btn-open-import"));
    expect(await screen.findByTestId("import-modal")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-import-close"));
    expect(screen.queryByTestId("import-modal")).toBeNull();

    fireEvent.click(screen.getByTestId("btn-toggle-voyages"));
    expect(await screen.findByTestId("voyage-library-drawer")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-toggle-analytics"));
    expect(await screen.findByTestId("analytics-drawer")).toBeTruthy();

    // Lazy CourseEditorModal + SimControlPanel in Simulation mode
    fireEvent.click(screen.getByTestId("btn-mode-simulation"));
    expect(await screen.findByTestId("sim-control-panel")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-open-courses"));
    expect(await screen.findByTestId("course-editor-modal")).toBeTruthy();
    act(() => {
      useAppStore.getState().setCourseEditorOpen(false);
    });

    // Lazy LiveConnectModal in Live mode
    fireEvent.click(screen.getByTestId("btn-mode-live"));
    fireEvent.click(screen.getByTestId("btn-open-live-connect"));
    expect(await screen.findByTestId("live-connect-modal")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-live-modal-close"));

    // Lazy MissionSelectionHallModal + ScorecardModal in Training mode
    fireEvent.click(screen.getByTestId("btn-mode-training"));
    expect(await screen.findByTestId("training-mission-hall")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-start-mission-tack-drill"));
    expect(await screen.findByTestId("training-mission-hud")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-finish-mission"));
    expect(await screen.findByTestId("scorecard-modal")).toBeTruthy();
  });

  it("cancels pending TacticalChart2D SeaMap tile callbacks and clears tile cache on unmount without React warnings", () => {
    const createdImages: {
      src: string;
      crossOrigin: string;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }[] = [];
    const savedOnLoads: (() => void)[] = [];
    const savedOnErrors: (() => void)[] = [];

    class FakeImage {
      src = "";
      crossOrigin = "";
      private _onload: (() => void) | null = null;
      private _onerror: (() => void) | null = null;
      constructor() {
        createdImages.push(this);
      }
      get onload() {
        return this._onload;
      }
      set onload(fn: (() => void) | null) {
        this._onload = fn;
        if (fn) savedOnLoads.push(fn);
      }
      get onerror() {
        return this._onerror;
      }
      set onerror(fn: (() => void) | null) {
        this._onerror = fn;
        if (fn) savedOnErrors.push(fn);
      }
    }

    const noop = () => {};
    const fakeCtx = {
      setTransform: noop,
      fillRect: noop,
      save: noop,
      restore: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      stroke: noop,
      fill: noop,
      arc: noop,
      closePath: noop,
      setLineDash: noop,
      translate: noop,
      rotate: noop,
      quadraticCurveTo: noop,
      fillText: noop,
      drawImage: noop,
      measureText: () => ({ width: 20 }),
    };

    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(fakeCtx as unknown as CanvasRenderingContext2D);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const originalImage = globalThis.Image;
    vi.stubGlobal("Image", FakeImage);

    try {
      const ds = makeTestDataset({ id: "geo-track" });
      useAppStore.getState().setActiveDataset({
        ...ds,
        meta: { ...ds.meta, originGeo: { latDeg: 37.8, lonDeg: -122.4 } },
      });
      useAppStore.setState({ tacticalChartOpen: true, chartTileOverlayEnabled: true });

      const { unmount } = renderWithI18n(<TacticalChart2D />);
      expect(createdImages.length).toBeGreaterThan(0);
      expect(savedOnLoads.length).toBeGreaterThan(0);
      expect(savedOnErrors.length).toBeGreaterThan(0);

      unmount();

      // Unmount must detach all tile callbacks so cached Image instances are cleanly released
      for (const img of createdImages) {
        expect(img.onload).toBeNull();
        expect(img.onerror).toBeNull();
      }

      // Even if a pre-captured callback fires late after unmount, cancellation guard prevents state updates/warnings
      expect(() => {
        for (const cb of savedOnLoads) cb();
        for (const cb of savedOnErrors) cb();
      }).not.toThrow();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal("Image", originalImage);
      getContextSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });
});
