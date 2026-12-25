import { describe, expect, it } from "vitest";
import {
  DEFAULT_COURSE_SPEC,
  createHarborObstacle,
  type AppLocale,
  type CourseSpec,
  type MissionScorecard,
  type ReportLocalizer,
} from "@/contracts";
import {
  computeVoyageAnalytics,
  evaluateMissionRun,
  getCoursePreset,
  getMissionSpec,
  getVesselProfile,
} from "@/domain";
import { createBuiltinTrackGenerator } from "../builtinTrack";
import { createCoachReferenceTrack } from "../coachTracks";
import { escapeHtml, exportScorecardHtml, exportScorecardJson } from "../reportExporter";

function createTestLocalizer(
  locale: AppLocale = "en",
  overrides: Partial<ReportLocalizer> = {},
): ReportLocalizer {
  const strings = {
    titlePrefix: "TEST-TITLE",
    subtitle: "TEST-SUBTITLE",
    completed: "DONE-STATUS",
    incomplete: "OPEN-STATUS",
    baseScore: "BASE-LBL",
    penaltiesDeducted: "PEN-LBL",
    vessel: "VESSEL-LBL",
    course: "COURSE-LBL",
    track: "TRACK-LBL",
    completedAt: "AT-LBL",
    kpiSection: "KPI-SECTION",
    duration: "DUR-LBL",
    distance: "DIST-LBL",
    meanSog: "MEAN-SOG",
    maxSog: "MAX-SOG",
    meanPolar: "MEAN-POLAR",
    polarCoverage: "POLAR-COV",
    maxHeel: "MAX-HEEL",
    maneuversCount: "MANEUVERS-CNT",
    dimensionsSection: "DIM-SECTION",
    objectivesSection: "OBJ-SECTION",
    trackSection: "TRACK-SECTION",
    polarSection: "POLAR-SECTION",
    maneuversSection: "MANEUVER-SECTION",
    penaltiesSection: "PENALTY-SECTION",
    noTrackData: "NO-TRACK",
    noPolarData: "NO-POLAR",
    noManeuvers: "NO-MANEUVERS",
    noPenalties: "NO-PENALTIES",
    colTime: "COL-TIME",
    colKind: "COL-KIND",
    colTransition: "COL-TRANS",
    colPreSpeed: "COL-PRE",
    colMinSpeed: "COL-MIN",
    colLoss: "COL-LOSS",
    colRecovery: "COL-REC",
    colTarget: "COL-TARGET",
    colPoints: "COL-PTS",
    tack: "TACK-WORD",
    gybe: "GYBE-WORD",
    port: "PORT-WORD",
    starboard: "STBD-WORD",
    pending: "PENDING-WORD",
    pass: "PASS-WORD",
    miss: "MISS-WORD",
    required: "REQ-WORD",
    optional: "OPT-WORD",
    footerNote: "FOOTER-NOTE",
    boundaryTargetTemplate: "{{course}} BOUND",
    noGoTargetLabel: "NO-GO-TARGET",
    twsLabel: "TWS-LBL",
  };
  const units = {
    speed: { knots: "KT-UNIT", mps: "MPS-UNIT", kmh: "KMH-UNIT" },
    distanceNm: "NM-UNIT",
    distanceM: "M-UNIT",
    seconds: "SEC-UNIT",
    frames: "FRM-UNIT",
    magSuffix: "MAG-UNIT",
    cardinals: { N: "NORTH-C", E: "EAST-C", S: "SOUTH-C", W: "WEST-C" },
    colon: ":: ",
  };

  return {
    locale,
    strings,
    units,
    resolveVesselName: (vesselId) => `VESSEL:${vesselId}`,
    resolveMissionTitle: (missionId) => `MISSION:${missionId}`,
    resolveCourseName: (course) => `COURSE:${course.name || course.id}`,
    resolveCourseNameById: (courseId) => `COURSE_ID:${courseId}`,
    resolveDatasetDisplayName: (meta) => `DATASET:${meta.name}`,
    resolveGradeLabel: (grade) => `GRADE:${grade}`,
    resolveDimensionLabel: (key) => `DIM:${key}`,
    resolveObjectiveLabel: (key) => `OBJ:${key}`,
    resolvePenaltyLabel: (kind) => `PENALTY:${kind}`,
    resolveCollisionTargetLabel: (kind, targetId) => `TARGET:${kind}:${targetId}`,
    resolveMarkLabel: (mark) => `MARK:${mark.label || mark.id}`,
    formatSeconds: (sec, fractionDigits = 1) => `${sec.toFixed(fractionDigits)} SEC-UNIT`,
    formatDuration: (sec) => `${Math.round(sec)} DUR-UNIT`,
    ...overrides,
  };
}

