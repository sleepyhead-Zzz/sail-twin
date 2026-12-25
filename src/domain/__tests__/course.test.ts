import { describe, expect, it } from "vitest";
import {
  DEFAULT_COURSE_SPEC,
  createHarborObstacle,
  type AppMode,
  type CourseGateSpec,
  type CourseMarkSpec,
  type CourseSpec,
  type SailboatPoseSnapshot,
  type TelemetryDatasetMeta,
  type Vec2,
} from "@/contracts";
import {
  BUILTIN_COURSE_PRESET_IDS,
  COMMITTEE_BOAT_COLLIDER_CENTER_Y,
  COMMITTEE_BOAT_HALF_EXTENTS,
  COMMITTEE_BOAT_MASS_KG,
  COURSE_PRESETS,
  computeHullColliderGeometry,
  createMarkRoundingTracker,
  didCrossGate,
  distanceToCourseBoundaryM,
  doesHullOverlapAnyObstacle,
  doesHullOverlapObstacle,
  getCoursePreset,
  getObstacleCollisionPaddingM,
  isOutOfCourseBounds,
  resolveCourseById,
  resolveCourseMarkPhysicsGeometry,
  resolveCourseResetPose,
  resolveDatasetCourseId,
  resolveSafeVesselPose,
  shouldRenderHarborObstacles,
  stepMarkRounding,
} from "../course";
import { getVesselProfile } from "../vessels";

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

function makePose(patch: Partial<SailboatPoseSnapshot> = {}): SailboatPoseSnapshot {
  return {
    x: 0,
    y: 0,
    z: 0,
    headingRad: 0,
    pitchRad: 0,
    rollRad: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    ...patch,
  };
}

function makeMeta(patch: Partial<TelemetryDatasetMeta> = {}): TelemetryDatasetMeta {
  return {
    id: "take-1",
    name: "Take",
    source: "recorded",
    durationSec: 1,
    frameCount: 2,
    originGeo: null,
    ...patch,
  };
}

describe("shouldRenderHarborObstacles", () => {
  const harbor = getCoursePreset("nearshore-harbor");
  const visible = (
    mode: AppMode,
    activeDatasetMeta: TelemetryDatasetMeta | null,
    course: CourseSpec = harbor,
  ) => shouldRenderHarborObstacles({ mode, course, activeDatasetMeta });

  it("shows obstacles in both physics modes and never in live mode", () => {
    const tagged = makeMeta({ courseId: harbor.id });
    expect(visible("simulation", null)).toBe(true);
    expect(visible("training", null)).toBe(true);
    expect(visible("live", null)).toBe(false);
    expect(visible("live", tagged)).toBe(false);
    expect(visible("simulation", tagged, DEFAULT_COURSE_SPEC)).toBe(false);
  });

  it("shows obstacles in replay only for a voyage that belongs to the active harbor course", () => {
    expect(visible("replay", null)).toBe(false);
    expect(visible("replay", makeMeta())).toBe(false);
    expect(visible("replay", makeMeta({ courseId: DEFAULT_COURSE_SPEC.id }))).toBe(false);
    expect(visible("replay", makeMeta({ courseId: harbor.id }))).toBe(true);

    const customHarbor: CourseSpec = { ...harbor, id: "custom-course-1", presetId: "custom" };
    expect(visible("replay", makeMeta({ courseId: customHarbor.id }), customHarbor)).toBe(true);
    expect(visible("replay", makeMeta({ courseId: harbor.id }), customHarbor)).toBe(false);
  });

  it("recognizes untagged harbor-approach voyages, but an explicit courseId always wins", () => {
    const autoName = { kind: "mission", missionId: "harbor-approach", stamp: "10:00:00" } as const;
    expect(visible("replay", makeMeta({ autoName }))).toBe(true);
    expect(visible("replay", makeMeta({ id: "coach-harbor-approach" }))).toBe(true);
    expect(
      visible("replay", makeMeta({ autoName: { ...autoName, missionId: "tack-drill" } })),
    ).toBe(false);
    expect(visible("replay", makeMeta({ autoName, courseId: DEFAULT_COURSE_SPEC.id }))).toBe(false);
    expect(visible("replay", makeMeta({ autoName }), { ...harbor, presetId: "custom" })).toBe(
      false,
    );
  });

  it("recognizes a renamed harbor-approach voyage by its id", () => {
    const renamed = makeMeta({ id: "mission-harbor-approach-1700000000000-1", name: "My run" });
    expect(resolveDatasetCourseId(renamed)).toBe("course-nearshore-harbor");
    expect(visible("replay", renamed)).toBe(true);

    const otherMission = makeMeta({ id: "mission-tack-drill-1700000000000-1" });
    expect(resolveDatasetCourseId(otherMission)).toBeNull();
    expect(visible("replay", otherMission)).toBe(false);
    const retagged = { ...renamed, courseId: DEFAULT_COURSE_SPEC.id };
    expect(resolveDatasetCourseId(retagged)).toBe(DEFAULT_COURSE_SPEC.id);
  });
});

