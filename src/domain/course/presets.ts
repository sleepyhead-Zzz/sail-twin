import {
  createHarborObstacle,
  type CourseMarkPhysicsGeometry,
  type CourseMarkSpec,
  type CoursePresetId,
  type CourseSpec,
  type Vec3,
} from "@/contracts";

export const BUILTIN_COURSE_PRESET_IDS: readonly Exclude<CoursePresetId, "custom">[] = [
  "windward-leeward",
  "triangle-regatta",
  "nearshore-harbor",
] as const;

export const COMMITTEE_BOAT_HALF_EXTENTS: Vec3 = { x: 1.45, y: 0.9, z: 4.5 };
export const COMMITTEE_BOAT_COLLIDER_CENTER_Y = 0.25;
export const COMMITTEE_BOAT_MASS_KG = 3600;
export const COMMITTEE_BOAT_TETHER_STIFFNESS_NPM = 6500;
export const COMMITTEE_BOAT_TETHER_DAMPING_NSPM = 4400;
export const COMMITTEE_BOAT_TETHER_LENGTH_M = 2.5;

function createBuoy(
  id: string,
  label: string,
  role: CourseMarkSpec["role"],
  anchorX: number,
  anchorZ: number,
  roundingSide: CourseMarkSpec["roundingSide"],
  color: string,
): CourseMarkSpec {
  const isRaceMark = role === "windward" || role === "wing" || role === "leeward";
  return {
    id,
    label,
    role,
    anchorX,
    anchorZ,
    collisionRadiusM: 0.75,
    heightM: isRaceMark ? 2.8 : 1.9,
    massKg: 140,
    tetherStiffnessNpm: 450,
    tetherDampingNspm: 180,
    tetherLengthM: 4.5,
    roundingSide,
    color,
  };
}

function createCommitteeBoatMark(
  id: string,
  label: string,
  anchorX: number,
  anchorZ: number,
  headingRad = 0,
): CourseMarkSpec {
  return {
    id,
    label,
    role: "start-committee",
    anchorX,
    anchorZ,
    collisionRadiusM: 3.2,
    heightM: 2.5,
    massKg: COMMITTEE_BOAT_MASS_KG,
    tetherStiffnessNpm: COMMITTEE_BOAT_TETHER_STIFFNESS_NPM,
    tetherDampingNspm: COMMITTEE_BOAT_TETHER_DAMPING_NSPM,
    tetherLengthM: COMMITTEE_BOAT_TETHER_LENGTH_M,
    roundingSide: "gate",
    color: "#f97316",
    colliderHalfExtents: COMMITTEE_BOAT_HALF_EXTENTS,
    headingRad,
  };
}

/**
 * Resolves the rigid-body collider shape for a course mark.
 * Moored committee boats use a hull-sized cuboid (`~9.0m x 2.9m`); all circular racing marks
 * and channel buoys use a vertical cylinder collider.
 */
export function resolveCourseMarkPhysicsGeometry(mark: CourseMarkSpec): CourseMarkPhysicsGeometry {
  if (mark.role === "start-committee" || mark.colliderHalfExtents !== undefined) {
    return {
      kind: "boat-hull",
      halfExtents: mark.colliderHalfExtents ?? COMMITTEE_BOAT_HALF_EXTENTS,
      centerY: COMMITTEE_BOAT_COLLIDER_CENTER_Y,
    };
  }
  const halfHeight = mark.heightM * 0.5;
  return {
    kind: "buoy",
    halfHeight,
    radius: mark.collisionRadiusM,
    centerY: halfHeight * 0.35,
  };
}

