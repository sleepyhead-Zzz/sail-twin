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
  createCoachReferenceTrack,
  createDemoComparisonTrack,
  createMemoryVoyageRepository,
  type ResilientVoyageRepository,
} from "@/adapters";
import {
  DEFAULT_COURSE_SPEC,
  DEFAULT_LIVE_STREAM_STATS,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type TelemetryDataset,
  type TelemetryStreamPort,
} from "@/contracts";
import {
  computeVoyageAnalytics,
  doesHullOverlapAnyObstacle,
  getCoursePreset,
  getVesselProfile,
  shouldRenderHarborObstacles,
} from "@/domain";
import {
  collisionChannel,
  multiVesselChannel,
  recordingBuffer,
  telemetryChannel,
  useAppStore,
} from "@/store";
import { HudRoot, launchDemoPack } from "../HudRoot";
import {
  CourseEditorModal,
  addMarkToCourse,
  applyCourseWithModeGuard,
  createEditableCourseDraft,
  finalizeCustomCourse,
  removeMarkFromCourse,
  updateMarkInCourse,
} from "../components/CourseEditorModal";
import { ScorecardModal, buildScorecardHtmlReport } from "../components/ScorecardModal";
import { TacticalChart2D } from "../components/chart/TacticalChart2D";
import {
  clampCanvasLabelPosition,
  computeLeadLagDelta,
  selectChartOverlayDatasets,
} from "../components/chart/projection";
import { computePopoverPosition } from "../components/ViewportPopover";
import { DatasetSourceBadge } from "../components/ModeSwitchBar";
import { MissionSelectionHallModal, TrainingMissionHud } from "../components/TrainingMissionPanel";
import { VoyageChartsDrawer } from "../components/charts/VoyageChartsDrawer";
import { buildSeriesPaths, computeSeriesBounds } from "../components/charts/seriesMath";
import { VoyageLibraryDrawer } from "../components/VoyageLibraryDrawer";
import { ViewportControls } from "../components/controls";
import { i18next } from "../i18n";
import { createLiveStreamController, liveController } from "../liveController";
import {
  finishRecording,
  loadImported,
  replayRecording,
  selectTrackDataset,
  startRecording,
  switchMode,
} from "../recording";
import { createTrainingController, trainingController } from "../trainingController";
import { hydrateVoyageLibrary, persistCustomCourse, removeCustomCourse } from "../voyageLibrary";

const builtin = createBuiltinTrackGenerator().generate();

function renderHtml(element: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n: i18next }, element));
}

beforeEach(async () => {
  liveController.disconnect();
  trainingController.reset();
  useAppStore.setState(useAppStore.getInitialState(), true);
  telemetryChannel.reset();
  collisionChannel.reset();
  multiVesselChannel.clearAll();
  recordingBuffer.clear();
  await i18next.changeLanguage("en");
});

afterEach(async () => {
  liveController.disconnect();
  trainingController.reset();
  await i18next.changeLanguage("en");
});

describe("Training controller lifecycle, incomplete cap, complete run, and penalties", () => {
  it("starts a mission with coach ghost boat and scores an empty/aborted run as Incomplete <= 59.9", async () => {
    const repo = createMemoryVoyageRepository();
    const ctrl = createTrainingController(() => repo);

    const runtime = ctrl.startMission("windward-leeward", { useCoachGhost: true });
    expect(runtime.spec.id).toBe("windward-leeward");

    const state = useAppStore.getState();
    expect(state.mode).toBe("training");
    expect(state.activeMissionId).toBe("windward-leeward");
    expect(state.missionStatus).toBe("running");
    expect(state.activeCourse.presetId).toBe("windward-leeward");
    expect(state.vesselProfileId).toBe("racer-11m");
    expect(state.ghostDatasetId).not.toBeNull();
    expect(state.isRecording).toBe(true);

    // Immediately aborting with 0 frames MUST yield Incomplete and score <= 59.9 (never 100).
    const card = await ctrl.finishMission();
    expect(card).not.toBeNull();
    expect(card?.completionStatus).toBe("incomplete");
    expect(card?.grade).toBe("Incomplete");
    expect(card?.totalScore).toBeLessThanOrEqual(59.9);
    expect(useAppStore.getState().scorecardModalOpen).toBe(true);
    expect((await repo.listScorecards()).length).toBe(1);
  });

  it("completes a mission from coach track frames, deducts buoy collisions, and inspects in Replay", async () => {
    const repo = createMemoryVoyageRepository();
    const ctrl = createTrainingController(() => repo);
    const coachTrack = createCoachReferenceTrack("tack-drill");

    ctrl.startMission("tack-drill", { useCoachGhost: false });
    expect(useAppStore.getState().ghostDatasetId).toBeNull();

    // Feed coach track frames through telemetryChannel + recordingBuffer and step mission runtime.
    for (let i = 0; i < coachTrack.frames.length; i++) {
      const f = coachTrack.frames[i]!;
      telemetryChannel.publishFrame(f);
      recordingBuffer.recordFrame(f);
      if (i === 40) {
        collisionChannel.pushFields("buoy", "wl-windward", 2.2, f.timestampSec, f.x, f.z);
      }
      ctrl.tickMission();
    }

    const card = await ctrl.finishMission();
    expect(card).not.toBeNull();
    expect(card?.completionStatus).toBe("completed");
    expect(card?.totalPenaltyPoints).toBe(10);
    expect(card?.penalties).toHaveLength(1);
    expect(card?.datasetId).toBeTruthy();

    // Hydrating into a fresh store restores the persisted scorecard and mission voyage.
    useAppStore.setState(useAppStore.getInitialState(), true);
    const hydrated = await hydrateVoyageLibrary(repo);
    expect(hydrated.scorecardCount).toBe(1);
    expect(hydrated.loadedCount).toBe(1);
    expect(useAppStore.getState().scorecardHistory).toHaveLength(1);

    // Inspecting the scorecard jumps straight into Replay at the chosen timestamp.
    expect(ctrl.inspectScorecardInReplay(card!, 5)).toBe(true);
    const replayState = useAppStore.getState();
    expect(replayState.mode).toBe("replay");
    expect(replayState.activeDatasetId).toBe(card!.datasetId);
    expect(replayState.analyticsDrawerOpen).toBe(true);
    expect(replayState.playback.timeSec).toBe(5);
  });
});