describe("hull vs harbor obstacle overlap", () => {
  const harbor = getCoursePreset("nearshore-harbor");
  const racer = getVesselProfile("racer-11m");

  it("sizes the hull capsule to the visual hull for every vessel", () => {
    for (const id of ["trainer-7m", "racer-11m", "cruiser-13m"] as const) {
      const vessel = getVesselProfile(id);
      const { hullRadius, hullHalfLength } = computeHullColliderGeometry(vessel);
      expect(hullRadius).toBeGreaterThanOrEqual(1.85 * vessel.visualScale);
      expect(hullRadius).toBeGreaterThanOrEqual(vessel.dimensions.beamM * 0.5);
      expect(hullHalfLength + hullRadius).toBeCloseTo(vessel.dimensions.loaM * 0.5, 10);
    }
  });

  it("pads each obstacle kind to its visual envelope", () => {
    const byId = (id: string) => harbor.obstacles.find((o) => o.id === id)!;
    expect(getObstacleCollisionPaddingM(byId("bw-east"))).toBe(0.15);
    expect(getObstacleCollisionPaddingM(byId("dock-main"))).toBe(0.25);
    expect(getObstacleCollisionPaddingM(byId("post-entrance-port"))).toBe(0.05);
  });

  it("detects the reported boat-inside-east-breakwater pose", () => {
    const pose = makePose({ x: 30.5, z: 2.2, headingRad: Math.PI / 2 });
    expect(doesHullOverlapAnyObstacle(pose, racer, harbor.obstacles)?.id).toBe("bw-east");
    expect(doesHullOverlapAnyObstacle(makePose(), racer, harbor.obstacles)).toBeNull();
    expect(doesHullOverlapAnyObstacle(pose, racer, [])).toBeNull();
  });

  it("is exact to the centimetre for bow-on and beam-on contact", () => {
    const wall = createHarborObstacle({
      id: "wall",
      label: "Wall",
      kind: "breakwater",
      x: 0,
      z: 0,
      halfWidthM: 20,
      halfLengthM: 2,
      heightM: 6,
    });
    const { hullRadius } = computeHullColliderGeometry(racer);
    const bowOn = 2.15 + 5.5;
    expect(doesHullOverlapObstacle(makePose({ z: bowOn - 0.01 }), racer, wall)).toBe(true);
    expect(doesHullOverlapObstacle(makePose({ z: bowOn + 0.01 }), racer, wall)).toBe(false);
    expect(doesHullOverlapObstacle(makePose({ z: bowOn + 0.01 }), racer, wall, 0.5)).toBe(true);

    const beamOn = 2.15 + hullRadius;
    const east = Math.PI / 2;
    expect(
      doesHullOverlapObstacle(makePose({ z: beamOn - 0.01, headingRad: east }), racer, wall),
    ).toBe(true);
    expect(
      doesHullOverlapObstacle(makePose({ z: beamOn + 0.01, headingRad: east }), racer, wall),
    ).toBe(false);
  });

  it("detects a hull straddling a thin wall and one brushing a corner with its side", () => {
    const thin = createHarborObstacle({
      id: "thin",
      label: "Thin",
      kind: "pier",
      x: 0,
      z: 0,
      halfWidthM: 10,
      halfLengthM: 0.1,
      heightM: 4,
    });
    // Both cap centers are clear of the wall; only the hull axis crosses it.
    expect(doesHullOverlapObstacle(makePose(), racer, thin)).toBe(true);

    const block = createHarborObstacle({ ...thin, halfWidthM: 1, halfLengthM: 1 });
    // The axis of a boat on a 45 degree heading passes the (1.25, 1.25) corner amidships.
    const atCorner = (gap: number) => {
      const offset = 1.25 + gap / Math.SQRT2;
      return makePose({ x: offset, z: offset, headingRad: Math.PI / 4 });
    };
    const { hullRadius } = computeHullColliderGeometry(racer);
    expect(doesHullOverlapObstacle(atCorner(hullRadius - 0.02), racer, block)).toBe(true);
    expect(doesHullOverlapObstacle(atCorner(hullRadius + 0.02), racer, block)).toBe(false);
  });

  it("honors clockwise obstacle yaw", () => {
    const rotated = createHarborObstacle({
      id: "rotated",
      label: "Rotated",
      kind: "breakwater",
      x: 100,
      z: 50,
      halfWidthM: 30,
      halfLengthM: 1,
      heightM: 6,
      yawRad: Math.PI / 4,
    });
    // Clockwise from above turns the local +X (east) end toward south-east (+X, +Z).
    const along = 25 / Math.SQRT2;
    expect(
      doesHullOverlapObstacle(makePose({ x: 100 + along, z: 50 + along }), racer, rotated),
    ).toBe(true);
    expect(
      doesHullOverlapObstacle(makePose({ x: 100 + along, z: 50 - along }), racer, rotated),
    ).toBe(false);
  });

  it("treats channel posts as round pilings", () => {
    const post = createHarborObstacle({
      id: "post",
      label: "Post",
      kind: "channel-post",
      x: 0,
      z: 0,
      halfWidthM: 1.2,
      halfLengthM: 1.2,
      heightM: 8,
    });
    const { hullRadius } = computeHullColliderGeometry(racer);
    const reach = 1.25 + hullRadius;
    expect(doesHullOverlapObstacle(makePose({ x: reach - 0.01 }), racer, post)).toBe(true);
    expect(doesHullOverlapObstacle(makePose({ x: reach + 0.01 }), racer, post)).toBe(false);
    const diagonal = (reach + 0.01) / Math.SQRT2;
    expect(
      doesHullOverlapObstacle(
        makePose({ x: diagonal, z: diagonal, headingRad: Math.PI / 4 }),
        racer,
        post,
      ),
    ).toBe(false);
  });
});

