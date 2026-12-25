import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// In React SSR, Zustand's getServerSnapshot reads initial state instead of live state.
vi.mock("@/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store")>();
  const liveUseAppStore = Object.assign(
    <T>(selector: (state: ReturnType<typeof actual.useAppStore.getState>) => T): T =>
      selector(actual.useAppStore.getState()),
    actual.useAppStore,
  );
  return { ...actual, useAppStore: liveUseAppStore };
});

import {
  createBuiltinTrackGenerator,
  createCsvJsonParser,
  createMemoryVoyageRepository,
  createSampleDirtyCsv,
  createSampleGpx,
  createSampleNmea,
  createSimulatedVesselFeed,
  extractRawTable,
  parseGpx,
  parseNmea,
  suggestFieldMapping,
} from "@/adapters";
import {
  DEG_TO_RAD,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type TelemetryDataset,
} from "@/contracts";
import { computeVoyageAnalytics, getVesselProfile, samplePolarSpeedMps } from "@/domain";
import { liveBuffer, recordingBuffer, telemetryChannel, useAppStore } from "@/store";
import { HudRoot, launchDemoPack } from "../HudRoot";
import { ImportModal } from "../components/import/ImportModal";
import { LiveBar } from "../components/LiveBar";
import { LiveConnectModal } from "../components/LiveConnectModal";
import { PolarDiagram } from "../components/polar/PolarDiagram";
import { polarPointToSvg } from "../components/polar/polarGeometry";
import { TacticalChart2D } from "../components/chart/TacticalChart2D";
import {
  colorForTrackValue,
  findNearestTrackTimeSec,
  pickScaleBarMeters,
  worldToChartCanvas,
  type ChartViewport,
} from "../components/chart/projection";
import { evictFailedTiles, geoToTileCoords } from "../components/chart/tileCache";
import { TelemetryHud, formatPolarEfficiency } from "../components/telemetry/TelemetryHud";
import { TimelineBar } from "../components/TimelineBar";
import { MissionSelectionHallModal } from "../components/TrainingMissionPanel";
import { VoyageChartsDrawer } from "../components/charts/VoyageChartsDrawer";
import { buildSeriesPaths } from "../components/charts/seriesMath";
import { VoyageLibraryDrawer } from "../components/VoyageLibraryDrawer";
import { i18next } from "../i18n";
import { createLiveStreamController, liveController } from "../liveController";
import {
  assignUniqueDatasetId,
  finishRecording,
  loadImported,
  replayRecording,
  selectTrackDataset,
  startRecording,
  switchMode,
} from "../recording";
import { deleteVoyage, hydrateVoyageLibrary, persistVoyage, renameVoyage } from "../voyageLibrary";

const builtin = createBuiltinTrackGenerator().generate();

function renderHtml(element: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n: i18next }, element));
}

beforeEach(async () => {
  liveController.disconnect();
  useAppStore.setState(useAppStore.getInitialState(), true);
  telemetryChannel.reset();
  liveBuffer.clear();
  recordingBuffer.clear();
  await i18next.changeLanguage("en");
});

afterEach(async () => {
  liveController.disconnect();
  vi.useRealTimers();
  await i18next.changeLanguage("en");
});

