import { describe, expect, it } from "vitest";
import {
  DEFAULT_COURSE_SPEC,
  createHarborObstacle,
  type CourseSpec,
  type MissionScorecard,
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

function makeScorecard(overrides: Partial<MissionScorecard> = {}): MissionScorecard {
  return {
    id: "sc-2026-001",
    missionId: "windward-leeward",
    vesselProfileId: "racer-11m",
    courseId: "windward-leeward",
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
        labelKey: "training.dim.courseCompletion",
        weightPct: 40,
        score: 100,
        weightedPoints: 40,
      },
      {
        id: "polar",
        labelKey: "training.dim.polarEfficiency",
        weightPct: 35,
        score: 92,
        weightedPoints: 32.2,
      },
      {
        id: "handling",
        labelKey: "training.dim.maneuverQuality",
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
  it("produces a completely self-contained printable HTML5 document with zero external URLs", () => {
    const dataset = createBuiltinTrackGenerator().generate(2026);
    const analytics = computeVoyageAnalytics(dataset, getVesselProfile("racer-11m"));
    const scorecard = makeScorecard();
    const harborCourse: CourseSpec = {
      ...DEFAULT_COURSE_SPEC,
      id: "nearshore-harbor",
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

    const html = exportScorecardHtml(scorecard, dataset, analytics, "en", {
      course: harborCourse,
    });

    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("@media print");
    expect(html).toContain("@page");
    // Strictly zero external resource links or scripts
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/<script\b/i);
    expect(html).not.toMatch(/<link\b/i);
    // Core sections and figures present
    expect(html).toContain("Windward-Leeward Mark Rounding");
    expect(html).toContain("86.5");
    expect(html).toContain("Grade A");
    expect(html).toContain("91.2%");
    expect(html).toContain("Buoy Collision");
    expect(html).toContain("mark-windward");
    expect(html).toContain("-10.0");
    expect(html).toContain("<svg ");
    expect(html).toContain("<polyline ");
    expect(html).toContain("Qingdao Training Harbor");
  });

  it("supports zh-CN localization and null polar efficiency without NaN/Infinity", () => {
    const scorecard = makeScorecard({
      missionId: "harbor-approach",
      completionStatus: "incomplete",
      totalScore: 48.0,
      grade: "Incomplete",
      meanPolarEfficiencyPct: null,
      penalties: [],
    });

    const html = exportScorecardHtml(scorecard, null, null, "zh-CN");
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain("近岸防波堤出港与靠泊避碰");
    expect(html).toContain("未通过 · 未完成");
    expect(html).not.toContain("Incomplete");
    expect(html).toContain("全程零违规、零碰撞扣分");
    expect(html).toContain("—");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
    expect(html).not.toMatch(/https?:\/\//i);
  });

  it("localizes all real evaluateMissionRun dimension/objective keys and track metadata in zh-CN", () => {
    const spec = getMissionSpec("windward-leeward");
    const course = getCoursePreset("windward-leeward");
    const vessel = getVesselProfile(spec.vesselProfileId);
    const dataset = createCoachReferenceTrack("windward-leeward");
    const analytics = computeVoyageAnalytics(dataset, vessel);
    const scorecard = evaluateMissionRun(spec, dataset.frames, [], null, vessel, { course });

    const html = exportScorecardHtml(scorecard, dataset, analytics, "zh-CN", { course });

    expect(html).toContain("航线与目标完成度");
    expect(html).toContain("Polar 极速效率");
    expect(html).toContain("VMG 与战术节奏");
    expect(html).toContain("安全控船与配平");
    expect(html).toContain("换舷操作质量");
    expect(html).toContain("正向穿越起航门");
    expect(html).toContain("合规绕过上风标");
    expect(html).toContain("合规绕过下风标");
    expect(html).toContain("穿越终点门完赛");
    expect(html).toContain("<strong>航迹:</strong>");

    // Zero leaked English labels in zh-CN report
    expect(html).not.toContain("<strong>Track:</strong>");
    expect(html).not.toContain("Course Completion");
    expect(html).not.toContain("Cross Start Gate");
    expect(html).not.toContain("Round Windward");
    expect(html).not.toContain("Incomplete");
    expect(html).not.toMatch(/https?:\/\//i);
  });

  it("strictly HTML-escapes untrusted strings to prevent XSS injection", () => {
    const xss = '<script>alert("xss")</script><img src=x onerror="evil()">';
    expect(escapeHtml(xss)).not.toContain("<script>");
    const dataset = createBuiltinTrackGenerator().generate(2026);
    const maliciousDataset = {
      ...dataset,
      meta: { ...dataset.meta, name: xss },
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

    const html = exportScorecardHtml(scorecard, maliciousDataset, null, "en", {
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