describe("course lookup and safe vessel placement", () => {
  const harbor = getCoursePreset("nearshore-harbor");
  const racer = getVesselProfile("racer-11m");
  const insideWall = makePose({
    x: 30.5,
    y: 0.7,
    z: 2.2,
    headingRad: Math.PI / 2,
    pitchRad: 0.1,
    rollRad: -0.3,
    vx: 3,
    vy: 0.4,
    vz: 0.2,
    angularVelocityWorld: { x: 0.1, y: 0.2, z: 0.3 },
  });
  const atRest = {
    y: 0,
    pitchRad: 0,
    rollRad: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    angularVelocityWorld: { x: 0, y: 0, z: 0 },
  };

  it("resolves presets, the open-water default, and custom courses by id", () => {
    const custom: CourseSpec = { ...harbor, id: "custom-course-7", presetId: "custom" };
    expect(resolveCourseById(harbor.id, [])).toBe(harbor);
    expect(resolveCourseById(DEFAULT_COURSE_SPEC.id, [])).toBe(DEFAULT_COURSE_SPEC);
    expect(resolveCourseById(custom.id, [custom])).toBe(custom);
    expect(resolveCourseById(custom.id, [])).toBeNull();
  });

  it("returns a clear pose untouched, including on obstacle-free courses", () => {
    const clear = makePose({ x: 3, z: -60, vx: 2 });
    const kept = resolveSafeVesselPose(clear, harbor, racer);
    expect(kept.relocated).toBe(false);
    expect(kept.pose).toBe(clear);
    expect(resolveSafeVesselPose(insideWall, DEFAULT_COURSE_SPEC, racer).pose).toBe(insideWall);
  });

  it("moves an embedded hull to a resting pose at the course spawn", () => {
    const { pose, relocated } = resolveSafeVesselPose(insideWall, harbor, racer);
    expect(relocated).toBe(true);
    expect(pose).toEqual({ ...atRest, x: 0, z: -95, headingRad: Math.PI });
    expect(doesHullOverlapAnyObstacle(pose, racer, harbor.obstacles)).toBeNull();
  });

  it("searches for nearby clear water when the spawn is missing or blocked", () => {
    const { spawnPose: _spawn, ...withoutSpawn } = harbor;
    void _spawn;
    const blocked: CourseSpec = { ...harbor, spawnPose: { x: 60, z: 0, headingRad: 0 } };
    for (const course of [withoutSpawn, blocked]) {
      const { pose, relocated } = resolveSafeVesselPose(insideWall, course, racer);
      expect(relocated).toBe(true);
      expect(pose).toMatchObject({ ...atRest, headingRad: insideWall.headingRad });
      expect(doesHullOverlapAnyObstacle(pose, racer, course.obstacles, 0.99)).toBeNull();
      expect(Math.hypot(pose.x - insideWall.x, pose.z - insideWall.z)).toBeLessThanOrEqual(24);
    }
  });

  it("still finds clear water when an obstacle is wider than the search rings", () => {
    const slab = createHarborObstacle({
      id: "slab",
      label: "Slab",
      kind: "breakwater",
      x: 10,
      z: -5,
      halfWidthM: 90,
      halfLengthM: 80,
      heightM: 6,
      yawRad: 0.3,
    });
    const course: CourseSpec = { ...DEFAULT_COURSE_SPEC, obstacles: [slab] };
    const { pose, relocated } = resolveSafeVesselPose(makePose(), course, racer);
    expect(relocated).toBe(true);
    expect(doesHullOverlapAnyObstacle(pose, racer, course.obstacles)).toBeNull();
  });

  it("keeps reset-to-origin for open water and uses a clear spawn elsewhere", () => {
    expect(resolveCourseResetPose(DEFAULT_COURSE_SPEC, racer)).toBeNull();
    expect(resolveCourseResetPose(harbor, racer)).toEqual({
      ...atRest,
      x: 0,
      z: -95,
      headingRad: Math.PI,
    });

    const originBlocked: CourseSpec = {
      ...DEFAULT_COURSE_SPEC,
      obstacles: [{ ...harbor.obstacles[4]!, x: 0, z: 0 }],
    };
    const pose = resolveCourseResetPose(originBlocked, racer)!;
    expect(doesHullOverlapAnyObstacle(pose, racer, originBlocked.obstacles)).toBeNull();
    expect(Math.hypot(pose.x, pose.z)).toBeGreaterThan(5);
  });
});