function makeScorecard(overrides: Partial<MissionScorecard> = {}): MissionScorecard {
  return {
    id: "sc-2026-001",
    missionId: "windward-leeward",
    vesselProfileId: "racer-11m",
    courseId: "course-windward-leeward",
    completedAtMs: Date.UTC(2026, 5, 18, 14, 30, 0),
    durationSec: 60,
    distanceM: 215.4,
    completionStatus: "completed",
    totalScore: 86.5,
    grade: "A",
    baseScore: 96.5,
    totalPenaltyPoints: 10,
    meanPolarEfficiencyPct: 91.2,
    validPolarRatio: 0.94,
    maxAbsRollRad: 0.38,
    dimensions: [
      {
        id: "course",
        labelKey: "scorecard.dim.courseCompletion",
        weightPct: 40,
        score: 100,
        weightedPoints: 40,
      },
      {
        id: "polar",
        labelKey: "scorecard.dim.polarEfficiency",
        weightPct: 35,
        score: 92,
        weightedPoints: 32.2,
      },
      {
        id: "handling",
        labelKey: "scorecard.dim.maneuverQuality",
        weightPct: 25,
        score: 97.2,
        weightedPoints: 24.3,
      },
    ],
    penalties: [
      {
        id: "pen-1",
        kind: "buoy",
        points: 10,
        timestampSec: 24.5,
        targetId: "mark-windward",
      },
    ],
    objectives: [
      {
        id: "start",
        labelKey: "training.obj.crossStartGate",
        required: true,
        completed: true,
      },
      {
        id: "round-w",
        labelKey: "training.obj.roundWindward",
        required: true,
        completed: true,
        currentValue: 1,
        targetValue: 1,
      },
    ],
    datasetId: "builtin-2026",
    ...overrides,
  };
}

