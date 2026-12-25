import { describe, expect, it } from "vitest";
import {
  DEG_TO_RAD,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type CollisionEvent,
  type Vec2,
} from "@/contracts";
import { normalizeAngle2Pi } from "../coordinates";
import { getCoursePreset } from "../course";
import {
  INCOMPLETE_MAX_SCORE,
  MISSION_IDS,
  MISSION_SPECS,
  PENALTY_POINTS,
  createMissionRuntime,
  evaluateMissionRun,
  getMissionSpec,
  stepMissionRuntime,
} from "../training";
import { getVesselProfile } from "../vessels";

function buildWaypointFrames(
  waypoints: readonly Vec2[],
  speedMps: number,
  windSpeedMps: number,
  windDirRad: number,
  stepSec = 0.5,
): CanonicalTelemetryFrame[] {
  const frames: CanonicalTelemetryFrame[] = [];
  let t = 0;
  for (let w = 0; w < waypoints.length - 1; w++) {
    const a = waypoints[w]!;
    const b = waypoints[w + 1]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const dist = Math.hypot(dx, dz);
    const headingRad = normalizeAngle2Pi(Math.atan2(dx, -dz));
    const steps = Math.max(1, Math.ceil(dist / (speedMps * stepSec)));
    for (let s = 0; s < steps; s++) {
      if (w > 0 && s === 0) continue;
      const frac = s / steps;
      frames.push(
        createNeutralTelemetryFrame({
          timestampSec: t,
          x: a.x + dx * frac,
          z: a.z + dz * frac,
          headingRad,
          cogRad: headingRad,
          sogMps: speedMps,
          vx: speedMps * Math.sin(headingRad),
          vz: -speedMps * Math.cos(headingRad),
          trueWindSpeedMps: windSpeedMps,
          trueWindDirRad: windDirRad,
          rollRad: 0.18,
        }),
      );
      t += stepSec;
    }
  }
  const last = waypoints[waypoints.length - 1]!;
  const prev = waypoints[waypoints.length - 2]!;
  const finalHeading = normalizeAngle2Pi(Math.atan2(last.x - prev.x, -(last.z - prev.z)));
  frames.push(
    createNeutralTelemetryFrame({
      timestampSec: t,
      x: last.x,
      z: last.z,
      headingRad: finalHeading,
      cogRad: finalHeading,
      sogMps: speedMps,
      vx: speedMps * Math.sin(finalHeading),
      vz: -speedMps * Math.cos(finalHeading),
      trueWindSpeedMps: windSpeedMps,
      trueWindDirRad: windDirRad,
      rollRad: 0.18,
    }),
  );
  return frames;
}

describe("MISSION_SPECS", () => {
  it("defines all five structured training missions linked to valid presets, marks, and vessels", () => {
    expect(MISSION_IDS).toEqual([
      "tack-drill",
      "gybe-trim",
      "windward-leeward",
      "heavy-weather",
      "harbor-approach",
    ]);

    for (const id of MISSION_IDS) {
      const spec = getMissionSpec(id);
      expect(spec).toBe(MISSION_SPECS[id]);
      const vessel = getVesselProfile(spec.vesselProfileId);
      expect(vessel.id).toBe(spec.vesselProfileId);
      expect(spec.coursePresetId).not.toBe("custom");
      const course = getCoursePreset(
        spec.coursePresetId as Exclude<typeof spec.coursePresetId, "custom">,
      );
      for (const markId of spec.requiredMarkIds) {
        expect(course.marks.some((m) => m.id === markId)).toBe(true);
      }
      expect(spec.objectives.some((o) => o.required)).toBe(true);
    }
  });
});

