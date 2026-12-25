import { describe, expect, it } from "vitest";
import type { CourseGateSpec, CourseMarkSpec, Vec2 } from "@/contracts";
import {
  BUILTIN_COURSE_PRESET_IDS,
  COURSE_PRESETS,
  createMarkRoundingTracker,
  didCrossGate,
  distanceToCourseBoundaryM,
  getCoursePreset,
  isOutOfCourseBounds,
  stepMarkRounding,
} from "../course";

function tracePath(mark: CourseMarkSpec, points: readonly Vec2[]) {
  let tracker = createMarkRoundingTracker();
  for (let i = 1; i < points.length; i++) {
    tracker = stepMarkRounding(tracker, points[i - 1]!, points[i]!, mark);
  }
  return tracker;
}

describe("COURSE_PRESETS", () => {
  it("defines three complete, navigable presets with synchronized obstacle geometry", () => {
    expect(BUILTIN_COURSE_PRESET_IDS).toEqual([
      "windward-leeward",
      "triangle-regatta",
      "nearshore-harbor",
    ]);

    for (const id of BUILTIN_COURSE_PRESET_IDS) {
      const course = getCoursePreset(id);
      expect(course).toBe(COURSE_PRESETS[id]);
      expect(course.presetId).toBe(id);
      expect(course.marks.length).toBeGreaterThanOrEqual(4);
      expect(course.startGate).toBeDefined();
      expect(course.finishGate).toBeDefined();
      expect(course.boundsRadiusM).toBeGreaterThan(200);
      expect(course.spawnPose).toBeDefined();
      expect(isOutOfCourseBounds(course.spawnPose!, course)).toBe(false);
    }

    const harbor = getCoursePreset("nearshore-harbor");
    expect(harbor.obstacles.length).toBeGreaterThanOrEqual(7);
    expect(harbor.obstacles.some((o) => o.kind === "breakwater")).toBe(true);
    expect(harbor.obstacles.some((o) => o.kind === "dock")).toBe(true);
    expect(harbor.obstacles.some((o) => o.kind === "channel-post")).toBe(true);
    for (const obs of harbor.obstacles) {
      expect(obs.center.x).toBe(obs.x);
      expect(obs.center.z).toBe(obs.z);
      expect(obs.halfExtents.x).toBe(obs.halfWidthM);
      expect(obs.halfExtents.y).toBeCloseTo(obs.heightM / 2, 12);
      expect(obs.halfExtents.z).toBe(obs.halfLengthM);
    }
  });
});

describe("didCrossGate", () => {
  // Northbound gate: port pin west (-20, 0), starboard pin east (+20, 0). Forward is North (-Z).
  const northGate: CourseGateSpec = {
    port: { x: -20, z: 0 },
    starboard: { x: 20, z: 0 },
  };

  it("detects forward crossings, rejects reverse crossings when directional, and rejects misses", () => {
    expect(didCrossGate({ x: 0, z: 10 }, { x: 0, z: -10 }, northGate, 1)).toBe(true);
    expect(didCrossGate({ x: 0, z: -10 }, { x: 0, z: 10 }, northGate, 1)).toBe(false);
    expect(didCrossGate({ x: 0, z: -10 }, { x: 0, z: 10 }, northGate, -1)).toBe(true);
    expect(didCrossGate({ x: 0, z: -10 }, { x: 0, z: 10 }, northGate)).toBe(true);
    // Wide of the starboard pin.
    expect(didCrossGate({ x: 25, z: 10 }, { x: 25, z: -10 }, northGate, 1)).toBe(false);
    // Parallel to the gate.
    expect(didCrossGate({ x: -10, z: 5 }, { x: 10, z: 5 }, northGate, 1)).toBe(false);
  });

  it("does not double-count when a step lands exactly on the gate and the next step departs", () => {
    expect(didCrossGate({ x: 0, z: 10 }, { x: 0, z: 0 }, northGate, 1)).toBe(true);
    expect(didCrossGate({ x: 0, z: 0 }, { x: 0, z: -10 }, northGate, 1)).toBe(false);
  });
});