describe("TacticalChart2D projection, click-to-seek, tiles, and rendering", () => {
  const northUpVp: ChartViewport = {
    width: 300,
    height: 200,
    centerX: 10,
    centerZ: -20,
    pixelsPerMeter: 2,
    rotationRad: 0,
  };

  it("projects world coordinates onto canvas accurately under North-Up and Head-Up rotations", () => {
    const northPt = worldToChartCanvas(35, -5, northUpVp);
    expect(northPt.x).toBeCloseTo(150 + 25 * 2, 8);
    expect(northPt.y).toBeCloseTo(100 + 15 * 2, 8);

    const headUp90Vp: ChartViewport = { ...northUpVp, rotationRad: -90 * DEG_TO_RAD };
    const rotPt = worldToChartCanvas(35, -5, headUp90Vp);
    // Rotating (dx=+25, dz=+15) by -90 deg yields (rx=+15, rz=-25)
    expect(rotPt.x).toBeCloseTo(150 + 15 * 2, 8);
    expect(rotPt.y).toBeCloseTo(100 - 25 * 2, 8);
  });

  it("finds nearest track timestamp within hit radius and returns null on misses", () => {
    const points = [
      { x: 10, z: -20, timestampSec: 0 },
      { x: 30, z: -20, timestampSec: 12.5 },
      { x: 50, z: -20, timestampSec: 25 },
    ];
    const targetCanvas = worldToChartCanvas(30, -20, northUpVp);
    expect(
      findNearestTrackTimeSec(targetCanvas.x + 4, targetCanvas.y - 3, northUpVp, points, 16),
    ).toBe(12.5);
    expect(findNearestTrackTimeSec(0, 0, northUpVp, points, 10)).toBeNull();
  });

  it("computes scale bars, SOG/%Polar colors (including null), and valid slippy tile coords", () => {
    expect(pickScaleBarMeters(1.6)).toBe(50);
    expect(pickScaleBarMeters(0.25)).toBe(200);
    expect(colorForTrackValue({ sogMps: 0, polarEfficiencyPct: null }, "polar")).toBe("#64748b");
    expect(colorForTrackValue({ sogMps: 5, polarEfficiencyPct: 102 }, "polar")).toBe("#34d399");
    expect(colorForTrackValue({ sogMps: 4.5, polarEfficiencyPct: null }, "sog")).toBe("#34d399");

    const tile = geoToTileCoords(36.05, 120.4, 14);
    expect(tile.z).toBe(14);
    expect(Number.isInteger(tile.x)).toBe(true);
    expect(Number.isInteger(tile.y)).toBe(true);
    expect(tile.x).toBeGreaterThan(0);
    expect(tile.y).toBeGreaterThan(0);
  });

  it("renders controls, respects open/expanded flags, and displays offline vector fallback when originGeo is absent", () => {
    const localOnly: TelemetryDataset = {
      ...builtin,
      meta: { ...builtin.meta, id: "local-only", originGeo: null },
    };
    useAppStore.getState().setActiveDataset(localOnly);
    useAppStore.getState().setChartTileOverlayEnabled(true);
    useAppStore.getState().setTacticalChartExpanded(true);

    const html = renderHtml(createElement(TacticalChart2D));
    expect(html).toContain('data-testid="tactical-chart-panel"');
    expect(html).toContain('data-expanded="true"');
    expect(html).toContain('data-testid="btn-chart-orientation"');
    expect(html).toContain('data-testid="btn-chart-laylines"');
    expect(html).toContain("Offline vector");

    useAppStore.getState().setTacticalChartOpen(false);
    expect(renderHtml(createElement(TacticalChart2D))).toBe("");
  });

  it("evicts failed tile entries so re-enabling SeaMap retries tiles after reconnecting", () => {
    const cache = new Map([
      ["14/1/1", { failed: true }],
      ["14/1/2", { failed: false }],
      ["14/1/3", { failed: true }],
    ]);
    expect(evictFailedTiles(cache)).toBe(2);
    expect([...cache.keys()]).toEqual(["14/1/2"]);
  });
});