export const COURSE_PRESETS: Readonly<Record<Exclude<CoursePresetId, "custom">, CourseSpec>> = {
  "windward-leeward": {
    id: "course-windward-leeward",
    name: "Windward-Leeward Course",
    presetId: "windward-leeward",
    description: "Classic open-water upwind beat and downwind run with start/finish gate.",
    startGate: { port: { x: -28, z: 35 }, starboard: { x: 28, z: 35 } },
    finishGate: { port: { x: -28, z: 35 }, starboard: { x: 28, z: 35 } },
    boundary: { centerX: 0, centerZ: -45, radiusM: 420 },
    spawnPose: { x: 0, z: 52, headingRad: 0 },
    marks: [
      createBuoy("wl-start-port", "Start Pin", "start-pin", -28, 35, "gate", "#eab308"),
      createCommitteeBoatMark("wl-start-stbd", "Committee Buoy", 28, 35, 0),
      createBuoy("wl-windward", "Windward Mark", "windward", 0, -140, "port", "#f97316"),
      createBuoy("wl-leeward", "Leeward Mark", "leeward", 0, 68, "port", "#06b6d4"),
    ],
    obstacles: [],
  },
  "triangle-regatta": {
    id: "course-triangle-regatta",
    name: "Olympic Triangle Regatta",
    presetId: "triangle-regatta",
    description: "Upwind beat, beam-reach wing mark, and broad-reach leg to the leeward mark.",
    startGate: { port: { x: -28, z: 55 }, starboard: { x: 28, z: 55 } },
    finishGate: { port: { x: -28, z: 55 }, starboard: { x: 28, z: 55 } },
    boundary: { centerX: -35, centerZ: -50, radiusM: 460 },
    spawnPose: { x: 0, z: 80, headingRad: 0 },
    marks: [
      createBuoy("tri-start-port", "Start Pin", "start-pin", -28, 55, "gate", "#eab308"),
      createCommitteeBoatMark("tri-start-stbd", "Committee Buoy", 28, 55, 0),
      createBuoy("tri-windward", "Windward Mark", "windward", 0, -145, "port", "#f97316"),
      createBuoy("tri-wing", "Wing Mark", "wing", -135, -35, "port", "#a855f7"),
      createBuoy("tri-leeward", "Leeward Mark", "leeward", 0, 25, "port", "#06b6d4"),
    ],
    obstacles: [],
  },
  "nearshore-harbor": {
    id: "course-nearshore-harbor",
    name: "Nearshore Training Harbor",
    presetId: "nearshore-harbor",
    description:
      "Protected breakwater basin with entrance channel beacons, turning mark, and floating marina piers.",
    // Southbound entrance gate (port east +X, starboard west -X) & northbound exit finish gate.
    startGate: { port: { x: 18, z: -28 }, starboard: { x: -18, z: -28 } },
    finishGate: { port: { x: -18, z: -28 }, starboard: { x: 18, z: -28 } },
    boundary: { centerX: 0, centerZ: 0, radiusM: 280 },
    spawnPose: { x: 0, z: -95, headingRad: Math.PI },
    marks: [
      createBuoy("harbor-outer-mark", "Fairway Mark", "windward", 0, -75, "port", "#f97316"),
      createBuoy("harbor-channel-port", "Port Channel Buoy", "channel", 18, -28, "gate", "#ef4444"),
      createBuoy(
        "harbor-channel-stbd",
        "Starboard Channel Buoy",
        "channel",
        -18,
        -28,
        "gate",
        "#22c55e",
      ),
      createBuoy("harbor-basin-mark", "Basin Turning Mark", "wing", 0, 48, "starboard", "#06b6d4"),
    ],
    obstacles: [
      createHarborObstacle({
        id: "bw-west",
        label: "West Breakwater",
        kind: "breakwater",
        x: -88,
        z: 0,
        halfWidthM: 60,
        halfLengthM: 6,
        heightM: 7.5,
        centerY: 0.5,
      }),
      createHarborObstacle({
        id: "bw-east",
        label: "East Breakwater",
        kind: "breakwater",
        x: 88,
        z: 0,
        halfWidthM: 60,
        halfLengthM: 6,
        heightM: 7.5,
        centerY: 0.5,
      }),
      createHarborObstacle({
        id: "bw-west-arm",
        label: "West Basin Wall",
        kind: "breakwater",
        x: -142,
        z: 66,
        halfWidthM: 6,
        halfLengthM: 66,
        heightM: 7.5,
        centerY: 0.5,
      }),
      createHarborObstacle({
        id: "bw-east-arm",
        label: "East Basin Wall",
        kind: "breakwater",
        x: 142,
        z: 66,
        halfWidthM: 6,
        halfLengthM: 66,
        heightM: 7.5,
        centerY: 0.5,
      }),
      createHarborObstacle({
        id: "dock-main",
        label: "Main Marina Pier",
        kind: "dock",
        x: 0,
        z: 108,
        halfWidthM: 48,
        halfLengthM: 5.5,
        heightM: 4.5,
        centerY: -0.5,
      }),
      createHarborObstacle({
        id: "dock-finger-west",
        label: "West Finger Jetty",
        kind: "dock",
        x: -42,
        z: 86,
        halfWidthM: 4,
        halfLengthM: 18,
        heightM: 4.2,
        centerY: -0.6,
      }),
      createHarborObstacle({
        id: "dock-finger-east",
        label: "East Finger Jetty",
        kind: "dock",
        x: 42,
        z: 86,
        halfWidthM: 4,
        halfLengthM: 18,
        heightM: 4.2,
        centerY: -0.6,
      }),
      createHarborObstacle({
        id: "post-entrance-port",
        label: "East Entrance Beacon",
        kind: "channel-post",
        x: 26,
        z: -7,
        halfWidthM: 1.2,
        halfLengthM: 1.2,
        heightM: 8.5,
        centerY: 1.5,
        beaconColor: "red",
      }),
      createHarborObstacle({
        id: "post-entrance-stbd",
        label: "West Entrance Beacon",
        kind: "channel-post",
        x: -26,
        z: -7,
        halfWidthM: 1.2,
        halfLengthM: 1.2,
        heightM: 8.5,
        centerY: 1.5,
        beaconColor: "green",
      }),
    ],
  },
};

export function getCoursePreset(id: Exclude<CoursePresetId, "custom">): CourseSpec {
  return COURSE_PRESETS[id];
}
