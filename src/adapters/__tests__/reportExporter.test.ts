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
  it("produces a completely self-contained printable HTML5 document with zero external URLs", () => {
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
    expect(html).toContain("Windward-Leeward Race");
    expect(html).toContain("11m Racing Keelboat");
    expect(html).toContain("86.5");
    expect(html).toContain("A · Completed");
    expect(html).toContain("91.2%");
    expect(html).toContain("Buoy contact");
    expect(html).toContain("Windward Mark");
    expect(html).toContain("-10.0");
    expect(html).toContain("<svg ");
    expect(html).toContain("<polyline ");
    expect(html).toContain("Qingdao Training Harbor");
    expect(html).toContain("UTC");
  });

  it("supports zh-CN localization and null polar efficiency without NaN/Infinity", () => {
    const scorecard = makeScorecard({
      missionId: "harbor-approach",
      courseId: "course-nearshore-harbor",
      completionStatus: "incomplete",
      totalScore: 48.0,
      grade: "Incomplete",
      meanPolarEfficiencyPct: null,
      penalties: [],
    });

    const html = exportScorecardHtml(scorecard, null, null, "zh-CN");
    expect(html).toContain('lang="zh-CN"');
    expect(html).toContain("近岸防波堤出港/进港避碰");
    expect(html).toContain("11m 龙骨赛船");
    expect(html).toContain("近岸防波堤训练港");
    expect(html).toContain(">未完赛<");
    expect(html).not.toContain("Incomplete");
    expect(html).not.toContain("11m Performance Sloop");
    expect(html).toContain("全程零违规、零碰撞扣分");
    expect(html).toContain("—");
    expect(html).toContain("UTC");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("Infinity");
    expect(html).not.toMatch(/https?:\/\//i);
  });

  it("localizes all real evaluateMissionRun entities, penalty targets, SVG labels, and units in zh-CN with zero leaks", () => {
    const spec = getMissionSpec("windward-leeward");
    const course = getCoursePreset("windward-leeward");
    const vessel = getVesselProfile(spec.vesselProfileId);
    const dataset = createCoachReferenceTrack("windward-leeward");
    const analytics = computeVoyageAnalytics(dataset, vessel);
    const baseScorecard = evaluateMissionRun(spec, dataset.frames, [], null, vessel, { course });
    const scorecard: MissionScorecard = {
      ...baseScorecard,
      distanceM: 2240,
      penalties: [
        {
          id: "pen-boundary",
          kind: "boundary",
          points: 15,
          timestampSec: 12,
          targetId: "course-windward-leeward",
        },
        {
          id: "pen-buoy",
          kind: "buoy",
          points: 10,
          timestampSec: 25,
          targetId: "wl-windward",
        },
        {
          id: "pen-bw",
          kind: "breakwater",
          points: 20,
          timestampSec: 38,
          targetId: "bw-west",
        },
        {
          id: "pen-irons",
          kind: "irons-stall",
          points: 5,
          timestampSec: 50,
          targetId: "irons",
        },
      ],
    };

    const html = exportScorecardHtml(scorecard, dataset, analytics, "zh-CN", { course });

    // Vessel, course, track, and SVG mark labels localized
    expect(html).toContain("11m 龙骨赛船");
    expect(html).toContain("上下风赛道");
    expect(html).toContain("教练参考 — 上下风绕标赛考核");
    expect(html).toContain("<strong>航迹：</strong>");
    expect(html).toContain(">上风标</text>");
    expect(html).toContain(">下风标</text>");
    expect(html).toContain(">起航左标</text>");
    expect(html).toContain(">起航裁判标</text>");

    // Dimensions and objectives from SSOT
    expect(html).toContain("航线绕标完成率");
    expect(html).toContain("Polar 极速效率");
    expect(html).toContain("VMG 与节奏控制");
    expect(html).toContain("安全横倾与控帆");
    expect(html).toContain("换舷质量");
    expect(html).toContain("穿越起航门");
    expect(html).toContain("左舷绕过上风标");
    expect(html).toContain("左舷绕过下风标");
    expect(html).toContain("穿越终点门");

    // Penalty targets localized (zero raw IDs)
    expect(html).toContain("上下风赛道安全边界");
    expect(html).toContain("<td>上风标</td>");
    expect(html).toContain("<td>西防波堤</td>");
    expect(html).toContain("<td>禁风区</td>");

    // Localized nautical units across KPIs, SVG, and tables
    expect(html).toContain("节");
    expect(html).toContain("海里");
    expect(html).toContain("米");
    expect(html).toContain("秒");
    expect(html).toContain("真风速");

    // Zero leaked English labels or raw IDs in zh-CN report
    expect(html).not.toContain("course-windward-leeward");
    expect(html).not.toContain("wl-windward");
    expect(html).not.toContain("bw-west");
    expect(html).not.toContain("11m Performance Sloop");
    expect(html).not.toContain("Windward-Leeward Course");
    expect(html).not.toContain("Incomplete");
    expect(html).not.toContain("<strong>Track:</strong>");
    expect(html).not.toContain("Course Completion");
    expect(html).not.toContain("Cross Start Gate");
    expect(html).not.toContain("Round Windward");
    expect(html).not.toContain(" kn");
    expect(html).not.toContain(" NM");
    expect(html).not.toMatch(/https?:\/\//i);
  });

  it("honors speedUnit: 'mps' across KPI cards, maneuvers, and polar SVG in both locales", () => {
    const spec = getMissionSpec("windward-leeward");
    const course = getCoursePreset("windward-leeward");
    const vessel = getVesselProfile(spec.vesselProfileId);
    const dataset = createCoachReferenceTrack("windward-leeward");
    const analytics = computeVoyageAnalytics(dataset, vessel);
    const scorecard = evaluateMissionRun(spec, dataset.frames, [], null, vessel, { course });

    const htmlZh = exportScorecardHtml(scorecard, dataset, analytics, "zh-CN", {
      course,
      speedUnit: "mps",
    });
    expect(htmlZh).toContain("m/s");
    expect(htmlZh).toContain("真风速 ");
    expect(htmlZh).not.toContain(" 节");
    expect(htmlZh).not.toContain(" kn");

    const htmlEn = exportScorecardHtml(scorecard, dataset, analytics, "en", {
      course,
      speedUnit: "mps",
    });
    expect(htmlEn).toContain("m/s");
    expect(htmlEn).toContain("TWS ");
    expect(htmlEn).not.toContain(" kn");
  });

  it("resolves structured autoName datasets cleanly in both locales", () => {
    const dataset = createBuiltinTrackGenerator().generate(2026);
    const autoDataset = {
      ...dataset,
      meta: {
        ...dataset.meta,
        id: "mission-run-42",
        name: "Windward-Leeward Race 14:30:00",
        source: "recorded" as const,
        autoName: {
          kind: "mission" as const,
          missionId: "windward-leeward" as const,
          stamp: "14:30:00",
        },
      },
    };
    const scorecard = makeScorecard();

    const htmlZh = exportScorecardHtml(scorecard, autoDataset, null, "zh-CN");
    expect(htmlZh).toContain("上下风绕标赛考核 14:30:00");

    const htmlEn = exportScorecardHtml(scorecard, autoDataset, null, "en");
    expect(htmlEn).toContain("Windward-Leeward Race 14:30:00");
  });

  it("strictly HTML-escapes untrusted strings to prevent XSS injection", () => {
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