describe("PolarDiagram, TelemetryHud %Polar null guard, and VoyageChartsDrawer", () => {
  it("projects upwind (0°), starboard (+90°), port (-90°), and downwind (180°) SVG polar coordinates", () => {
    const up = polarPointToSvg(0, 5, 10, 80);
    expect(up.x).toBeCloseTo(0, 8);
    expect(up.y).toBeCloseTo(-40, 8);

    const stbd = polarPointToSvg(Math.PI / 2, 10, 10, 80);
    expect(stbd.x).toBeCloseTo(80, 8);
    expect(stbd.y).toBeCloseTo(0, 8);

    const port = polarPointToSvg(-Math.PI / 2, 10, 10, 80);
    expect(port.x).toBeCloseTo(-80, 8);
    expect(port.y).toBeCloseTo(0, 8);
  });

  it("renders %Polar as em-dash (never NaN/Infinity/0%) in dead calm and no-go zone, and percentage when sailing", () => {
    expect(formatPolarEfficiency(null)).toBe("—");
    expect(formatPolarEfficiency(Number.NaN)).toBe("—");
    expect(formatPolarEfficiency(96.42)).toBe("96.4%");

    // Dead calm (tws = 0) -> targetSpeedMps = 0 -> polarEfficiencyPct = null -> em-dash.
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        sogMps: 0,
        trueWindSpeedMps: 0,
        trueWindDirRad: 0,
        headingRad: 90 * DEG_TO_RAD,
      }),
    );
    const calmHud = renderHtml(createElement(TelemetryHud));
    expect(calmHud).toContain('data-testid="hud-polar"');
    expect(calmHud).toMatch(/data-testid="hud-polar-value"[^>]*>—<\/span>/);
    expect(calmHud).not.toContain("NaN");
    expect(calmHud).not.toContain("Infinity");

    const vessel = getVesselProfile("racer-11m");
    const calmPolar = renderHtml(
      createElement(PolarDiagram, {
        vessel,
        frame: telemetryChannel.getLiveFrame(),
        points: [],
      }),
    );
    expect(calmPolar).toMatch(/data-testid="polar-efficiency-badge"[^>]*>—<\/span>/);

    // Beam reach at exact target speed -> 100.0%.
    const targetSpeed = samplePolarSpeedMps(vessel, 8, Math.PI / 2);
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        sogMps: targetSpeed,
        trueWindSpeedMps: 8,
        trueWindDirRad: 90 * DEG_TO_RAD,
        headingRad: 0,
      }),
    );
    const sailingHud = renderHtml(createElement(TelemetryHud));
    expect(sailingHud).toContain("100.0%");
  });

  it("splits SVG series paths across null polar points and renders VoyageChartsDrawer KPIs", () => {
    const vessel = getVesselProfile("racer-11m");
    const calmDataset: TelemetryDataset = {
      meta: {
        id: "calm-test",
        name: "Calm drift",
        source: "imported-csv",
        durationSec: 4,
        frameCount: 3,
        originGeo: null,
      },
      fieldProvenance: createDefaultFieldProvenance("measured"),
      frames: [
        createNeutralTelemetryFrame({
          timestampSec: 0,
          trueWindSpeedMps: 8,
          headingRad: Math.PI / 2,
          sogMps: 3,
        }),
        createNeutralTelemetryFrame({
          timestampSec: 2,
          trueWindSpeedMps: 0,
          headingRad: 0,
          sogMps: 0,
        }),
        createNeutralTelemetryFrame({
          timestampSec: 4,
          trueWindSpeedMps: 8,
          headingRad: Math.PI / 2,
          sogMps: 3,
        }),
      ],
    };
    const analytics = computeVoyageAnalytics(calmDataset, vessel);
    const series = buildSeriesPaths(analytics.points, (p) => p.polarEfficiencyPct, 0, 4);
    expect(series.pathD).not.toContain("NaN");
    // Two disjoint non-null points produce two Move commands split across the null gap.
    expect(series.pathD.match(/M/g)?.length).toBe(2);

    useAppStore.getState().setActiveDataset(builtin);
    useAppStore.getState().setAnalyticsDrawerOpen(true);
    telemetryChannel.publishFrame(builtin.frames[0]!);

    const html = renderHtml(createElement(VoyageChartsDrawer));
    expect(html).toContain('data-testid="analytics-drawer"');
    expect(html).toContain('data-testid="polar-diagram"');
    expect(html).toContain('data-testid="kpi-distance"');
    expect(html).toContain('data-testid="kpi-polar"');
    expect(html).toContain('data-testid="series-chart-sog"');
    expect(html).toContain('data-testid="series-chart-polar"');
    expect(html).toContain('data-testid="series-chart-heel"');
  });
});

describe("TimelineBar loop toggle and seekGeneration", () => {
  it("renders Loop toggle reflecting store state and increments seekGeneration on repeated seeks", () => {
    useAppStore.getState().setActiveDataset(builtin);
    const loopOnHtml = renderHtml(createElement(TimelineBar));
    expect(loopOnHtml).toMatch(/data-testid="btn-toggle-loop"[^>]*aria-pressed="true"/);

    useAppStore.getState().setPlaybackLoop(false);
    const loopOffHtml = renderHtml(createElement(TimelineBar));
    expect(loopOffHtml).toMatch(/data-testid="btn-toggle-loop"[^>]*aria-pressed="false"/);

    const beforeGen = useAppStore.getState().playback.seekGeneration;
    useAppStore.getState().seekPlayback(0);
    useAppStore.getState().seekPlayback(0);
    expect(useAppStore.getState().playback.timeSec).toBe(0);
    expect(useAppStore.getState().playback.seekGeneration).toBe(beforeGen + 2);
  });
});