describe("stepMarkRounding", () => {
  const portMark: CourseMarkSpec = {
    id: "m-port",
    label: "Windward",
    role: "windward",
    anchorX: 0,
    anchorZ: 0,
    collisionRadiusM: 0.75,
    heightM: 1.9,
    massKg: 140,
    tetherStiffnessNpm: 450,
    tetherDampingNspm: 180,
    tetherLengthM: 4.5,
    roundingSide: "port",
    rounding: "port",
  };

  const stbdMark: CourseMarkSpec = {
    ...portMark,
    id: "m-stbd",
    roundingSide: "starboard",
    rounding: "starboard",
  };
  const gateMark: CourseMarkSpec = {
    ...portMark,
    id: "m-gate",
    roundingSide: "gate",
    rounding: "gate",
  };

  it("counts counter-clockwise port rounding and strictly rejects clockwise wrong-side rounding", () => {
    // Counter-clockwise path around (0, 0) at radius 15m (mark stays on boat's port/left side).
    const ccwPath: Vec2[] = [
      { x: 15, z: 30 },
      { x: 15, z: 10 },
      { x: 15, z: -5 },
      { x: 0, z: -15 },
      { x: -15, z: -5 },
      { x: -15, z: 15 },
      { x: -15, z: 30 },
    ];
    const ccwResult = tracePath(portMark, ccwPath);
    expect(ccwResult.rounded).toBe(true);
    expect(ccwResult.wrongWayDetected).toBe(false);

    // Reverse (clockwise) path around a port mark leaves the mark on starboard -> MUST NOT count!
    const cwPath = ccwPath.slice().reverse();
    const wrongWayPort = tracePath(portMark, cwPath);
    expect(wrongWayPort.rounded).toBe(false);
    expect(wrongWayPort.wrongWayDetected).toBe(true);

    // Same clockwise path DOES count on a starboard-rounding mark; CCW does NOT!
    const rightWayStbd = tracePath(stbdMark, cwPath);
    expect(rightWayStbd.rounded).toBe(true);
    expect(rightWayStbd.wrongWayDetected).toBe(false);

    const wrongWayStbd = tracePath(stbdMark, ccwPath);
    expect(wrongWayStbd.rounded).toBe(false);
    expect(wrongWayStbd.wrongWayDetected).toBe(true);
  });

  it("rejects straight-line passes beside a mark and far-field circling outside the zone", () => {
    // Passing straight north just 5m east of the mark without rounding.
    const straightPass: Vec2[] = [];
    for (let z = 60; z >= -60; z -= 5) {
      straightPass.push({ x: 5, z });
    }
    expect(tracePath(portMark, straightPass).rounded).toBe(false);

    // Circling counter-clockwise at radius 80m (> 50m zone) never counts.
    const farCircle: Vec2[] = [];
    for (let deg = 0; deg <= 360; deg += 15) {
      const rad = (deg * Math.PI) / 180;
      farCircle.push({ x: 80 * Math.cos(rad), z: -80 * Math.sin(rad) });
    }
    expect(tracePath(portMark, farCircle).rounded).toBe(false);

    // Gate mark triggers on proximity pass.
    expect(
      tracePath(gateMark, [
        { x: 30, z: 0 },
        { x: 10, z: 0 },
      ]).rounded,
    ).toBe(true);
  });
});

describe("course boundary checks", () => {
  it("reports signed distance and out-of-bounds status accurately", () => {
    const course = getCoursePreset("nearshore-harbor");
    expect(distanceToCourseBoundaryM({ x: 0, z: 0 }, course)).toBeCloseTo(280, 10);
    expect(isOutOfCourseBounds({ x: 0, z: 0 }, course)).toBe(false);
    expect(isOutOfCourseBounds({ x: 281, z: 0 }, course)).toBe(true);
    expect(distanceToCourseBoundaryM({ x: 300, z: 0 }, course)).toBeCloseTo(-20, 10);

    const unbounded = {
      id: "open",
      name: "Open",
      presetId: "custom" as const,
      marks: [],
      obstacles: [],
    };
    expect(distanceToCourseBoundaryM({ x: 10_000, z: 10_000 }, unbounded)).toBeNull();
    expect(isOutOfCourseBounds({ x: 10_000, z: 10_000 }, unbounded)).toBe(false);
  });
});