describe("evaluateMissionRun guardrails (empty, aborted, wrong-side)", () => {
  const wlSpec = getMissionSpec("windward-leeward");
  const racer = getVesselProfile(wlSpec.vesselProfileId);

  it("never awards a high score on an empty or single-frame run", () => {
    const emptyCard = evaluateMissionRun(wlSpec, [], [], null, racer, { completedAtMs: 1 });
    expect(emptyCard.completionStatus).toBe("incomplete");
    expect(emptyCard.grade).toBe("Incomplete");
    expect(emptyCard.totalScore).toBe(0);

    const singleCard = evaluateMissionRun(
      wlSpec,
      [createNeutralTelemetryFrame({ sogMps: 5, trueWindSpeedMps: 8 })],
      [],
      null,
      racer,
      { completedAtMs: 2 },
    );
    expect(singleCard.completionStatus).toBe("incomplete");
    expect(singleCard.grade).toBe("Incomplete");
    expect(singleCard.totalScore).toBe(0);
  });

  it("caps score <= 59.9 and grades Incomplete when finishing without rounding required marks", () => {
    // Boat crosses start gate and sails fast straight north without rounding any marks.
    const frames = buildWaypointFrames(
      [
        { x: 0, z: 52 },
        { x: 0, z: 10 },
        { x: 50, z: -40 },
      ],
      4.5,
      wlSpec.wind.trueWindSpeedMps,
      wlSpec.wind.trueWindDirRad,
    );
    const card = evaluateMissionRun(wlSpec, frames, [], null, racer, { completedAtMs: 3 });
    expect(card.completionStatus).toBe("incomplete");
    expect(card.grade).toBe("Incomplete");
    expect(card.totalScore).toBeLessThanOrEqual(INCOMPLETE_MAX_SCORE);
    expect(card.totalScore).toBeLessThan(60);
  });

  it("rejects wrong-side mark rounding so the mission remains Incomplete", () => {
    // Crosses start gate northbound, then rounds windward mark CLOCKWISE (wrong side for port mark!).
    const wrongSideTrack = buildWaypointFrames(
      [
        { x: 0, z: 52 },
        { x: 0, z: 10 },
        { x: -18, z: -135 },
        { x: 0, z: -158 },
        { x: 18, z: -135 },
        { x: 0, z: 40 },
      ],
      4.0,
      wlSpec.wind.trueWindSpeedMps,
      wlSpec.wind.trueWindDirRad,
    );
    const card = evaluateMissionRun(wlSpec, wrongSideTrack, [], null, racer, { completedAtMs: 4 });
    expect(card.completionStatus).toBe("incomplete");
    expect(card.grade).toBe("Incomplete");
    expect(card.objectives.find((o) => o.id === "mark-wl-windward")?.completed).toBe(false);
    expect(card.totalScore).toBeLessThanOrEqual(INCOMPLETE_MAX_SCORE);
  });
});

