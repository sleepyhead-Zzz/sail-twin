import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_AUTOPILOT_STATE,
  DEFAULT_CURRENT_PARAMS,
  DEFAULT_LIVE_CONNECTION_CONFIG,
  DEFAULT_LIVE_STREAM_STATS,
  DEFAULT_PLAYBACK_STATE,
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_VARIATION,
  createNeutralTelemetryFrame,
  type DatasetSourceKind,
  type TelemetryDataset,
} from "@/contracts";
import { makeTestDataset, makeTestScorecard } from "@/testHelpers/telemetryFixtures";
import { forceChannel } from "../forceChannel";
import { liveBuffer } from "../liveBuffer";
import { telemetryChannel } from "../telemetryChannel";
import { useAppStore } from "../useAppStore";

function dataset(
  source: DatasetSourceKind,
  durationSec: number,
  id: string = source,
): TelemetryDataset {
  return makeTestDataset({ id, name: id, source, durationSec, provenance: "derived" });
}

const { getState } = useAppStore;

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  telemetryChannel.reset();
  forceChannel.clear();
});

describe("useAppStore", () => {
  it("selects the original metadata and keeps the builtin available across imports and clears", () => {
    const builtin = dataset("builtin", 60);
    getState().setActiveDataset(builtin);
    expect(getState().activeDataset).toBe(builtin);
    expect(getState().activeDatasetMeta).toBe(builtin.meta);
    expect(getState().activeDatasetId).toBe(builtin.meta.id);
    expect(getState().activeDatasetMeta?.frameCount).toBe(2);
    expect(getState().playback.durationSec).toBe(60);
    expect(getState().builtinDataset).toBe(builtin);

    const imported = dataset("imported-csv", 12);
    getState().setActiveDataset(imported);
    expect(getState().activeDatasetMeta).toBe(imported.meta);
    expect(getState().activeDatasetId).toBe(imported.meta.id);
    expect(getState().playback.durationSec).toBe(12);
    expect(getState().builtinDataset).toBe(builtin);
    expect(getState().datasetRegistry.map((d) => d.meta.id)).toEqual(["builtin", "imported-csv"]);

    getState().setActiveDataset(null);
    expect(getState().activeDataset).toBeNull();
    expect(getState().activeDatasetMeta).toBeNull();
    expect(getState().activeDatasetId).toBeNull();
    expect(getState().playback.durationSec).toBe(0);
    expect(getState().builtinDataset).toBe(builtin);
  });

  it("preserves an imported CSV or JSON dataset across Replay -> Simulation -> Replay when no new recording is made", () => {
    const builtin = dataset("builtin", 60);
    const importedCsv = dataset("imported-csv", 18, "voyage-csv-1");
    getState().setActiveDataset(builtin);
    getState().setActiveDataset(importedCsv);
    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ x: 10 }));

    getState().setMode("simulation");
    expect(getState().mode).toBe("simulation");

    getState().setPlayback({ timeSec: 3, speed: 4, isPlaying: true });
    getState().setMode("replay");
    expect(getState().mode).toBe("replay");
    expect(getState().activeDataset).toBe(importedCsv);
    expect(getState().activeDatasetMeta?.source).toBe("imported-csv");
    expect(getState().activeDatasetId).toBe("voyage-csv-1");
    expect(getState().playback).toEqual({
      ...DEFAULT_PLAYBACK_STATE,
      durationSec: 18,
    });
    expect(getState().isRecording).toBe(false);
    expect(getState().handoffPose).toBeNull();
  });

  it("supports datasetRegistry selection and removal across builtin, imported and recorded entries", () => {
    const builtin = dataset("builtin", 60, "builtin-1");
    const imported = dataset("imported-json", 22, "import-1");
    const recorded = dataset("recorded", 14, "rec-1");
    getState().setActiveDataset(builtin);
    getState().registerDataset(imported);
    getState().registerDataset(recorded);

    expect(getState().datasetRegistry.map((d) => d.meta.id)).toEqual([
      "builtin-1",
      "import-1",
      "rec-1",
    ]);
    expect(getState().selectDataset("missing")).toBe(false);
    expect(getState().selectDataset("import-1")).toBe(true);
    expect(getState().activeDataset).toBe(imported);
    expect(getState().activeDatasetId).toBe("import-1");

    // Switching to sim and back keeps the explicitly selected import-1 even though rec-1 exists.
    getState().setMode("simulation");
    getState().setMode("replay");
    expect(getState().activeDataset).toBe(imported);

    // Removing the active dataset falls back cleanly to remaining datasets.
    getState().removeDataset("import-1");
    expect(getState().datasetRegistry.map((d) => d.meta.id)).toEqual(["builtin-1", "rec-1"]);
    expect(getState().activeDataset).toBe(recorded);

    // Clearing recordedDataset while it is active falls back cleanly instead of leaving a dangling activeDatasetId.
    getState().setRecordedDataset(null);
    expect(getState().recordedDataset).toBeNull();
    expect(getState().datasetRegistry.map((d) => d.meta.id)).toEqual(["builtin-1"]);
    expect(getState().activeDataset).toBe(builtin);
    expect(getState().activeDatasetId).toBe("builtin-1");
    expect(getState().activeDatasetMeta).toBe(builtin.meta);
  });

  it("falls back to first remaining dataset or null when clearing an active recordedDataset without a builtin", () => {
    const imported = dataset("imported-csv", 15, "imp-only");
    const recorded = dataset("recorded", 10, "rec-only");
    getState().setActiveDataset(imported);
    getState().setActiveDataset(recorded);
    expect(getState().activeDatasetId).toBe("rec-only");

    getState().setRecordedDataset(null);
    expect(getState().activeDataset).toBe(imported);
    expect(getState().activeDatasetId).toBe("imp-only");

    getState().removeDataset("imp-only");
    getState().setActiveDataset(recorded);
    getState().setRecordedDataset(null);
    expect(getState().activeDataset).toBeNull();
    expect(getState().activeDatasetId).toBeNull();
    expect(getState().activeDatasetMeta).toBeNull();
  });

  it("pauses without a handoff when no frames have been published", () => {
    getState().setPlayback({ isPlaying: true, speed: 2, timeSec: 4 });
    const { playback } = getState();
    getState().setMode("simulation");
    expect(getState().mode).toBe("simulation");
    expect(getState().playback).toEqual({ ...playback, isPlaying: false });
    expect(getState().handoffPose).toBeNull();
  });

  it("pauses and snapshots pose and wind independently of subsequent frames", () => {
    const pose = {
      x: 1,
      y: 2,
      z: 3,
      headingRad: 0.4,
      pitchRad: -0.5,
      rollRad: 0.6,
      vx: 7,
      vy: 8,
      vz: 9,
    };
    const wind = { trueWindSpeedMps: 4, trueWindDirRad: 2 };
    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ ...pose, ...wind }));
    getState().setPlayback({ isPlaying: true });
    getState().setMode("simulation");
    telemetryChannel.publishFrame(createNeutralTelemetryFrame());
    expect(getState().playback.isPlaying).toBe(false);
    expect(getState().handoffPose).toEqual(pose);
    expect(getState().wind).toEqual(wind);
    getState().setPlayback({ isPlaying: true });
    getState().setMode("simulation");
    expect(getState().playback.isPlaying).toBe(false);
    expect(getState().handoffPose).toEqual(pose);
  });

  it("enters simulation or training atomically with caller-supplied coupled seaState and pose", () => {
    const handoffPose = {
      x: 20,
      y: 0.3,
      z: -45,
      headingRad: 1.1,
      pitchRad: 0.04,
      rollRad: -0.15,
      vx: 2.2,
      vy: 0,
      vz: -1.8,
      angularVelocityWorld: { x: 0, y: -0.05, z: 0 },
      rudderAngleRad: 0.12,
    };
    const wind = { trueWindSpeedMps: 11.5, trueWindDirRad: 2.3 };
    const seaState = { waveHeightM: 2.05, wavePeriodSec: 6.7, waveDirRad: 2.3 };

    getState().setPlayback({ isPlaying: true });
    getState().enterSimulation({ handoffPose, wind, seaState });
    expect(getState().mode).toBe("simulation");
    expect(getState().playback.isPlaying).toBe(false);
    expect(getState().handoffPose).toEqual(handoffPose);
    expect(getState().wind).toEqual(wind);
    expect(getState().seaState).toEqual(seaState);

    getState().enterSimulation({ mode: "training", handoffPose: null });
    expect(getState().mode).toBe("training");
    expect(getState().handoffPose).toBeNull();
  });

  it("selects a new recording even when already in replay", () => {
    getState().setActiveDataset(dataset("builtin", 60));
    const recorded = dataset("recorded", 24);
    getState().setRecordedDataset(recorded);
    getState().setMode("replay");
    expect(getState().activeDataset).toBe(recorded);
    expect(getState().activeDatasetMeta).toBe(recorded.meta);
    expect(getState().playback.durationSec).toBe(24);
  });

  it("switches to a newly recorded take on returning to replay, and falls back to builtin when active was cleared", () => {
    const builtin = dataset("builtin", 60);
    const recorded = dataset("recorded", 24);
    getState().setActiveDataset(builtin);
    getState().setActiveDataset(dataset("imported-json", 8));
    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ x: 1 }));
    getState().setMode("simulation");
    getState().setRecording(true);
    getState().setRecordedDataset(recorded);
    getState().setPlayback({ timeSec: 3, speed: 4, isPlaying: true });
    getState().setMode("replay");
    expect(getState().mode).toBe("replay");
    expect(getState().activeDataset).toBe(recorded);
    expect(getState().activeDatasetMeta).toBe(recorded.meta);
    expect(getState().playback).toEqual({
      ...DEFAULT_PLAYBACK_STATE,
      durationSec: recorded.meta.durationSec,
    });
    expect(getState().isRecording).toBe(false);
    expect(getState().handoffPose).toBeNull();

    // Clearing activeDataset and recordedDataset falls back to builtin on replay entry.
    getState().setActiveDataset(null);
    getState().setRecordedDataset(null);
    getState().setMode("replay");
    expect(getState().activeDataset).toBe(builtin);
  });

  it("clears the handoff and increments the version for every reset", () => {
    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ x: 5 }));
    getState().setMode("simulation");
    expect(getState().handoffPose?.x).toBe(5);
    const { simResetVersion } = getState();
    getState().requestSimReset();
    expect(getState().handoffPose).toBeNull();
    expect(getState().simResetVersion).toBe(simResetVersion + 1);
    getState().requestSimReset();
    expect(getState().simResetVersion).toBe(simResetVersion + 2);
  });

  it("manages vesselProfileId, reefLevel, windVariation, current, weatherPreset, graphicsQuality, physicsEngineStatus, and live mode", () => {
    expect(getState().vesselProfileId).toBe("racer-11m");
    expect(getState().reefLevel).toBe(0);
    expect(getState().windVariation).toEqual(DEFAULT_WIND_VARIATION);
    expect(getState().current).toEqual(DEFAULT_CURRENT_PARAMS);
    expect(getState().weatherPreset).toBe("golden");
    expect(getState().graphicsQuality).toBe("high");
    expect(getState().physicsEngineStatus).toBe("idle");

    getState().setVesselProfileId("trainer-7m");
    getState().setReefLevel(2);
    getState().setWindVariation({ gustAmplitudeMps: 3.5, shiftAmplitudeRad: 0.15 });
    getState().setCurrent({ speedMps: 0.8, setDirRad: Math.PI / 2 });
    getState().setWeatherPreset("squall");
    getState().setGraphicsQuality("medium");
    getState().setPhysicsEngineStatus("ready");
    getState().setMode("live");

    expect(getState().vesselProfileId).toBe("trainer-7m");
    expect(getState().reefLevel).toBe(2);
    expect(getState().windVariation).toMatchObject({
      gustAmplitudeMps: 3.5,
      shiftAmplitudeRad: 0.15,
    });
    expect(getState().current).toEqual({ speedMps: 0.8, setDirRad: Math.PI / 2 });
    expect(getState().weatherPreset).toBe("squall");
    expect(getState().graphicsQuality).toBe("medium");
    expect(getState().physicsEngineStatus).toBe("ready");
    expect(getState().mode).toBe("live");
  });

  it("manages windWaveCoupled, audioEnabled, cockpit preset, and resets autopilot on replay/reset", () => {
    expect(getState().windWaveCoupled).toBe(true);
    expect(getState().audioEnabled).toBe(false);
    expect(getState().autopilot).toEqual(DEFAULT_AUTOPILOT_STATE);

    getState().setWindWaveCoupled(false);
    getState().setAudioEnabled(true);
    getState().setCameraPreset("cockpit");
    getState().setAutopilot({ mode: "heading", targetRad: 1.25 });
    expect(getState().windWaveCoupled).toBe(false);
    expect(getState().audioEnabled).toBe(true);
    expect(getState().cameraPreset).toBe("cockpit");
    expect(getState().autopilot).toEqual({ mode: "heading", targetRad: 1.25 });

    getState().setAutopilot({ targetRad: 1.4 });
    expect(getState().autopilot).toEqual({ mode: "heading", targetRad: 1.4 });

    getState().setMode("simulation");
    getState().setAutopilot({ mode: "awa", targetRad: -0.9 });
    getState().requestSimReset();
    expect(getState().autopilot).toEqual(DEFAULT_AUTOPILOT_STATE);

    getState().setAutopilot({ mode: "heading", targetRad: 2.1 });
    getState().setMode("replay");
    expect(getState().autopilot).toEqual(DEFAULT_AUTOPILOT_STATE);
  });

  it("manages M2 playback loop/seekGeneration, live state, voyage library rename/upsert, and workbench panel toggles", () => {
    const builtin = dataset("builtin", 60, "b1");
    getState().setActiveDataset(builtin);

    expect(getState().playback.loop).toBe(true);
    expect(getState().playback.seekGeneration).toBe(0);
    getState().setPlaybackLoop(false);
    expect(getState().playback.loop).toBe(false);

    // Explicit seek increments seekGeneration even when seeking to the same timestamp.
    getState().seekPlayback(15);
    expect(getState().playback.timeSec).toBe(15);
    expect(getState().playback.seekGeneration).toBe(1);
    getState().seekPlayback(15);
    expect(getState().playback.timeSec).toBe(15);
    expect(getState().playback.seekGeneration).toBe(2);
    // Out-of-bounds seeks clamp to [0, durationSec].
    getState().seekPlayback(999);
    expect(getState().playback.timeSec).toBe(60);
    getState().seekPlayback(-5);
    expect(getState().playback.timeSec).toBe(0);

    // Live session config, status, stats, and resetLiveSession.
    expect(getState().liveStatus).toBe("disconnected");
    expect(getState().liveConfig).toEqual(DEFAULT_LIVE_CONNECTION_CONFIG);
    expect(getState().liveStats).toEqual(DEFAULT_LIVE_STREAM_STATS);
    getState().setLiveConfig({ protocol: "signalk", url: "ws://example.test/sk" });
    getState().setLiveStatus("connected");
    getState().setLiveStats({ rxHz: 5, frameCount: 25 });
    liveBuffer.push(createNeutralTelemetryFrame({ timestampSec: 1 }), 1);
    expect(liveBuffer.size).toBe(1);
    getState().resetLiveSession();
    expect(getState().liveStatus).toBe("disconnected");
    expect(getState().liveStats).toEqual(DEFAULT_LIVE_STREAM_STATS);
    expect(liveBuffer.size).toBe(0);

    // Persisted upsert and rename.
    const saved = dataset("imported-gpx", 40, "gpx-1");
    getState().upsertPersistedDataset(saved);
    expect(getState().datasetRegistry.map((d) => d.meta.id)).toEqual(["b1", "gpx-1"]);
    expect(getState().activeDatasetId).toBe("b1");
    expect(getState().renameDataset("missing", "X")).toBe(false);
    expect(getState().renameDataset("gpx-1", "   ")).toBe(false);
    expect(getState().renameDataset("gpx-1", "Coastal Trial")).toBe(true);
    expect(getState().datasetRegistry.find((d) => d.meta.id === "gpx-1")?.meta.name).toBe(
      "Coastal Trial",
    );
    expect(getState().renameDataset("b1", "Renamed Builtin")).toBe(true);
    expect(getState().activeDatasetMeta?.name).toBe("Renamed Builtin");

    // Workbench panel toggles.
    expect(getState().tacticalChartOpen).toBe(false);
    expect(getState().tacticalChartExpanded).toBe(false);
    expect(getState().analyticsDrawerOpen).toBe(false);
    expect(getState().voyageLibraryOpen).toBe(false);
    expect(getState().chartTileOverlayEnabled).toBe(false);
    getState().setTacticalChartOpen(true);
    getState().setTacticalChartExpanded(true);
    getState().setAnalyticsDrawerOpen(true);
    getState().setVoyageLibraryOpen(true);
    getState().setChartTileOverlayEnabled(true);
    expect(getState()).toMatchObject({
      tacticalChartOpen: true,
      tacticalChartExpanded: true,
      analyticsDrawerOpen: true,
      voyageLibraryOpen: true,
      chartTileOverlayEnabled: true,
    });
  });

  it("manages M3 training missions, scorecards, custom courses, ghost/comparison tracks (capped at 6), and modal toggles", () => {
    const customCourse = {
      id: "custom-bay",
      name: "Custom Bay",
      presetId: "custom" as const,
      marks: [],
      obstacles: [],
    };
    getState().saveCustomCourse(customCourse);
    expect(getState().customCourses).toEqual([customCourse]);
    getState().setActiveCourse(customCourse);
    getState().deleteCustomCourse("custom-bay");
    expect(getState().customCourses).toEqual([]);
    expect(getState().activeCourse.id).toBe("open-water-default");

    getState().setActiveMission("windward-leeward");
    getState().setMissionStatus("running");
    expect(getState().activeMissionId).toBe("windward-leeward");
    expect(getState().missionStatus).toBe("running");

    const card = makeTestScorecard({
      id: "card-1",
      missionId: "windward-leeward",
      durationSec: 120,
      distanceM: 500,
      totalScore: 91.5,
      grade: "S",
      meanPolarEfficiencyPct: 92,
    });
    getState().setActiveScorecard(card);
    getState().addScorecardHistory(card);
    expect(getState().activeScorecard).toEqual(card);
    expect(getState().scorecardHistory).toHaveLength(1);

    // Comparison tracks auto-assign unique colors and cap strictly at 6.
    for (let i = 0; i < 8; i++) {
      getState().toggleComparisonTrack({
        datasetId: `ds-${i}`,
        label: `Track ${i}`,
        alignment: "timestamp",
        isGhost: i === 0,
      });
    }
    expect(getState().comparisonTracks).toHaveLength(6);
    expect(new Set(getState().comparisonTracks.map((t) => t.color)).size).toBe(6);

    // Toggling an existing track removes it.
    getState().toggleComparisonTrack({
      datasetId: "ds-0",
      label: "Track 0",
      alignment: "timestamp",
      isGhost: true,
    });
    expect(getState().comparisonTracks).toHaveLength(5);

    // Removing a dataset cleans up comparisonTracks and ghostDatasetId.
    const ds1 = dataset("imported-csv", 20, "ds-1");
    getState().registerDataset(ds1);
    getState().setGhostDatasetId("ds-1");
    getState().removeDataset("ds-1");
    expect(getState().ghostDatasetId).toBeNull();
    expect(getState().comparisonTracks.some((t) => t.datasetId === "ds-1")).toBe(false);

    // M3 modal toggles (mutually exclusive) & layer visibility defaults.
    expect(getState().layers.laylines).toBe(false);
    expect(getState().layers.courseOverlay).toBe(true);
    getState().setCourseEditorOpen(true);
    expect(getState()).toMatchObject({
      courseEditorOpen: true,
      trainingPanelOpen: false,
      scorecardModalOpen: false,
    });
    getState().setTrainingPanelOpen(true);
    expect(getState()).toMatchObject({
      courseEditorOpen: false,
      trainingPanelOpen: true,
      scorecardModalOpen: false,
    });
    getState().setScorecardModalOpen(true);
    expect(getState()).toMatchObject({
      courseEditorOpen: false,
      trainingPanelOpen: false,
      scorecardModalOpen: true,
    });
  });

  it("protects primary builtinDataset from being overwritten by secondary builtin rival or coach tracks", () => {
    const primaryBuiltin = dataset("builtin", 60, "builtin-2026");
    const rival = dataset("builtin", 60, "demo-rival-2027");
    const coach = dataset("builtin", 120, "coach-windward-leeward");

    getState().setActiveDataset(primaryBuiltin);
    expect(getState().builtinDataset).toBe(primaryBuiltin);

    getState().registerDataset(rival);
    expect(getState().builtinDataset).toBe(primaryBuiltin);
    getState().upsertPersistedDataset(coach);
    expect(getState().builtinDataset).toBe(primaryBuiltin);
    getState().setActiveDataset(rival);
    expect(getState().builtinDataset).toBe(primaryBuiltin);

    // Updating the primary builtin itself still replaces builtinDataset cleanly.
    const updatedPrimary = {
      ...primaryBuiltin,
      meta: { ...primaryBuiltin.meta, name: "Updated Primary" },
    };
    getState().upsertPersistedDataset(updatedPrimary);
    expect(getState().builtinDataset).toBe(updatedPrimary);
  });

  it("manages M4 settings clamping, applyPersistedSettings, presentationMode, audioStatus, and gamepadStatus", () => {
    expect(getState()).toMatchObject({
      speedUnit: "knots",
      magneticVariationRad: 0,
      audioVolume: 0.75,
      audioStatus: "muted",
      presentationMode: false,
      settingsModalOpen: false,
      shortcutHelpOpen: false,
      gamepadConnected: false,
      gamepadName: null,
    });

    getState().setSpeedUnit("kmh");
    getState().setMagneticVariationRad(Math.PI / 4);
    expect(getState().magneticVariationRad).toBeCloseTo(Math.PI / 6, 12);
    getState().setMagneticVariationRad(-Math.PI / 2);
    expect(getState().magneticVariationRad).toBeCloseTo(-Math.PI / 6, 12);

    getState().setAudioVolume(1.8);
    expect(getState().audioVolume).toBe(1);
    getState().setAudioVolume(-0.4);
    expect(getState().audioVolume).toBe(0);

    getState().setAudioStatus("blocked");
    expect(getState().audioStatus).toBe("blocked");

    getState().togglePresentationMode();
    expect(getState().presentationMode).toBe(true);
    getState().setPresentationMode(false);
    expect(getState().presentationMode).toBe(false);

    getState().setSettingsModalOpen(true);
    expect(getState().settingsModalOpen).toBe(true);
    expect(getState().shortcutHelpOpen).toBe(false);
    getState().setShortcutHelpOpen(true);
    expect(getState().settingsModalOpen).toBe(false);
    expect(getState().shortcutHelpOpen).toBe(true);

    getState().setGamepadStatus(true, "Xbox Wireless Controller");
    expect(getState().gamepadConnected).toBe(true);
    expect(getState().gamepadName).toBe("Xbox Wireless Controller");
    getState().setGamepadStatus(false, "stale-name");
    expect(getState().gamepadConnected).toBe(false);
    expect(getState().gamepadName).toBeNull();

    getState().applyPersistedSettings({
      speedUnit: "mps",
      magneticVariationRad: 0.22,
      graphicsQuality: "low",
      audioVolume: 0.4,
      weatherPreset: "dusk",
    });
    expect(getState()).toMatchObject({
      speedUnit: "mps",
      magneticVariationRad: 0.22,
      graphicsQuality: "low",
      audioVolume: 0.4,
      weatherPreset: "dusk",
    });

    // Out-of-range values passed through applyPersistedSettings are clamped safely.
    getState().applyPersistedSettings({ magneticVariationRad: -1.2, audioVolume: 5 });
    expect(getState().magneticVariationRad).toBeCloseTo(-Math.PI / 6, 12);
    expect(getState().audioVolume).toBe(1);
  });

  it("adapts quality only until the user picks one, and again after Auto", () => {
    expect(getState()).toMatchObject({
      graphicsQuality: "high",
      graphicsQualityLocked: false,
      renderScale: 1,
    });
    getState().adaptGraphics({ quality: "medium", renderScale: 0.8 });
    expect(getState()).toMatchObject({ graphicsQuality: "medium", renderScale: 0.8 });

    getState().setGraphicsQuality("high");
    getState().adaptGraphics({ quality: "low", renderScale: 1 });
    expect(getState()).toMatchObject({
      graphicsQuality: "high",
      graphicsQualityLocked: true,
      renderScale: 1,
    });

    getState().unlockGraphicsQuality();
    getState().adaptGraphics({ quality: "low", renderScale: 1 });
    expect(getState().graphicsQuality).toBe("low");
  });

  it("manages UX Polish viewMode, showcaseTour, maneuverAssist, audioPrompt, AR layers, and clears forces on reset/mode switch", () => {
    expect(getState()).toMatchObject({
      viewMode: "showcase",
      showcaseTourActive: false,
      showcaseTourStep: 0,
      maneuverAssist: null,
      audioPromptDismissed: false,
    });
    // Showcase opens on a clear sea; the expert view brings the full set of aids.
    expect(getState().layers).toMatchObject({
      airflow: false,
      forceVectors: false,
      bowArc: false,
    });

    getState().setCameraPreset("cinematic");
    expect(getState().cameraPreset).toBe("cinematic");

    getState().toggleViewMode();
    expect(getState().viewMode).toBe("pro");
    expect(getState().layers).toMatchObject({ airflow: true, bowArc: true });
    expect(getState().tacticalChartOpen).toBe(true);
    // Re-selecting the current view keeps what the user has switched by hand.
    getState().setLayers({ bowArc: false });
    getState().setViewMode("pro");
    expect(getState().layers.bowArc).toBe(false);
    getState().setViewMode("showcase");
    expect(getState().viewMode).toBe("showcase");
    expect(getState().tacticalChartOpen).toBe(false);
    expect(getState().layers).toMatchObject({ airflow: false, bowArc: false });

    getState().startShowcaseTour();
    expect(getState().showcaseTourActive).toBe(true);
    expect(getState().showcaseTourStep).toBe(0);
    getState().setShowcaseTourStep(2.8);
    expect(getState().showcaseTourStep).toBe(2);
    getState().setShowcaseTourStep(-3);
    expect(getState().showcaseTourStep).toBe(0);
    getState().stopShowcaseTour();
    expect(getState().showcaseTourActive).toBe(false);

    getState().dismissAudioPrompt();
    expect(getState().audioPromptDismissed).toBe(true);

    // Maneuver assist normalizes heading to [0, 2π) and clears cleanly on mode switch & sim reset.
    getState().setMode("simulation");
    forceChannel.publish(
      { x: 100, y: 0, z: -200 },
      { x: -150, y: 0, z: 0 },
      { x: 120, y: 0, z: 0 },
      { x: -5, y: 0, z: 1 },
      true,
    );
    expect(forceChannel.live.active).toBe(true);

    getState().triggerManeuverAssist("tack", -Math.PI / 4, 12.5);
    expect(getState().maneuverAssist).toEqual({
      kind: "tack",
      targetHeadingRad: (7 * Math.PI) / 4,
      startedAtSec: 12.5,
    });

    getState().requestSimReset();
    expect(getState().maneuverAssist).toBeNull();
    expect(forceChannel.live.active).toBe(false);

    // Switching mode clears maneuverAssist and forceChannel.
    getState().triggerManeuverAssist("gybe", Math.PI * 2.5, 20);
    expect(getState().maneuverAssist?.targetHeadingRad).toBeCloseTo(Math.PI / 2, 10);
    forceChannel.publish(
      { x: 10, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 2, y: 0, z: 0 },
      true,
    );
    getState().setMode("replay");
    expect(getState().maneuverAssist).toBeNull();
    expect(forceChannel.live.active).toBe(false);

    // Clear maneuverAssist directly works too.
    getState().triggerManeuverAssist("tack", 1.0, 5);
    expect(getState().maneuverAssist).not.toBeNull();
    getState().clearManeuverAssist();
    expect(getState().maneuverAssist).toBeNull();
  });

  it("enforces modal mutual exclusivity across all five dialog flags and supports atomic closeAllModals", () => {
    const openers = [
      { flag: "settingsModalOpen", open: () => getState().setSettingsModalOpen(true) },
      { flag: "shortcutHelpOpen", open: () => getState().setShortcutHelpOpen(true) },
      { flag: "courseEditorOpen", open: () => getState().setCourseEditorOpen(true) },
      { flag: "scorecardModalOpen", open: () => getState().setScorecardModalOpen(true) },
      { flag: "trainingPanelOpen", open: () => getState().setTrainingPanelOpen(true) },
    ] as const;

    for (const current of openers) {
      current.open();
      const state = getState();
      for (const candidate of openers) {
        expect(state[candidate.flag]).toBe(candidate.flag === current.flag);
      }
    }

    // Closing an already-closed modal does not disturb the currently open modal.
    getState().setSettingsModalOpen(false);
    expect(getState().trainingPanelOpen).toBe(true);

    // closeAllModals clears every modal flag atomically (even if forced open via setState).
    useAppStore.setState({
      settingsModalOpen: true,
      shortcutHelpOpen: true,
      courseEditorOpen: true,
      scorecardModalOpen: true,
      trainingPanelOpen: true,
    });
    getState().closeAllModals();
    expect(getState()).toMatchObject({
      settingsModalOpen: false,
      shortcutHelpOpen: false,
      courseEditorOpen: false,
      scorecardModalOpen: false,
      trainingPanelOpen: false,
    });
  });

  it("manages trainingHudCollapsed and resets it when starting missions or switching modes", () => {
    expect(getState().trainingHudCollapsed).toBe(false);
    getState().setTrainingHudCollapsed(true);
    expect(getState().trainingHudCollapsed).toBe(true);
    getState().toggleTrainingHudCollapsed();
    expect(getState().trainingHudCollapsed).toBe(false);
    getState().toggleTrainingHudCollapsed();
    expect(getState().trainingHudCollapsed).toBe(true);

    // Starting a new mission resets collapsed HUD back to expanded.
    getState().setActiveMission("windward-leeward");
    expect(getState().trainingHudCollapsed).toBe(false);

    // Transitioning missionStatus to running resets collapsed HUD.
    getState().setTrainingHudCollapsed(true);
    getState().setMissionStatus("completed");
    expect(getState().trainingHudCollapsed).toBe(true);
    getState().setMissionStatus("running");
    expect(getState().trainingHudCollapsed).toBe(false);

    // Switching modes or entering simulation resets collapsed HUD.
    getState().setTrainingHudCollapsed(true);
    getState().setMode("simulation");
    expect(getState().trainingHudCollapsed).toBe(false);

    getState().setTrainingHudCollapsed(true);
    getState().enterSimulation({ mode: "training" });
    expect(getState().trainingHudCollapsed).toBe(false);

    getState().setTrainingHudCollapsed(true);
    getState().setMode("live");
    expect(getState().trainingHudCollapsed).toBe(false);

    getState().setTrainingHudCollapsed(true);
    getState().setMode("replay");
    expect(getState().trainingHudCollapsed).toBe(false);
  });

  it("strips meta.autoName from datasetRegistry, activeDataset, activeDatasetMeta, and recordedDataset on renameDataset", () => {
    const activeAuto: TelemetryDataset = {
      ...dataset("recorded", 30, "rec-auto-active"),
      meta: {
        ...dataset("recorded", 30, "rec-auto-active").meta,
        name: "Recorded simulation 12:34:56",
        seaState: DEFAULT_SEA_STATE,
        autoName: { kind: "recorded", stamp: "12:34:56" },
      },
    };
    const inactiveAuto: TelemetryDataset = {
      ...dataset("recorded", 45, "mission-auto-inactive"),
      meta: {
        ...dataset("recorded", 45, "mission-auto-inactive").meta,
        name: "Windward-Leeward 14:20:00",
        autoName: { kind: "mission", missionId: "windward-leeward", stamp: "14:20:00" },
      },
    };

    getState().registerDataset(inactiveAuto);
    getState().setActiveDataset(activeAuto);

    expect(getState().activeDatasetMeta?.autoName).toEqual({
      kind: "recorded",
      stamp: "12:34:56",
    });

    expect(getState().renameDataset("rec-auto-active", "  Harbor Sunset Run  ")).toBe(true);
    const activeEntry = getState().datasetRegistry.find((d) => d.meta.id === "rec-auto-active");
    expect(activeEntry?.meta.name).toBe("Harbor Sunset Run");
    expect(activeEntry?.meta.autoName).toBeUndefined();
    expect("autoName" in (activeEntry?.meta ?? {})).toBe(false);
    expect(activeEntry?.meta.seaState).toEqual(DEFAULT_SEA_STATE);

    expect(getState().activeDataset?.meta.name).toBe("Harbor Sunset Run");
    expect(getState().activeDataset?.meta.autoName).toBeUndefined();
    expect("autoName" in (getState().activeDataset?.meta ?? {})).toBe(false);

    expect(getState().activeDatasetMeta?.name).toBe("Harbor Sunset Run");
    expect(getState().activeDatasetMeta?.autoName).toBeUndefined();
    expect("autoName" in (getState().activeDatasetMeta ?? {})).toBe(false);

    expect(getState().recordedDataset?.meta.name).toBe("Harbor Sunset Run");
    expect(getState().recordedDataset?.meta.autoName).toBeUndefined();
    expect("autoName" in (getState().recordedDataset?.meta ?? {})).toBe(false);

    // Renaming an inactive auto-named dataset strips autoName in registry without disturbing activeDataset.
    expect(getState().renameDataset("mission-auto-inactive", "Coach Benchmark")).toBe(true);
    const inactiveEntry = getState().datasetRegistry.find(
      (d) => d.meta.id === "mission-auto-inactive",
    );
    expect(inactiveEntry?.meta.name).toBe("Coach Benchmark");
    expect(inactiveEntry?.meta.autoName).toBeUndefined();
    expect("autoName" in (inactiveEntry?.meta ?? {})).toBe(false);
    expect(getState().activeDatasetId).toBe("rec-auto-active");
  });

  it("supports explicit enterReplay, enterTraining, and enterLive cross-mode transition actions", () => {
    const builtin = dataset("builtin", 60, "builtin-mode");
    getState().setActiveDataset(builtin);
    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ x: 12, z: -8 }));

    getState().enterTraining({ handoffPose: null });
    expect(getState().mode).toBe("training");
    expect(getState().handoffPose).toBeNull();
    expect(getState().playback.isPlaying).toBe(false);

    getState().enterLive();
    expect(getState().mode).toBe("live");
    expect(getState().isRecording).toBe(false);
    expect(getState().handoffPose).toBeNull();

    getState().enterReplay();
    expect(getState().mode).toBe("replay");
    expect(getState().activeDatasetId).toBe("builtin-mode");
    expect(getState().handoffPose).toBeNull();
  });

  it("enforces centralized mobile panel mutual exclusion across hud, chart, sim, voyages, and analytics", () => {
    expect(getState().activeMobilePanel).toBeNull();

    getState().setActiveMobilePanel("voyages");
    expect(getState()).toMatchObject({
      activeMobilePanel: "voyages",
      voyageLibraryOpen: true,
      analyticsDrawerOpen: false,
    });

    getState().setActiveMobilePanel("analytics");
    expect(getState()).toMatchObject({
      activeMobilePanel: "analytics",
      voyageLibraryOpen: false,
      analyticsDrawerOpen: true,
    });

    getState().setTacticalChartOpen(false);
    getState().setActiveMobilePanel("chart");
    expect(getState()).toMatchObject({
      activeMobilePanel: "chart",
      tacticalChartOpen: true,
      voyageLibraryOpen: false,
      analyticsDrawerOpen: false,
    });

    // Closing tacticalChartOpen externally clears activeMobilePanel when chart was active.
    getState().setTacticalChartOpen(false);
    expect(getState().activeMobilePanel).toBeNull();

    // Toggling the same mobile panel closes it cleanly; toggling another switches atomically.
    getState().toggleMobilePanel("sim");
    expect(getState().activeMobilePanel).toBe("sim");
    getState().toggleMobilePanel("hud");
    expect(getState().activeMobilePanel).toBe("hud");
    getState().toggleMobilePanel("hud");
    expect(getState().activeMobilePanel).toBeNull();

    getState().toggleMobilePanel("voyages");
    expect(getState()).toMatchObject({
      activeMobilePanel: "voyages",
      voyageLibraryOpen: true,
    });
    getState().toggleMobilePanel("voyages");
    expect(getState()).toMatchObject({
      activeMobilePanel: null,
      voyageLibraryOpen: false,
    });

    getState().setActiveMobilePanel("analytics");
    getState().setActiveMobilePanel(null);
    expect(getState()).toMatchObject({
      activeMobilePanel: null,
      voyageLibraryOpen: false,
      analyticsDrawerOpen: false,
    });
  });
});