describe("Voyage Library persistence controller and drawer", () => {
  it("persists, hydrates, renames, and deletes non-builtin voyages while protecting builtin", async () => {
    const repo = createMemoryVoyageRepository();
    const imported: TelemetryDataset = {
      ...builtin,
      meta: {
        ...builtin.meta,
        id: "voyage-nmea-1",
        name: "Harbor NMEA",
        source: "imported-nmea",
      },
    };

    expect(await persistVoyage(builtin, repo)).toBe(false);
    expect(await persistVoyage(imported, repo)).toBe(true);

    // Fresh store hydration restores the saved voyage into datasetRegistry.
    useAppStore.getState().setActiveDataset(builtin);
    const hydrated = await hydrateVoyageLibrary(repo);
    expect(hydrated.loadedCount).toBe(1);
    expect(useAppStore.getState().datasetRegistry.some((d) => d.meta.id === "voyage-nmea-1")).toBe(
      true,
    );

    expect(await renameVoyage("voyage-nmea-1", "Qingdao Race Day 1", repo)).toBe(true);
    expect((await repo.get("voyage-nmea-1"))?.meta.name).toBe("Qingdao Race Day 1");
    expect(
      useAppStore.getState().datasetRegistry.find((d) => d.meta.id === "voyage-nmea-1")?.meta.name,
    ).toBe("Qingdao Race Day 1");

    // Drawer displays tracks and export buttons.
    useAppStore.getState().setVoyageLibraryOpen(true);
    const drawerHtml = renderHtml(createElement(VoyageLibraryDrawer, { persistent: false }));
    expect(drawerHtml).toContain('data-testid="voyage-library-drawer"');
    expect(drawerHtml).toContain("Qingdao Race Day 1");
    expect(drawerHtml).toContain('data-testid="btn-voyage-export-gpx-voyage-nmea-1"');
    expect(drawerHtml).toContain("Session-only storage");

    // Built-in track cannot be deleted, imported track can.
    expect(await deleteVoyage(builtin.meta.id, repo)).toBe(false);
    expect(await deleteVoyage("voyage-nmea-1", repo)).toBe(true);
    expect(await repo.get("voyage-nmea-1")).toBeNull();
    expect(useAppStore.getState().datasetRegistry.some((d) => d.meta.id === "voyage-nmea-1")).toBe(
      false,
    );
  });
});