describe("MissionSelectionHallModal, TrainingMissionHud, ScorecardModal, and offline HTML report export", () => {
  it("renders all 5 missions in the Mission Selection Hall and live HUD when a mission runs", () => {
    useAppStore.getState().setTrainingPanelOpen(true);
    const hallHtml = renderHtml(createElement(MissionSelectionHallModal));
    expect(hallHtml).toContain('data-testid="training-mission-hall"');
    expect(hallHtml).toContain('data-testid="toggle-coach-ghost"');
    expect(hallHtml).toContain('data-testid="btn-start-mission-tack-drill"');
    expect(hallHtml).toContain('data-testid="btn-start-mission-gybe-trim"');
    expect(hallHtml).toContain('data-testid="btn-start-mission-windward-leeward"');
    expect(hallHtml).toContain('data-testid="btn-start-mission-heavy-weather"');
    expect(hallHtml).toContain('data-testid="btn-start-mission-harbor-approach"');

    trainingController.startMission("harbor-approach", { useCoachGhost: true });
    const hudHtml = renderHtml(createElement(TrainingMissionHud));
    expect(hudHtml).toContain('data-testid="training-mission-hud"');
    expect(hudHtml).toContain('data-testid="btn-finish-mission"');
    expect(hudHtml).toContain('data-testid="btn-restart-mission"');
    expect(hudHtml).toContain('data-testid="training-objectives"');
  });

  it("renders ScorecardModal and generates self-contained offline HTML reports with zero external URLs", async () => {
    trainingController.startMission("tack-drill", { useCoachGhost: false });
    const card = (await trainingController.finishMission())!;

    const modalHtml = renderHtml(createElement(ScorecardModal));
    expect(modalHtml).toContain('data-testid="scorecard-modal"');
    expect(modalHtml).toContain('data-testid="scorecard-grade"');
    expect(modalHtml).toContain("Incomplete");
    expect(modalHtml).toContain('data-testid="btn-scorecard-export-html"');
    expect(modalHtml).toContain('data-testid="btn-scorecard-export-json"');
    expect(modalHtml).toContain('data-testid="btn-scorecard-retry"');

    const enReport = buildScorecardHtmlReport(card, "en", "Upwind Tack Drill");
    expect(enReport.toLowerCase()).toContain("<!doctype html>");
    expect(enReport).toContain("Upwind Tack Drill");
    expect(enReport).not.toMatch(/https?:\/\//i);

    const zhReport = buildScorecardHtmlReport(card, "zh-CN", "迎风抢风换舷专练");
    expect(zhReport).toContain("迎风抢风换舷专练");
    expect(zhReport).not.toMatch(/https?:\/\//i);
  });

  it("buildScorecardHtmlReport avoids raw missionId leak when dataset is missing and never borrows active harbor course for open-water-default", () => {
    // Active course is nearshore harbor, while scorecard belongs to open-water-default with no linked dataset.
    useAppStore.getState().setActiveCourse(getCoursePreset("nearshore-harbor"));

    const orphanCard = {
      id: "sc-orphan-1",
      missionId: "windward-leeward" as const,
      courseId: "open-water-default",
      vesselProfileId: "racer-11m" as const,
      completedAtMs: Date.UTC(2026, 6, 1, 12, 0, 0),
      durationSec: 45,
      distanceM: 0,
      completionStatus: "incomplete" as const,
      baseScore: 40,
      totalPenaltyPoints: 0,
      totalScore: 40,
      grade: "Incomplete" as const,
      meanPolarEfficiencyPct: null,
      validPolarRatio: 0,
      maxAbsRollRad: 0,
      dimensions: [],
      objectives: [],
      penalties: [],
    };

    const zhHtml = buildScorecardHtmlReport(orphanCard, "zh-CN");
    expect(zhHtml).not.toContain("windward-leeward");
    expect(zhHtml).toContain("开阔海域");
    expect(zhHtml).not.toContain("近岸防波堤训练港");
    expect(zhHtml).not.toContain("西防波堤");

    const enHtml = buildScorecardHtmlReport(orphanCard, "en");
    expect(enHtml).not.toContain("windward-leeward");
    expect(enHtml).toContain("Open Water");
    expect(enHtml).not.toContain("Nearshore Harbor");
  });
});

describe("CourseEditorModal helpers, custom course persistence, and rendering", () => {
  it("edits marks immutably, persists custom courses, and renders all 3 built-in venues", async () => {
    const repo = createMemoryVoyageRepository();
    const base = getCoursePreset("nearshore-harbor");
    let draft = createEditableCourseDraft(base);
    expect(draft.marks.length).toBe(base.marks.length);

    draft = addMarkToCourse(draft);
    expect(draft.marks.length).toBe(base.marks.length + 1);
    const addedId = draft.marks[draft.marks.length - 1]!.id;

    draft = updateMarkInCourse(draft, addedId, {
      label: "Training Turn",
      anchorX: 25,
      anchorZ: -60,
      roundingSide: "starboard",
    });
    const updated = draft.marks.find((m) => m.id === addedId)!;
    expect(updated.label).toBe("Training Turn");
    expect(updated.anchorX).toBe(25);
    expect(updated.roundingSide).toBe("starboard");

    draft = removeMarkFromCourse(draft, addedId);
    expect(draft.marks.length).toBe(base.marks.length);

    const custom = finalizeCustomCourse({ ...draft, name: "Harbor Custom Alpha" });
    expect(custom.presetId).toBe("custom");
    await persistCustomCourse(custom, repo);
    expect(useAppStore.getState().customCourses).toHaveLength(1);

    // Hydrate into a fresh store and verify custom course survives.
    useAppStore.setState(useAppStore.getInitialState(), true);
    const hydrated = await hydrateVoyageLibrary(repo);
    expect(hydrated.courseCount).toBe(1);
    expect(useAppStore.getState().customCourses[0]?.name).toBe("Harbor Custom Alpha");

    useAppStore.getState().setCourseEditorOpen(true);
    const html = renderHtml(createElement(CourseEditorModal));
    expect(html).toContain('data-testid="course-editor-modal"');
    expect(html).toContain('data-testid="btn-course-preset-windward-leeward"');
    expect(html).toContain('data-testid="btn-course-preset-triangle-regatta"');
    expect(html).toContain('data-testid="btn-course-preset-nearshore-harbor"');
    expect(html).toContain("Harbor Custom Alpha");

    await removeCustomCourse(custom.id, repo);
    expect(useAppStore.getState().customCourses).toHaveLength(0);
  });
});

describe("Ghost Boat, Multi-Vessel Comparison UI, Viewport layers, and M3 Demo Packs", () => {
  it("computes lead/lag delta and renders chart delta, comparison polar/SOG, library toggles, and 3D layer toggles", () => {
    // Heading north (0 rad -> forward is -Z): primary at z=-30 is 20m ahead of rival at z=-10.
    const ahead = computeLeadLagDelta(
      { x: 0, z: -30, headingRad: 0, sogMps: 4 },
      { x: 0, z: -10, sogMps: 4 },
    );
    expect(ahead.deltaMeters).toBeCloseTo(20, 6);
    expect(ahead.deltaSec).toBeCloseTo(5, 6);

    const behind = computeLeadLagDelta(
      { x: 0, z: 10, headingRad: 0, sogMps: 4 },
      { x: 0, z: -10, sogMps: 4 },
    );
    expect(behind.deltaMeters).toBeCloseTo(-20, 6);

    // Set up primary + comparison track & active multiVesselChannel slot.
    const rival = createDemoComparisonTrack();
    useAppStore.getState().setActiveDataset(builtin);
    useAppStore.getState().upsertPersistedDataset(rival);
    useAppStore.getState().toggleComparisonTrack({
      datasetId: rival.meta.id,
      label: rival.meta.name,
      alignment: "timestamp",
      isGhost: true,
    });
    useAppStore.getState().setGhostDatasetId(rival.meta.id);
    useAppStore.getState().setAnalyticsDrawerOpen(true);
    useAppStore.getState().setVoyageLibraryOpen(true);

    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({ x: 0, z: -30, headingRad: 0, sogMps: 4 }),
    );
    multiVesselChannel.setSlotMeta(0, {
      id: rival.meta.id,
      datasetId: rival.meta.id,
      label: rival.meta.name,
      color: "#f59e0b",
      isGhost: true,
      active: true,
    });
    multiVesselChannel.updateSlotPose(
      0,
      createNeutralTelemetryFrame({ x: 0, z: -10, headingRad: 0, sogMps: 4 }),
    );

    const chartHtml = renderHtml(createElement(TacticalChart2D));
    expect(chartHtml).toContain('data-testid="chart-lead-lag"');
    expect(chartHtml).toContain("+20m");

    const analyticsHtml = renderHtml(createElement(VoyageChartsDrawer));
    expect(analyticsHtml).toContain('data-testid="polar-comparison-legend"');
    expect(analyticsHtml).toContain('data-testid="series-comparison-sog"');

    const libraryHtml = renderHtml(createElement(VoyageLibraryDrawer));
    expect(libraryHtml).toContain(`data-testid="btn-voyage-compare-${rival.meta.id}"`);
    expect(libraryHtml).toContain(`data-testid="btn-voyage-ghost-${rival.meta.id}"`);

    const showcaseControlsHtml = renderHtml(createElement(ViewportControls));
    expect(showcaseControlsHtml).toContain('data-testid="btn-layers-popover"');

    useAppStore.getState().setViewMode("pro");
    const proControlsHtml = renderHtml(createElement(ViewportControls));
    expect(proControlsHtml).toContain('data-testid="btn-toggle-laylines"');
    expect(proControlsHtml).toContain('data-testid="btn-toggle-course"');

    // Demo Pack #1 overlays Demo Comparison Track with Built-in.
    useAppStore.setState(useAppStore.getInitialState(), true);
    useAppStore.getState().setActiveDataset(builtin);
    launchDemoPack("regatta");
    expect(useAppStore.getState().comparisonTracks).toHaveLength(1);
    expect(useAppStore.getState().ghostDatasetId).toBe(rival.meta.id);
    expect(useAppStore.getState().analyticsDrawerOpen).toBe(true);

    // Demo Pack #3 launches Windward-Leeward Training Assessment with Coach Ghost Boat.
    launchDemoPack("simulation");
    expect(useAppStore.getState().mode).toBe("training");
    expect(useAppStore.getState().activeMissionId).toBe("windward-leeward");
    expect(useAppStore.getState().comparisonTracks).toEqual([]);
    expect(useAppStore.getState().ghostDatasetId).toBe("coach-windward-leeward");
    expect(getVesselProfile(useAppStore.getState().vesselProfileId).id).toBe("racer-11m");
    expect(renderHtml(createElement(HudRoot))).toContain('data-testid="btn-open-courses"');
    expect(renderHtml(createElement(HudRoot))).toContain('data-testid="btn-open-missions"');
  });

  it("clears comparisonTracks on startMission, cleans up training state on mode leave, and preserves Demo Pack #1 -> #3 -> #1", () => {
    const rival = createDemoComparisonTrack();
    useAppStore.getState().setActiveDataset(builtin);

    // Demo Pack #1: primary is builtin, comparison/ghost is rival.
    launchDemoPack("regatta");
    expect(useAppStore.getState().activeDatasetId).toBe(builtin.meta.id);
    expect(useAppStore.getState().comparisonTracks.map((t) => t.datasetId)).toEqual([
      rival.meta.id,
    ]);

    // Demo Pack #3: switches to training, clears rival comparisonTracks, loads coach ghost.
    launchDemoPack("simulation");
    expect(useAppStore.getState().mode).toBe("training");
    expect(useAppStore.getState().comparisonTracks).toEqual([]);
    expect(useAppStore.getState().ghostDatasetId).toBe("coach-windward-leeward");
    expect(trainingController.getRuntime()).not.toBeNull();

    // Leaving training via switchMode("replay") resets training runtime, activeMissionId, missionStatus, and coach ghost.
    switchMode("replay");
    expect(useAppStore.getState().mode).toBe("replay");
    expect(useAppStore.getState().activeMissionId).toBeNull();
    expect(useAppStore.getState().missionStatus).toBe("idle");
    expect(useAppStore.getState().ghostDatasetId).toBeNull();
    expect(trainingController.getRuntime()).toBeNull();
    expect(multiVesselChannel.getActiveCount()).toBe(0);

    // Also verify selectTrackDataset and replayRecording clean up an active training mission.
    launchDemoPack("simulation");
    expect(selectTrackDataset(builtin.meta.id)).toBe(true);
    expect(useAppStore.getState().activeMissionId).toBeNull();
    expect(useAppStore.getState().ghostDatasetId).toBeNull();

    launchDemoPack("simulation");
    expect(replayRecording(builtin)).toBe(true);
    expect(useAppStore.getState().activeMissionId).toBeNull();
    expect(useAppStore.getState().ghostDatasetId).toBeNull();

    // Repeat Demo Pack #1 after #3: primary stays builtin (not clobbered by rival/coach) and rival remains distinct.
    launchDemoPack("regatta");
    expect(useAppStore.getState().activeDatasetId).toBe(builtin.meta.id);
    expect(useAppStore.getState().ghostDatasetId).toBe(rival.meta.id);
    expect(useAppStore.getState().activeDatasetId).not.toBe(useAppStore.getState().ghostDatasetId);
  });

  it("displays distinct names for rival & coach tracks and filters chart overlays in Live and active Replay", () => {
    const rival = createDemoComparisonTrack();
    const coach = createCoachReferenceTrack("windward-leeward");
    useAppStore.getState().setActiveDataset(builtin);
    useAppStore.getState().upsertPersistedDataset(rival);
    useAppStore.getState().upsertPersistedDataset(coach);
    useAppStore.getState().setVoyageLibraryOpen(true);

    const libraryHtml = renderHtml(createElement(VoyageLibraryDrawer));
    expect(libraryHtml).toContain("Tack, beam reach and mark rounding");
    expect(libraryHtml).toContain(rival.meta.name);
    expect(libraryHtml).toContain(coach.meta.name);

    const badgeHtml = renderHtml(createElement(DatasetSourceBadge));
    expect(badgeHtml).toContain(rival.meta.name);
    expect(badgeHtml).toContain(coach.meta.name);

    // Chart overlays return [] in Live mode and exclude activeDatasetId in Replay mode.
    const tracks = [
      {
        datasetId: builtin.meta.id,
        label: builtin.meta.name,
        color: "#38bdf8",
        alignment: "timestamp" as const,
        isGhost: false,
      },
      {
        datasetId: rival.meta.id,
        label: rival.meta.name,
        color: "#f59e0b",
        alignment: "timestamp" as const,
        isGhost: true,
      },
    ];
    const registry = [builtin, rival, coach];
    expect(
      selectChartOverlayDatasets("live", builtin.meta.id, registry, tracks, coach.meta.id),
    ).toEqual([]);
    const replayOverlays = selectChartOverlayDatasets(
      "replay",
      builtin.meta.id,
      registry,
      tracks,
      builtin.meta.id,
    );
    expect(replayOverlays.map((o) => o.id)).toEqual([rival.meta.id]);
  });
});

describe("Harbor course lifecycle across modes", () => {
  const harbor = getCoursePreset("nearshore-harbor");
  const activeCourseId = () => useAppStore.getState().activeCourse.id;
  const obstaclesVisible = () => {
    const { mode, activeCourse, activeDatasetMeta } = useAppStore.getState();
    return shouldRenderHarborObstacles({ mode, course: activeCourse, activeDatasetMeta });
  };
  const harborTake = (meta: Partial<TelemetryDataset["meta"]>): TelemetryDataset => ({
    ...builtin,
    meta: { ...builtin.meta, id: "harbor-take", name: "Harbor take", source: "recorded", ...meta },
  });

  beforeEach(() => {
    useAppStore.getState().setActiveDataset(builtin);
  });

  it.each([
    ["switchMode('live')", "live", () => switchMode("live")],
    ["the live demo pack", "live", () => launchDemoPack("live")],
    ["the regatta demo pack", "replay", () => launchDemoPack("regatta")],
    ["switchMode('replay')", "replay", () => switchMode("replay")],
    ["switchMode('simulation')", "simulation", () => switchMode("simulation")],
  ] as const)("leaves the training harbor behind on %s", (_, mode, leave) => {
    trainingController.startMission("harbor-approach");
    expect(activeCourseId()).toBe(harbor.id);
    expect(obstaclesVisible()).toBe(true);

    leave();
    expect(useAppStore.getState().mode).toBe(mode);
    expect(useAppStore.getState().activeCourse).toBe(DEFAULT_COURSE_SPEC);
    expect(obstaclesVisible()).toBe(false);
  });

  it.each(["live", "replay"] as const)(
    "clears a harbor picked in simulation when switching to %s, but keeps open-water courses",
    (mode) => {
      switchMode("simulation");
      useAppStore.getState().setActiveCourse(harbor);
      switchMode(mode);
      expect(activeCourseId()).toBe(DEFAULT_COURSE_SPEC.id);

      switchMode("simulation");
      const triangle = getCoursePreset("triangle-regatta");
      useAppStore.getState().setActiveCourse(triangle);
      switchMode(mode);
      expect(activeCourseId()).toBe(triangle.id);
    },
  );

  it("clears a harbor course when a live stream reconnects without a mode change", () => {
    liveController.startSimulated(5);
    useAppStore.getState().setActiveCourse(harbor);
    liveController.startSimulated(5);
    expect(useAppStore.getState().mode).toBe("live");
    expect(activeCourseId()).toBe(DEFAULT_COURSE_SPEC.id);
  });

  it("tags simulation takes with their course and restores it for replay", () => {
    switchMode("simulation");
    useAppStore.getState().setActiveCourse(harbor);
    startRecording();
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0, z: -90 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1, z: -88 }));
    finishRecording();
    const take = useAppStore.getState().recordedDataset!;
    expect(take.meta.courseId).toBe(harbor.id);

    switchMode("live");
    expect(activeCourseId()).toBe(DEFAULT_COURSE_SPEC.id);
    switchMode("replay");
    expect(useAppStore.getState().activeDatasetId).toBe(take.meta.id);
    expect(activeCourseId()).toBe(harbor.id);
    expect(obstaclesVisible()).toBe(true);

    expect(selectTrackDataset(builtin.meta.id)).toBe(true);
    expect(activeCourseId()).toBe(DEFAULT_COURSE_SPEC.id);
    expect(replayRecording(take)).toBe(true);
    expect(activeCourseId()).toBe(harbor.id);
    expect(replayRecording(builtin)).toBe(true);
    expect(activeCourseId()).toBe(DEFAULT_COURSE_SPEC.id);
  });

  it("restores tagged custom and built-in harbors, and drops untagged or unknown courses", () => {
    const custom = finalizeCustomCourse({ ...harbor, name: "My Harbor" });
    useAppStore.getState().saveCustomCourse(custom);
    const open = (meta: Partial<TelemetryDataset["meta"]>) => {
      useAppStore.getState().registerDataset(harborTake(meta));
      expect(selectTrackDataset("harbor-take")).toBe(true);
      return activeCourseId();
    };
    expect(open({ courseId: custom.id })).toBe(custom.id);
    expect(open({ courseId: "custom-course-deleted" })).toBe(DEFAULT_COURSE_SPEC.id);
    expect(
      open({ autoName: { kind: "mission", missionId: "harbor-approach", stamp: "10:00:00" } }),
    ).toBe(DEFAULT_COURSE_SPEC.id);
    expect(open({ courseId: harbor.id })).toBe(harbor.id);
    expect(obstaclesVisible()).toBe(true);
  });

  it("tags harbor missions and restores the harbor when a scorecard is inspected", async () => {
    const repo = createMemoryVoyageRepository();
    const ctrl = createTrainingController(() => repo);
    ctrl.startMission("harbor-approach", { useCoachGhost: false });
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0, z: -95 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1, z: -92 }));
    const card = (await ctrl.finishMission())!;
    expect((await repo.get(card.datasetId!))?.meta.courseId).toBe(harbor.id);

    switchMode("live");
    expect(activeCourseId()).toBe(DEFAULT_COURSE_SPEC.id);
    expect(ctrl.inspectScorecardInReplay(card)).toBe(true);
    expect(useAppStore.getState().mode).toBe("replay");
    expect(activeCourseId()).toBe(harbor.id);
    expect(obstaclesVisible()).toBe(true);
  });

  it("restores the scorecard course for a voyage saved without a courseId", async () => {
    const ctrl = createTrainingController(() => createMemoryVoyageRepository());
    ctrl.startMission("heavy-weather", { useCoachGhost: false });
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0 }));
    const card = (await ctrl.finishMission())!;
    const saved = useAppStore.getState().datasetRegistry.find((d) => d.meta.id === card.datasetId)!;
    const { courseId, ...untagged } = saved.meta;
    expect(courseId).toBe("course-triangle-regatta");
    useAppStore.getState().upsertPersistedDataset({ ...saved, meta: untagged });

    expect(ctrl.inspectScorecardInReplay(card)).toBe(true);
    expect(activeCourseId()).toBe("course-triangle-regatta");
  });

  it("shows a custom harbor's obstacles for a scorecard voyage saved without a courseId", async () => {
    const custom = finalizeCustomCourse({ ...harbor, name: "My Harbor" });
    expect(custom.presetId).toBe("custom");
    useAppStore.getState().saveCustomCourse(custom);
    const ctrl = createTrainingController(() => createMemoryVoyageRepository());
    ctrl.startMission("tack-drill", { useCoachGhost: false, courseOverride: custom });
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0, z: -95 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1, z: -92 }));
    const card = (await ctrl.finishMission())!;
    expect(card.courseId).toBe(custom.id);
    const saved = useAppStore.getState().datasetRegistry.find((d) => d.meta.id === card.datasetId)!;
    const { courseId: _courseId, ...untagged } = saved.meta;
    const legacy: TelemetryDataset = { ...saved, meta: untagged };
    useAppStore.setState(({ datasetRegistry }) => ({
      datasetRegistry: datasetRegistry.map((d) => (d.meta.id === legacy.meta.id ? legacy : d)),
      recordedDataset: null,
    }));
    switchMode("simulation");
    startRecording();
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0 }));
    finishRecording();
    const simulationTake = useAppStore.getState().recordedDataset!;
    expect(simulationTake.meta.id).not.toBe(card.datasetId);
    switchMode("live");

    expect(ctrl.inspectScorecardInReplay(card, 0.5)).toBe(true);
    expect(activeCourseId()).toBe(custom.id);
    expect(obstaclesVisible()).toBe(true);
    expect(useAppStore.getState().playback.timeSec).toBe(0.5);
    expect(useAppStore.getState().activeDatasetMeta?.courseId).toBe(custom.id);
    expect(useAppStore.getState().recordedDataset).toBe(simulationTake);

    // The course stays with the voyage when it is reopened from the track list.
    expect(selectTrackDataset(builtin.meta.id)).toBe(true);
    expect(selectTrackDataset(card.datasetId!)).toBe(true);
    expect(activeCourseId()).toBe(custom.id);
    expect(obstaclesVisible()).toBe(true);

    // A new take replaces only the previous take, never the inspected voyage.
    switchMode("simulation");
    startRecording();
    const registryIds = useAppStore.getState().datasetRegistry.map((d) => d.meta.id);
    expect(registryIds).toContain(card.datasetId);
    expect(registryIds).not.toContain(simulationTake.meta.id);
    expect(ctrl.inspectScorecardInReplay(card)).toBe(true);
    expect(activeCourseId()).toBe(custom.id);
    expect(useAppStore.getState().recordedDataset).toBeNull();
  });

  it("moves an embedded handoff to the spawn and drops the old track on entering simulation", () => {
    useAppStore.getState().setActiveCourse(harbor);
    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 8, x: 30, vx: 3 }));
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        timestampSec: 9,
        x: 32,
        z: 2,
        vx: 3,
        sogMps: 3,
        rudderAngleRad: 0.1,
        trueWindSpeedMps: 7,
      }),
    );
    switchMode("simulation");
    const { handoffPose, wind } = useAppStore.getState();
    expect(handoffPose).toMatchObject({ x: 0, z: -95, vx: 0, vz: 0, rudderAngleRad: 0.1 });
    expect(wind.trueWindSpeedMps).toBe(7);
    expect(telemetryChannel.size).toBe(1);
    expect(telemetryChannel.getLiveFrame()).toMatchObject({
      timestampSec: 9,
      x: 0,
      z: -95,
      vx: 0,
      sogMps: 0,
    });
  });

  it.each(["live", "replay"] as const)(
    "starts a simulation at the harbor entrance when a harbor is applied in %s",
    (mode) => {
      if (mode === "live") liveController.startSimulated(5);
      telemetryChannel.publishFrame(
        createNeutralTelemetryFrame({ timestampSec: 9, x: 30.5, z: 2.2, vx: 3 }),
      );
      const { simResetVersion } = useAppStore.getState();
      applyCourseWithModeGuard(harbor);

      const state = useAppStore.getState();
      expect(state.mode).toBe("simulation");
      expect(state.activeCourse).toBe(harbor);
      expect(state.liveStatus).toBe("disconnected");
      expect(state.simResetVersion).toBe(simResetVersion + 1);
      expect(state.handoffPose).toMatchObject({ x: 0, z: -95, headingRad: Math.PI, vx: 0, vz: 0 });
      expect(telemetryChannel.getLiveFrame()).toMatchObject({ x: 0, z: -95, vx: 0 });
      expect(telemetryChannel.size).toBe(1);
      const racer = getVesselProfile("racer-11m");
      expect(doesHullOverlapAnyObstacle(state.handoffPose!, racer, harbor.obstacles)).toBeNull();
    },
  );

  it("applies open-water courses, and any course in a physics mode, without a mode change", () => {
    const triangle = getCoursePreset("triangle-regatta");
    applyCourseWithModeGuard(triangle);
    expect(useAppStore.getState()).toMatchObject({ mode: "replay", activeCourse: triangle });

    switchMode("simulation");
    const { handoffPose, simResetVersion } = useAppStore.getState();
    applyCourseWithModeGuard(harbor);
    expect(useAppStore.getState()).toMatchObject({
      mode: "simulation",
      activeCourse: harbor,
      handoffPose,
      simResetVersion,
    });
  });
});

