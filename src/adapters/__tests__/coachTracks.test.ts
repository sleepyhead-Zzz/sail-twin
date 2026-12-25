import { describe, expect, it } from "vitest";
import { MAX_RUDDER_RAD, TELEMETRY_FIELD_KEYS, isFiniteTelemetryFrame } from "@/contracts";
import {
  MISSION_IDS,
  doesHullOverlapAnyObstacle,
  evaluateMissionRun,
  getCoursePreset,
  getMissionSpec,
  getVesselProfile,
  isOutOfCourseBounds,
} from "@/domain";
import { createCoachReferenceTrack, createDemoComparisonTrack } from "../index";

describe("createCoachReferenceTrack", () => {
  it.each(MISSION_IDS)(
    "generates a deterministic, finite, mission-completing 20 Hz reference track for %s",
    (missionId) => {
      const track = createCoachReferenceTrack(missionId);
      expect(track).toStrictEqual(createCoachReferenceTrack(missionId));

      const spec = getMissionSpec(missionId);
      const vessel = getVesselProfile(spec.vesselProfileId);
      const course =
        spec.coursePresetId === "custom"
          ? getCoursePreset("windward-leeward")
          : getCoursePreset(spec.coursePresetId);

      expect(track.meta.id).toBe(`coach-${missionId}`);
      expect(track.meta.courseId).toBe(course.id);
      expect(track.meta.frameCount).toBe(track.frames.length);
      expect(track.meta.originGeo).not.toBeNull();
      expect(track.meta.seaState).toEqual(spec.seaState);
      expect(track.frames.length).toBeGreaterThan(200);
      expect(track.frames[0]!.timestampSec).toBe(0);
      expect(track.meta.durationSec).toBeCloseTo(track.frames.at(-1)!.timestampSec, 9);

      for (let i = 0; i < track.frames.length; i++) {
        const f = track.frames[i]!;
        expect(Object.keys(f)).toHaveLength(TELEMETRY_FIELD_KEYS.length);
        expect(isFiniteTelemetryFrame(f)).toBe(true);
        expect(Math.abs(f.rudderAngleRad)).toBeLessThanOrEqual(MAX_RUDDER_RAD);
        expect(Math.abs(f.rollRad)).toBeLessThanOrEqual(spec.maxSafeHeelRad);
        expect(isOutOfCourseBounds({ x: f.x, z: f.z }, course)).toBe(false);
        if (i > 0) {
          expect(f.timestampSec).toBeGreaterThan(track.frames[i - 1]!.timestampSec);
        }
      }

      // Every coach reference track must genuinely complete its own mission with high score!
      const scorecard = evaluateMissionRun(spec, track.frames, [], null, vessel, { course });
      expect(scorecard.completionStatus).toBe("completed");
      expect(scorecard.penalties).toEqual([]);
      expect(scorecard.totalScore).toBeGreaterThanOrEqual(80);
      expect(["S", "A"]).toContain(scorecard.grade);
    },
  );

  it("keeps the harbor-approach coach track clear of all nearshore breakwater and dock obstacles", () => {
    const track = createCoachReferenceTrack("harbor-approach");
    const harbor = getCoursePreset("nearshore-harbor");
    const vessel = getVesselProfile(getMissionSpec("harbor-approach").vesselProfileId);
    expect(track.meta.courseId).toBe("course-nearshore-harbor");
    for (const f of track.frames) {
      expect(doesHullOverlapAnyObstacle(f, vessel, harbor.obstacles)).toBeNull();
      for (const obs of harbor.obstacles) {
        const insideX = Math.abs(f.x - obs.x) < obs.halfWidthM + 2;
        const insideZ = Math.abs(f.z - obs.z) < obs.halfLengthM + 2;
        expect(
          insideX && insideZ,
          `Frame at t=${f.timestampSec} (${f.x.toFixed(1)}, ${f.z.toFixed(1)}) clipped ${obs.id}`,
        ).toBe(false);
      }
    }
  });
});

describe("createDemoComparisonTrack", () => {
  it("produces a deterministic 60s 20 Hz rival yacht track for Demo Pack #1 debriefing", () => {
    const rival = createDemoComparisonTrack();
    expect(rival).toStrictEqual(createDemoComparisonTrack(2027));
    expect(rival.meta.durationSec).toBe(60);
    expect(rival.meta.frameCount).toBe(1201);
    expect(rival.meta.originGeo).not.toBeNull();
    expect(rival.meta.seaState).toBeDefined();
    expect(rival.frames.every(isFiniteTelemetryFrame)).toBe(true);
  });
});