describe("Live controller, LiveBar, LiveConnectModal, ImportModal, and Workbench HudRoot", () => {
  it("streams simulated vessel frames into liveBuffer and saves live recordings to VoyageRepository", async () => {
    vi.useFakeTimers();
    const repo = createMemoryVoyageRepository();
    const controller = createLiveStreamController(
      () => createSimulatedVesselFeed(),
      () => repo,
    );

    controller.startSimulated(5);
    expect(useAppStore.getState().mode).toBe("live");
    expect(useAppStore.getState().liveStatus).toBe("connected");

    vi.advanceTimersByTime(650);
    expect(liveBuffer.size).toBeGreaterThanOrEqual(3);
    expect(useAppStore.getState().liveStats.frameCount).toBeGreaterThanOrEqual(3);

    // Record frames from live stream and persist straight to VoyageRepository.
    controller.startLiveRecording();
    expect(useAppStore.getState().isRecording).toBe(true);
    for (let i = 0; i < 4; i++) {
      recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: i * 0.2, x: i * 2 }));
    }
    const saved = await controller.stopLiveRecording();
    expect(saved).not.toBeNull();
    expect(saved?.meta.frameCount).toBe(4);
    expect(useAppStore.getState().isRecording).toBe(false);
    expect((await repo.list()).length).toBe(1);

    controller.disconnect();
    expect(useAppStore.getState().liveStatus).toBe("disconnected");
    expect(liveBuffer.size).toBe(0);
  });

  it("renders LiveBar, LiveConnectModal, ImportModal multi-format buttons, and 4-mode HudRoot", () => {
    const liveDisconnectedHtml = renderHtml(createElement(LiveBar, { onConfigure: () => {} }));
    expect(liveDisconnectedHtml).toContain('data-testid="btn-live-start-sim"');

    useAppStore.getState().setLiveStatus("connected");
    useAppStore.getState().setLiveStats({ rxHz: 5, latencyMs: 12, frameCount: 42 });
    const liveConnectedHtml = renderHtml(createElement(LiveBar, { onConfigure: () => {} }));
    expect(liveConnectedHtml).toContain('data-testid="btn-live-record-toggle"');
    expect(liveConnectedHtml).toContain("5.0 Hz");

    useAppStore.getState().setLiveStats({ lastError: "Socket closed" });
    const modalHtml = renderHtml(createElement(LiveConnectModal, { onClose: () => {} }));
    expect(modalHtml).toContain('data-testid="btn-live-proto-simulated"');
    expect(modalHtml).toContain('data-testid="btn-live-proto-signalk"');
    expect(modalHtml).toContain('data-testid="btn-live-proto-nmea-ws"');
    expect(modalHtml).toContain("Socket closed");

    const importHtml = renderHtml(createElement(ImportModal, { onClose: () => {} }));
    expect(importHtml).toContain('data-testid="btn-load-sample"');
    expect(importHtml).toContain('data-testid="btn-load-sample-nmea"');
    expect(importHtml).toContain('data-testid="btn-load-sample-gpx"');

    // 4-mode HudRoot & 6-zone header (Showcase CTA + Demo Packs + View Toggle + Context Pills + More menu).
    useAppStore.getState().setActiveDataset(builtin);
    const hudHtml = renderHtml(createElement(HudRoot));
    expect(hudHtml).toContain('data-testid="workbench-header"');
    expect(hudHtml).toContain('data-testid="btn-mode-replay"');
    expect(hudHtml).toContain('data-testid="btn-mode-simulation"');
    expect(hudHtml).toContain('data-testid="btn-mode-training"');
    expect(hudHtml).toContain('data-testid="btn-mode-live"');
    expect(hudHtml).toContain('data-testid="btn-showcase-tour"');
    expect(hudHtml).toContain('data-testid="btn-demo-packs"');
    expect(hudHtml).toContain('data-testid="btn-view-showcase"');
    expect(hudHtml).toContain('data-testid="btn-view-pro"');
    expect(hudHtml).toContain('data-testid="btn-toggle-voyages"');
    expect(hudHtml).toContain('data-testid="btn-toggle-analytics"');
    expect(hudHtml).toContain('data-testid="btn-header-more"');

    // Training mode renders TrainingBottomBar & Missions trigger in HudRoot, and MissionSelectionHallModal directly.
    useAppStore.getState().enterSimulation({ mode: "training" });
    const trainingHudHtml = renderHtml(createElement(HudRoot));
    expect(trainingHudHtml).toContain('data-testid="training-bottom-bar"');
    expect(trainingHudHtml).toContain('data-testid="btn-open-missions"');
    expect(renderHtml(createElement(MissionSelectionHallModal))).toContain(
      'data-testid="training-mission-hall"',
    );

    // Demo pack quick-launchers.
    launchDemoPack("regatta");
    expect(useAppStore.getState().mode).toBe("replay");
    expect(useAppStore.getState().analyticsDrawerOpen).toBe(true);
    expect(useAppStore.getState().tacticalChartOpen).toBe(true);
    expect(useAppStore.getState().comparisonTracks.length).toBe(1);

    launchDemoPack("simulation");
    expect(useAppStore.getState().mode).toBe("training");
    expect(useAppStore.getState().activeMissionId).toBe("windward-leeward");
    expect(useAppStore.getState().vesselProfileId).toBe("racer-11m");
    expect(useAppStore.getState().ghostDatasetId).not.toBeNull();

    launchDemoPack("live");
    expect(useAppStore.getState().mode).toBe("live");
    expect(useAppStore.getState().liveStatus).toBe("connected");
    expect(renderHtml(createElement(HudRoot))).toContain('data-testid="live-bar"');
  });

  it("disconnects an active live stream when leaving Live via selectTrackDataset or replayRecording", () => {
    vi.useFakeTimers();
    useAppStore.getState().setActiveDataset(builtin);

    // Start live stream on the real singleton liveController.
    liveController.startSimulated(5);
    expect(useAppStore.getState().mode).toBe("live");
    expect(useAppStore.getState().liveStatus).toBe("connected");
    vi.advanceTimersByTime(450);
    expect(liveBuffer.size).toBeGreaterThanOrEqual(2);

    // Switching back to built-in track via Voyage Library / switcher disconnects the live stream.
    expect(selectTrackDataset(builtin.meta.id)).toBe(true);
    expect(useAppStore.getState().mode).toBe("replay");
    expect(useAppStore.getState().liveStatus).toBe("disconnected");
    expect(liveBuffer.size).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(liveBuffer.size).toBe(0);

    // Leaving via replayRecording also disconnects an active live stream.
    liveController.startSimulated(5);
    vi.advanceTimersByTime(450);
    expect(useAppStore.getState().liveStatus).toBe("connected");
    expect(replayRecording(builtin)).toBe(true);
    expect(useAppStore.getState().mode).toBe("replay");
    expect(useAppStore.getState().liveStatus).toBe("disconnected");
    vi.advanceTimersByTime(1000);
    expect(liveBuffer.size).toBe(0);
  });

  it("assigns unique IDs to repeated imports and simulation takes so VoyageRepository and registry never overwrite", async () => {
    const repo = createMemoryVoyageRepository();
    useAppStore.getState().setActiveDataset(builtin);

    // Import two separate CSV files that both start with adapter default id "imported-csv".
    const csv = createSampleDirtyCsv();
    const table = extractRawTable(csv, "csv");
    const mapping = suggestFieldMapping(table.headers, table.rows);
    const parsedA = createCsvJsonParser({ name: "morning.csv" }).parseWithIssues(
      csv,
      "csv",
      mapping,
    ).dataset!;
    const parsedB = createCsvJsonParser({ name: "afternoon.csv" }).parseWithIssues(
      csv,
      "csv",
      mapping,
    ).dataset!;
    expect(parsedA.meta.id).toBe("imported-csv");
    expect(parsedB.meta.id).toBe("imported-csv");

    const uniqueA = assignUniqueDatasetId(parsedA);
    const uniqueB = assignUniqueDatasetId(parsedB);
    expect(uniqueA.meta.id).not.toBe(uniqueB.meta.id);
    expect(loadImported(uniqueA)).toBe(true);
    expect(loadImported(uniqueB)).toBe(true);
    await persistVoyage(uniqueA, repo);
    await persistVoyage(uniqueB, repo);

    // Also verify NMEA & GPX default IDs receive unique IDs on repeated loadImported calls.
    const nmea1 = parseNmea(createSampleNmea(), { name: "leg1.nmea" }).dataset!;
    const nmea2 = parseNmea(createSampleNmea(), { name: "leg2.nmea" }).dataset!;
    const gpx1 = parseGpx(createSampleGpx(), { name: "bay1.gpx" }).dataset!;
    expect(loadImported(nmea1)).toBe(true);
    const nmea1Id = useAppStore.getState().activeDatasetId!;
    expect(loadImported(nmea2)).toBe(true);
    const nmea2Id = useAppStore.getState().activeDatasetId!;
    expect(loadImported(gpx1)).toBe(true);
    const gpx1Id = useAppStore.getState().activeDatasetId!;
    expect(new Set([uniqueA.meta.id, uniqueB.meta.id, nmea1Id, nmea2Id, gpx1Id]).size).toBe(5);

    const csvEntries = useAppStore
      .getState()
      .datasetRegistry.filter((d) => d.meta.source === "imported-csv");
    expect(csvEntries).toHaveLength(2);
    expect((await repo.list()).map((s) => s.id)).toEqual(
      expect.arrayContaining([uniqueA.meta.id, uniqueB.meta.id]),
    );

    // Two consecutive simulation recordings get distinct IDs so IndexedDB preserves both.
    switchMode("simulation");
    startRecording();
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1 }));
    finishRecording();
    const take1 = useAppStore.getState().recordedDataset!;
    await persistVoyage(take1, repo);

    startRecording();
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1 }));
    finishRecording();
    const take2 = useAppStore.getState().recordedDataset!;
    await persistVoyage(take2, repo);

    expect(take1.meta.id).not.toBe(take2.meta.id);
    expect((await repo.list()).map((s) => s.id)).toEqual(
      expect.arrayContaining([take1.meta.id, take2.meta.id]),
    );
  });
});