describe("Final adversarial regression suite (#68)", () => {
  it("1a: imported -> startMission -> frame -> switchMode('replay') preserves preferredReplayDatasetId and saves no junk recording", () => {
    const imported: TelemetryDataset = {
      meta: {
        id: "imported-csv-custom-1a",
        name: "My Imported Voyage",
        source: "imported-csv",
        durationSec: 20,
        frameCount: 2,
        originGeo: null,
      },
      fieldProvenance: createDefaultFieldProvenance("measured"),
      frames: [
        createNeutralTelemetryFrame({ timestampSec: 0, sogMps: 4 }),
        createNeutralTelemetryFrame({ timestampSec: 20, sogMps: 4 }),
      ],
    };

    useAppStore.getState().setActiveDataset(builtin);
    expect(loadImported(imported)).toBe(true);
    expect(useAppStore.getState().preferredReplayDatasetId).toBe(imported.meta.id);

    trainingController.startMission("tack-drill", { useCoachGhost: false });
    expect(useAppStore.getState().isRecording).toBe(true);
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1, sogMps: 3 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 2, sogMps: 3.5 }));

    const beforeIds = new Set(useAppStore.getState().datasetRegistry.map((d) => d.meta.id));
    switchMode("replay");

    const after = useAppStore.getState();
    expect(after.mode).toBe("replay");
    expect(after.isRecording).toBe(false);
    expect(recordingBuffer.isRecording()).toBe(false);
    expect(recordingBuffer.getCount()).toBe(0);
    expect(after.preferredReplayDatasetId).toBe(imported.meta.id);
    expect(after.activeDatasetId).toBe(imported.meta.id);
    expect(after.recordedDataset).toBeNull();
    // No junk "Recorded simulation" voyage added to registry.
    const added = after.datasetRegistry.filter((d) => !beforeIds.has(d.meta.id));
    expect(added).toEqual([]);
  });

  it("1c: sim isRecording -> startMission preserves the active simulation take before starting mission", () => {
    useAppStore.getState().setActiveDataset(builtin);
    switchMode("simulation");
    startRecording();
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0, sogMps: 5 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1, sogMps: 5.5 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 2, sogMps: 6 }));

    trainingController.startMission("tack-drill", { useCoachGhost: false });

    const state = useAppStore.getState();
    expect(state.mode).toBe("training");
    expect(state.isRecording).toBe(true);
    expect(state.recordedDataset).not.toBeNull();
    expect(state.recordedDataset!.meta.source).toBe("recorded");
    expect(state.recordedDataset!.frames).toHaveLength(3);
    expect(state.datasetRegistry.some((d) => d.meta.id === state.recordedDataset!.meta.id)).toBe(
      true,
    );
  });

  it("2a: double finishMission() (concurrent and sequential) creates only 1 voyage and 1 scorecard", async () => {
    const repo = createMemoryVoyageRepository();
    const ctrl = createTrainingController(() => repo);

    ctrl.startMission("tack-drill", { useCoachGhost: false });
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0, sogMps: 4 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1, sogMps: 4.5 }));

    const [first, second] = await Promise.all([ctrl.finishMission(), ctrl.finishMission()]);
    expect(first).not.toBeNull();
    expect(second).toBeNull();

    // Closing the modal and clicking finish a third time on the same run must also be ignored.
    useAppStore.getState().setScorecardModalOpen(false);
    const third = await ctrl.finishMission();
    expect(third).toBeNull();

    expect((await repo.list()).length).toBe(1);
    expect((await repo.listScorecards()).length).toBe(1);
    expect(useAppStore.getState().scorecardHistory).toHaveLength(1);
  });

  it("2b: leaving Training during a pending persistVoyage does not pop ScorecardModal or corrupt missionStatus", async () => {
    const baseRepo = createMemoryVoyageRepository();
    let releaseSave!: () => void;
    const saveStarted = new Promise<void>((resolve) => {
      const originalSave = baseRepo.save.bind(baseRepo);
      vi.spyOn(baseRepo, "save").mockImplementation(async (dataset) => {
        resolve();
        await new Promise<void>((done) => {
          releaseSave = done;
        });
        return originalSave(dataset);
      });
    });

    const ctrl = createTrainingController(() => baseRepo as ResilientVoyageRepository);
    ctrl.startMission("tack-drill", { useCoachGhost: false });
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0, sogMps: 4 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1, sogMps: 4.5 }));

    const finishPromise = ctrl.finishMission();
    await saveStarted;

    // User switches out of Training to Replay while persistVoyage is still pending.
    ctrl.leaveTraining();
    useAppStore.getState().setMode("replay");
    expect(useAppStore.getState().mode).toBe("replay");
    expect(useAppStore.getState().missionStatus).toBe("idle");

    releaseSave();
    await finishPromise;

    const after = useAppStore.getState();
    expect(after.mode).toBe("replay");
    expect(after.missionStatus).toBe("idle");
    expect(after.scorecardModalOpen).toBe(false);
  });

  it("3: liveController.connect() while recording finalizes the prior live take before switching streams", async () => {
    const repo = createMemoryVoyageRepository();
    const fakePort: TelemetryStreamPort = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      onFrame: vi.fn(() => () => undefined),
      onStatus: vi.fn(() => () => undefined),
      getStatus: () => "connected",
      getStats: () => DEFAULT_LIVE_STREAM_STATS,
    };
    const ctrl = createLiveStreamController(
      () => fakePort,
      () => repo,
    );

    ctrl.connect({ protocol: "simulated", simulatedHz: 5 });
    ctrl.startLiveRecording();
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 10, x: 1, sogMps: 3 }));
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 11, x: 2, sogMps: 4 }));
    expect(useAppStore.getState().isRecording).toBe(true);

    // Reconnecting / switching streams while recording must finalize the prior live take first.
    ctrl.connect({ protocol: "signalk", url: "ws://localhost:3000/signalk/v1/stream" });

    expect(useAppStore.getState().isRecording).toBe(false);
    expect(recordingBuffer.isRecording()).toBe(false);
    const saved = useAppStore.getState().recordedDataset;
    expect(saved).not.toBeNull();
    expect(saved!.frames).toHaveLength(2);
    expect(saved!.frames[0]!.x).toBe(1);
    expect(saved!.frames[1]!.x).toBe(2);

    // Allow microtask persistVoyage to complete and verify it landed in repository.
    await vi.waitFor(async () => {
      expect((await repo.list()).length).toBe(1);
    });
  });

  it("4: VoyageChartsDrawer computes a shared Y-axis scale for primary and comparison SOG series", () => {
    const vessel = getVesselProfile("racer-11m");
    const slowDs: TelemetryDataset = {
      meta: {
        id: "slow-sog",
        name: "Slow",
        source: "recorded",
        durationSec: 10,
        frameCount: 2,
        originGeo: null,
      },
      fieldProvenance: createDefaultFieldProvenance("measured"),
      frames: [
        createNeutralTelemetryFrame({ timestampSec: 0, sogMps: 2.0 }),
        createNeutralTelemetryFrame({ timestampSec: 10, sogMps: 2.0 }),
      ],
    };
    const fastDs: TelemetryDataset = {
      meta: {
        id: "fast-sog",
        name: "Fast",
        source: "recorded",
        durationSec: 10,
        frameCount: 2,
        originGeo: null,
      },
      fieldProvenance: createDefaultFieldProvenance("measured"),
      frames: [
        createNeutralTelemetryFrame({ timestampSec: 0, sogMps: 6.0 }),
        createNeutralTelemetryFrame({ timestampSec: 10, sogMps: 6.0 }),
      ],
    };

    const slowPts = computeVoyageAnalytics(slowDs, vessel).points;
    const fastPts = computeVoyageAnalytics(fastDs, vessel).points;
    const extractSog = (pt: { readonly sogMps: number }) => pt.sogMps;

    const shared = computeSeriesBounds([slowPts, fastPts], extractSog, 0, 10);
    expect(shared.hasValues).toBe(true);
    expect(shared.minVal).toBeCloseTo(2.0, 5);
    expect(shared.maxVal).toBeCloseTo(6.0, 5);

    const slowPath = buildSeriesPaths(slowPts, extractSog, 0, 10, shared);
    const fastPath = buildSeriesPaths(fastPts, extractSog, 0, 10, shared);
    // In SVG coordinates, larger Y is lower on screen: slow boat (2 m/s) MUST plot below fast boat (6 m/s).
    const parseFirstY = (d: string) => Number(d.split(" ")[1]);
    expect(parseFirstY(slowPath.pathD)).toBeGreaterThan(parseFirstY(fastPath.pathD));
  });

  it("D7/D9/Portal helpers: switchMode closes drawers, canvas labels clamp cleanly, and ViewportPopover flips/clamps", () => {
    // D7: switchMode closes voyageLibraryOpen when leaving replay/live and trainingPanelOpen when leaving training.
    useAppStore.getState().setActiveDataset(builtin);
    useAppStore.getState().setVoyageLibraryOpen(true);
    useAppStore.getState().setAnalyticsDrawerOpen(true);
    switchMode("simulation");
    expect(useAppStore.getState().voyageLibraryOpen).toBe(false);
    expect(useAppStore.getState().analyticsDrawerOpen).toBe(false);

    switchMode("training");
    useAppStore.getState().setTrainingPanelOpen(true);
    switchMode("replay");
    expect(useAppStore.getState().trainingPanelOpen).toBe(false);

    // D9: Canvas buoy/mark labels flip left at right edge and stay clear of bottom lead/lag badge.
    const rightEdge = clampCanvasLabelPosition(295, 175, 90, 308, 180);
    expect(rightEdge.x).toBeGreaterThanOrEqual(8);
    expect(rightEdge.x + 90).toBeLessThanOrEqual(308 - 8);
    expect(rightEdge.y).toBeLessThanOrEqual(180 - 30);

    const leftEdge = clampCanvasLabelPosition(2, 4, 60, 308, 180);
    expect(leftEdge.x).toBeGreaterThanOrEqual(8);
    expect(leftEdge.y).toBeGreaterThanOrEqual(12);

    // Portal popover flips bottom -> top when near bottom edge and clamps right edge strictly inside padding.
    const bottomFlip = computePopoverPosition(
      { left: 1200, top: 680, width: 40, height: 20 },
      240,
      120,
      1280,
      720,
      "bottom",
      "start",
      6,
      8,
    );
    expect(bottomFlip.side).toBe("top");
    expect(bottomFlip.left + 240).toBeLessThanOrEqual(1280 - 8);
    expect(bottomFlip.top).toBeGreaterThanOrEqual(8);
    expect(bottomFlip.top + 120).toBeLessThanOrEqual(720 - 8);
  });
});