describe("complete mission runs, penalties, and coaching cues", () => {
  it("awards high S/A grade on a clean windward-leeward course and deducts buoy/dock/boundary/irons penalties accurately", () => {
    const spec = getMissionSpec("windward-leeward");
    const vessel = getVesselProfile(spec.vesselProfileId);
    // Clean northbound start -> port (CCW) windward mark (0, -140) -> port (CCW) leeward mark (0, 68) -> northbound finish (z = 35).
    const cleanFrames = buildWaypointFrames(
      [
        { x: 0, z: 52 },
        { x: 12, z: 20 },
        { x: 16, z: -132 },
        { x: 0, z: -156 },
        { x: -16, z: -132 },
        { x: -16, z: 62 },
        { x: 0, z: 84 },
        { x: 16, z: 62 },
        { x: 0, z: 20 },
      ],
      4.3,
      spec.wind.trueWindSpeedMps,
      spec.wind.trueWindDirRad,
    );

    const cleanCard = evaluateMissionRun(spec, cleanFrames, [], null, vessel, {
      completedAtMs: 10,
    });
    expect(cleanCard.completionStatus).toBe("completed");
    expect(cleanCard.objectives.every((o) => o.completed)).toBe(true);
    expect(cleanCard.totalPenaltyPoints).toBe(0);
    expect(cleanCard.totalScore).toBeGreaterThanOrEqual(80);
    expect(["S", "A"]).toContain(cleanCard.grade);

    // Same run with buoy (-10), breakwater (-20), boundary (-15) plus a duplicate buoy contact within 2.5s.
    const collisions: CollisionEvent[] = [
      {
        kind: "buoy",
        targetId: "wl-windward",
        impactSpeedMps: 2,
        timestampSec: 12,
        worldX: 0,
        worldZ: -140,
      },
      {
        kind: "buoy",
        targetId: "wl-windward",
        impactSpeedMps: 1.5,
        timestampSec: 13,
        worldX: 0,
        worldZ: -140,
      }, // deduplicated!
      {
        kind: "breakwater",
        targetId: "bw-1",
        impactSpeedMps: 3,
        timestampSec: 25,
        worldX: 50,
        worldZ: 0,
      },
      {
        kind: "boundary",
        targetId: "course-bounds",
        impactSpeedMps: 3,
        timestampSec: 40,
        worldX: 430,
        worldZ: 0,
      },
    ];
    const penalizedCard = evaluateMissionRun(spec, cleanFrames, collisions, null, vessel, {
      completedAtMs: 11,
    });
    expect(penalizedCard.completionStatus).toBe("completed");
    expect(penalizedCard.penalties).toHaveLength(3);
    const expectedPenalty =
      PENALTY_POINTS.buoy + PENALTY_POINTS.breakwater + PENALTY_POINTS.boundary;
    expect(penalizedCard.totalPenaltyPoints).toBe(expectedPenalty);
    expect(penalizedCard.totalScore).toBeCloseTo(
      Math.max(0, cleanCard.baseScore - expectedPenalty),
      1,
    );
  });

  it("completes tack-drill, gybe-trim, heavy-weather, and harbor-approach missions cleanly", () => {
    // 1. Tack drill: 2 upwind tacks across 0° wind.
    const tackSpec = getMissionSpec("tack-drill");
    const trainer = getVesselProfile(tackSpec.vesselProfileId);
    const tackFrames: CanonicalTelemetryFrame[] = [];
    for (let t = 0; t <= 30; t++) {
      const headingDeg = t < 8 ? 315 : t < 18 ? 45 : 315;
      const headingRad = normalizeAngle2Pi(headingDeg * DEG_TO_RAD);
      tackFrames.push(
        createNeutralTelemetryFrame({
          timestampSec: t,
          x: t * 2,
          z: -t * 2,
          headingRad,
          sogMps: 3.2,
          vx: 3.2 * Math.sin(headingRad),
          vz: -3.2 * Math.cos(headingRad),
          trueWindSpeedMps: 7.5,
          trueWindDirRad: 0,
        }),
      );
    }
    const tackCard = evaluateMissionRun(tackSpec, tackFrames, [], null, trainer);
    expect(tackCard.completionStatus).toBe("completed");
    expect(tackCard.totalScore).toBeGreaterThanOrEqual(75);

    // 2. Gybe trim: 2 downwind gybes across 180° wind.
    const gybeSpec = getMissionSpec("gybe-trim");
    const racer = getVesselProfile(gybeSpec.vesselProfileId);
    const gybeFrames: CanonicalTelemetryFrame[] = [];
    for (let t = 0; t <= 30; t++) {
      const headingDeg = t < 8 ? 145 : t < 18 ? 215 : 145;
      const headingRad = normalizeAngle2Pi(headingDeg * DEG_TO_RAD);
      gybeFrames.push(
        createNeutralTelemetryFrame({
          timestampSec: t,
          x: t * 2,
          z: t * 3,
          headingRad,
          sogMps: 4.0,
          vx: 4.0 * Math.sin(headingRad),
          vz: -4.0 * Math.cos(headingRad),
          trueWindSpeedMps: 9.0,
          trueWindDirRad: 0,
        }),
      );
    }
    const gybeCard = evaluateMissionRun(gybeSpec, gybeFrames, [], null, racer);
    expect(gybeCard.completionStatus).toBe("completed");

    // 3. Heavy weather: cross start gate and hold controlled sailing for 90 s.
    const heavySpec = getMissionSpec("heavy-weather");
    const cruiser = getVesselProfile(heavySpec.vesselProfileId);
    const heavyFrames: CanonicalTelemetryFrame[] = [];
    for (let t = 0; t <= 92; t++) {
      heavyFrames.push(
        createNeutralTelemetryFrame({
          timestampSec: t,
          x: 0,
          z: 75 - t * 2.5, // crosses z=55 northbound early, stays inside 460m bounds
          headingRad: 0,
          sogMps: 4.2,
          vx: 0,
          vz: -4.2,
          trueWindSpeedMps: 16.5,
          trueWindDirRad: 45 * DEG_TO_RAD,
          rollRad: -0.35,
        }),
      );
    }
    const heavyCard = evaluateMissionRun(heavySpec, heavyFrames, [], null, cruiser);
    expect(heavyCard.completionStatus).toBe("completed");

    // 4. Harbor approach: enter channel southbound -> starboard (CW) round basin mark (0, 48) -> exit northbound.
    const harborSpec = getMissionSpec("harbor-approach");
    const harborFrames = buildWaypointFrames(
      [
        { x: 0, z: -60 },
        { x: 0, z: -10 },
        { x: 14, z: 42 },
        { x: 0, z: 64 },
        { x: -14, z: 42 },
        { x: 0, z: -10 },
        { x: 0, z: -45 },
      ],
      2.6,
      harborSpec.wind.trueWindSpeedMps,
      harborSpec.wind.trueWindDirRad,
    );
    const harborCard = evaluateMissionRun(harborSpec, harborFrames, [], null, racer);
    expect(harborCard.completionStatus).toBe("completed");
    expect(harborCard.objectives.every((o) => o.completed)).toBe(true);
  });

  it("emits live coaching cues and applies an irons-stall (-5) penalty after > 8 seconds in irons", () => {
    const spec = getMissionSpec("heavy-weather");
    const vessel = getVesselProfile(spec.vesselProfileId);
    let runtime = createMissionRuntime(spec);

    // 9 seconds stuck head-to-wind with excessive heel in gale wind.
    for (let t = 0; t <= 9; t++) {
      runtime = stepMissionRuntime(
        runtime,
        createNeutralTelemetryFrame({
          timestampSec: t,
          x: 0,
          z: 70,
          headingRad: spec.wind.trueWindDirRad, // TWA = 0° (in irons!)
          sogMps: 0.2,
          trueWindSpeedMps: 16.5,
          trueWindDirRad: spec.wind.trueWindDirRad,
          rollRad: 44 * DEG_TO_RAD, // > maxSafeHeelRad (38°)
        }),
        [],
        vessel,
        1,
      );
    }

    expect(runtime.penalties).toContainEqual(
      expect.objectContaining({ kind: "irons-stall", points: PENALTY_POINTS["irons-stall"] }),
    );
    const cueCodes = runtime.coachingCues.map((c) => c.code);
    expect(cueCodes).toContain("in-irons");
    expect(cueCodes).toContain("excessive-heel");
    const heelCue = runtime.coachingCues.find((c) => c.code === "excessive-heel");
    expect(heelCue?.angleRad).toBeCloseTo(44 * DEG_TO_RAD, 10);
    expect(runtime.objectives.every((o) => !o.labelKey.includes("."))).toBe(true);
  });

  it("preserves 2.5s collision deduplication when evaluateMissionRun merges raw collisions onto a live runtimeState", () => {
    const spec = getMissionSpec("windward-leeward");
    const vessel = getVesselProfile(spec.vesselProfileId);
    const frames = buildWaypointFrames(
      [
        { x: 0, z: 52 },
        { x: 0, z: 10 },
        { x: 0, z: -40 },
      ],
      4.0,
      spec.wind.trueWindSpeedMps,
      spec.wind.trueWindDirRad,
      0.5,
    );

    const hit1: CollisionEvent = {
      kind: "buoy",
      targetId: "wl-windward",
      impactSpeedMps: 2.5,
      timestampSec: 5.0,
      worldX: 0,
      worldZ: -140,
    };
    // Bounce 1.0s later (outside 0.5s bucket, inside 2.5s COLLISION_DEDUP_WINDOW_SEC).
    const bounce1: CollisionEvent = {
      kind: "buoy",
      targetId: "wl-windward",
      impactSpeedMps: 1.4,
      timestampSec: 6.0,
      worldX: 0,
      worldZ: -140,
    };
    // Distinct separate hit 3.0s after first hit (>= 2.5s).
    const hit2: CollisionEvent = {
      kind: "buoy",
      targetId: "wl-windward",
      impactSpeedMps: 2.0,
      timestampSec: 8.0,
      worldX: 0,
      worldZ: -140,
    };
    // Unlogged collision + immediate bounce passed only at finish time.
    const lateDock: CollisionEvent = {
      kind: "dock",
      targetId: "dock-main",
      impactSpeedMps: 1.8,
      timestampSec: 12.0,
      worldX: 0,
      worldZ: 108,
    };
    const lateDockBounce: CollisionEvent = {
      kind: "dock",
      targetId: "dock-main",
      impactSpeedMps: 0.9,
      timestampSec: 13.1,
      worldX: 0,
      worldZ: 108,
    };

    let runtime = createMissionRuntime(spec);
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]!;
      const dt = i === 0 ? 0 : f.timestampSec - frames[i - 1]!.timestampSec;
      const stepCols = [hit1, bounce1, hit2].filter((c) => c.timestampSec === f.timestampSec);
      runtime = stepMissionRuntime(runtime, f, stepCols, vessel, dt);
    }
    // Live runtime deduplicated bounce1 (only hit1 + hit2).
    expect(runtime.penalties).toHaveLength(2);

    const card = evaluateMissionRun(
      spec,
      frames,
      [hit1, bounce1, hit2, lateDock, lateDockBounce],
      runtime,
      vessel,
    );
    // Final scorecard keeps hit1, hit2, and lateDock — deduplicating both bounce1 and lateDockBounce!
    expect(card.penalties).toHaveLength(3);
    expect(card.penalties.map((p) => [p.kind, p.timestampSec])).toEqual([
      ["buoy", 5.0],
      ["buoy", 8.0],
      ["dock", 12.0],
    ]);
    expect(card.totalPenaltyPoints).toBe(PENALTY_POINTS.buoy * 2 + PENALTY_POINTS.dock);
  });
});