describe("exportScorecardHtml", () => {
  it("produces a self-contained printable HTML5 document driven strictly by the injected ReportLocalizer", () => {
    const dataset = createBuiltinTrackGenerator().generate(2026);
    const analytics = computeVoyageAnalytics(dataset, getVesselProfile("racer-11m"));
    const scorecard = makeScorecard();
    const harborCourse: CourseSpec = {
      ...DEFAULT_COURSE_SPEC,
      id: "custom-qingdao-harbor",
      name: "Qingdao Training Harbor",
      presetId: "nearshore-harbor",
      startGate: { port: { x: -20, z: 10 }, starboard: { x: 20, z: 10 } },
      finishGate: { port: { x: -20, z: -80 }, starboard: { x: 20, z: -80 } },
      obstacles: [
        createHarborObstacle({
          id: "bw-north",
          label: "North Breakwater",
          kind: "breakwater",
          x: -60,
          z: -40,
          halfWidthM: 6,
          halfLengthM: 45,
          heightM: 4,
          yawRad: 0.2,
        }),
      ],
    };

    const localizer = createTestLocalizer("en");
    const html = exportScorecardHtml(scorecard, dataset, analytics, localizer, {
      course: harborCourse,
    });

    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("@media print");
    expect(html).toContain("@page");
    // Strictly zero external resource links or scripts
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<link\b/i);
    // All text flows from the injected ReportLocalizer (zero hardcoded dictionary strings)
    expect(html).toContain("TEST-TITLE");
    expect(html).toContain("MISSION:windward-leeward");
    expect(html).toContain("VESSEL:racer-11m");
    expect(html).toContain("COURSE:Qingdao Training Harbor");
    expect(html).toContain("GRADE:A · DONE-STATUS");
    expect(html).toContain("60 DUR-UNIT");
    expect(html).toContain("PENALTY:buoy");
    expect(html).toContain("TARGET:buoy:mark-windward");
    expect(html).toContain("MARK:Windward Mark");
    expect(html).toContain("DIM:scorecard.dim.courseCompletion");
    expect(html).toContain("OBJ:training.obj.crossStartGate");
    expect(html).toContain("NORTH-C");
    expect(html).toContain("KT-UNIT");
    expect(html).toContain("TWS-LBL ");
    expect(html).toContain("FOOTER-NOTE");
    expect(html).toContain("86.5");
    expect(html).toContain("91.2%");
    expect(html).toContain("-10.0");
    expect(html).toContain("<svg ");
    expect(html).toContain("<polyline ");
    expect(html).toContain("UTC");
  });

  it("changes all rendered copy when a different ReportLocalizer dictionary is injected", () => {
    const scorecard = makeScorecard({
      missionId: "harbor-approach",
      courseId: "course-nearshore-harbor",
      completionStatus: "incomplete",
      totalScore: 48.0,
      grade: "Incomplete",
      meanPolarEfficiencyPct: null,
      penalties: [],
    });

    const altLocalizer = createTestLocalizer("zh-CN", {
      resolveMissionTitle: () => "ALT-MISSION",
      resolveVesselName: () => "ALT-VESSEL",
      resolveCourseNameById: () => "ALT-COURSE",
      resolveGradeLabel: () => "OPEN-STATUS",
      formatDuration: (sec) => `${Math.round(sec)} ALT-DUR`,
    });

    const html = exportScorecardHtml(scorecard, null, null, altLocalizer);
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain("ALT-MISSION");
    expect(html).toContain("ALT-VESSEL");
    expect(html).toContain("ALT-COURSE");
    // When gradeLabel === statusLabel, pill avoids duplicating the status
    expect(html).toContain(">OPEN-STATUS<");
    expect(html).not.toContain("OPEN-STATUS · OPEN-STATUS");
    expect(html).toContain("NO-PENALTIES");
    expect(html).toContain("NO-TRACK");
    expect(html).toContain("NO-POLAR");
    expect(html).toContain("48.0");
    expect(html).toContain("—");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
    expect(html).not.toMatch(/https?:\/\//i);
  });

  it("honors speedUnit across KPI cards, maneuvers, and polar SVG", () => {
    const spec = getMissionSpec("windward-leeward");
    const course = getCoursePreset("windward-leeward");
    const vessel = getVesselProfile(spec.vesselProfileId);
    const dataset = createCoachReferenceTrack("windward-leeward");
    const analytics = computeVoyageAnalytics(dataset, vessel);
    const scorecard = evaluateMissionRun(spec, dataset.frames, [], null, vessel, { course });

    const localizer = createTestLocalizer("en");
    const htmlMps = exportScorecardHtml(scorecard, dataset, analytics, localizer, {
      course,
      speedUnit: "mps",
    });
    expect(htmlMps).toContain("MPS-UNIT");
    expect(htmlMps).not.toContain("KT-UNIT");

    const htmlKmh = exportScorecardHtml(scorecard, dataset, analytics, localizer, {
      course,
      speedUnit: "kmh",
    });
    expect(htmlKmh).toContain("KMH-UNIT");
    expect(htmlKmh).not.toContain("KT-UNIT");
  });

  it("strictly HTML-escapes untrusted strings returned by inputs or localizer to prevent XSS", () => {
    const xss = '<script>alert("xss")</script><img src=x onerror="evil()">';
    expect(escapeHtml(xss)).not.toContain("<script>");
    const dataset = createBuiltinTrackGenerator().generate(2026);
    const maliciousDataset = {
      ...dataset,
      meta: {
        ...dataset.meta,
        id: "custom-xss-track",
        source: "recorded" as const,
        name: xss,
      },
    };
    const scorecard = makeScorecard({
      id: `sc-${xss}`,
      courseId: xss,
      penalties: [
        {
          id: "p-xss",
          kind: "dock",
          points: 20,
          timestampSec: 12,
          targetId: xss,
        },
      ],
    });

    const html = exportScorecardHtml(scorecard, maliciousDataset, null, createTestLocalizer("en"), {
      missionTitle: xss,
      course: {
        ...DEFAULT_COURSE_SPEC,
        name: xss,
        marks: [
          {
            ...DEFAULT_COURSE_SPEC.marks[0]!,
            label: xss,
          },
        ],
      },
    });

    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
  });
});

describe("exportScorecardJson", () => {
  it("exports versioned JSON and rejects nonfinite scorecard metrics", () => {
    const scorecard = makeScorecard();
    const json = exportScorecardJson(scorecard);
    const parsed = JSON.parse(json) as { schemaVersion: number; scorecard: MissionScorecard };
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.scorecard).toEqual(scorecard);

    expect(() => exportScorecardJson(makeScorecard({ totalScore: Number.NaN }))).toThrow(Error);
  });
});