describe("committee boat mooring specs and resolveCourseMarkPhysicsGeometry", () => {
  it("configures heavy moored committee boats on windward-leeward and triangle-regatta start lines", () => {
    for (const presetId of ["windward-leeward", "triangle-regatta"] as const) {
      const course = getCoursePreset(presetId);
      const committee = course.marks.find((m) => m.role === "start-committee");
      expect(committee, `${presetId} should include a start-committee mark`).toBeDefined();
      expect(committee!.massKg).toBe(COMMITTEE_BOAT_MASS_KG);
      expect(committee!.massKg).toBeGreaterThanOrEqual(3000);
      expect(committee!.tetherStiffnessNpm).toBeGreaterThanOrEqual(5000);
      expect(committee!.tetherDampingNspm).toBeGreaterThanOrEqual(3000);
      expect(committee!.tetherLengthM).toBeLessThanOrEqual(3);

      const geom = resolveCourseMarkPhysicsGeometry(committee!);
      expect(geom).toEqual({
        kind: "boat-hull",
        halfExtents: COMMITTEE_BOAT_HALF_EXTENTS,
        centerY: COMMITTEE_BOAT_COLLIDER_CENTER_Y,
      });
    }
  });

  it("returns boat-hull cuboid geometry for start-committee marks even without explicit halfExtents", () => {
    const bareCommittee: CourseMarkSpec = {
      id: "custom-rc",
      label: "Custom RC",
      role: "start-committee",
      anchorX: 10,
      anchorZ: 20,
      collisionRadiusM: 0.75,
      heightM: 1.9,
      massKg: 140,
      tetherStiffnessNpm: 450,
      tetherDampingNspm: 180,
      tetherLengthM: 4.5,
      roundingSide: "gate",
    };
    expect(resolveCourseMarkPhysicsGeometry(bareCommittee)).toEqual({
      kind: "boat-hull",
      halfExtents: { x: 1.45, y: 0.9, z: 4.5 },
      centerY: COMMITTEE_BOAT_COLLIDER_CENTER_Y,
    });

    const customHalfExtents = { x: 1.6, y: 1.0, z: 5.0 };
    expect(
      resolveCourseMarkPhysicsGeometry({
        ...bareCommittee,
        role: "custom",
        colliderHalfExtents: customHalfExtents,
      }),
    ).toEqual({
      kind: "boat-hull",
      halfExtents: customHalfExtents,
      centerY: COMMITTEE_BOAT_COLLIDER_CENTER_Y,
    });
  });

  it("keeps cylindrical buoy geometry for racing marks, start pins, and harbor channel buoys", () => {
    const harbor = getCoursePreset("nearshore-harbor");
    for (const mark of harbor.marks) {
      expect(mark.role).not.toBe("start-committee");
      const geom = resolveCourseMarkPhysicsGeometry(mark);
      expect(geom).toEqual({
        kind: "buoy",
        halfHeight: mark.heightM * 0.5,
        radius: mark.collisionRadiusM,
        centerY: mark.heightM * 0.5 * 0.35,
      });
    }

    const wl = getCoursePreset("windward-leeward");
    const windward = wl.marks.find((m) => m.role === "windward")!;
    expect(resolveCourseMarkPhysicsGeometry(windward)).toEqual({
      kind: "buoy",
      halfHeight: windward.heightM * 0.5,
      radius: windward.collisionRadiusM,
      centerY: windward.heightM * 0.5 * 0.35,
    });
  });
});
