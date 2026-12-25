import {
  DEG_TO_RAD,
  createHarborObstacle,
  type CourseGateSpec,
  type CourseMarkSpec,
  type CoursePresetId,
  type CourseSpec,
  type Vec2,
} from "@/contracts";
import { shortestAngleDelta } from "./coordinates";

export const MARK_PROXIMITY_RADIUS_M = 50;
export const MARK_ROUNDING_MIN_SWEEP_RAD = 180 * DEG_TO_RAD;
export const GATE_MARK_PROXIMITY_M = 24;

export const BUILTIN_COURSE_PRESET_IDS: readonly Exclude<CoursePresetId, "custom">[] = [
  "windward-leeward",
  "triangle-regatta",
  "nearshore-harbor",
] as const;

function createBuoy(
  id: string,
  label: string,
  role: CourseMarkSpec["role"],
  anchorX: number,
  anchorZ: number,
  roundingSide: CourseMarkSpec["roundingSide"],
  color: string,
): CourseMarkSpec {
  return {
    id,
    label,
    role,
    anchorX,
    anchorZ,
    collisionRadiusM: 0.75,
    heightM: 1.9,
    massKg: 140,
    tetherStiffnessNpm: 450,
    tetherDampingNspm: 180,
    tetherLengthM: 4.5,
    roundingSide,
    rounding: roundingSide,
    color,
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
    boundsRadiusM: 420,
    boundary: { centerX: 0, centerZ: -45, radiusM: 420 },
    spawnPose: { x: 0, z: 52, headingRad: 0 },
    marks: [
      createBuoy("wl-start-port", "Start Pin", "start-pin", -28, 35, "gate", "#eab308"),
      createBuoy("wl-start-stbd", "Committee Buoy", "start-committee", 28, 35, "gate", "#f97316"),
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
    boundsRadiusM: 460,
    boundary: { centerX: -35, centerZ: -50, radiusM: 460 },
    spawnPose: { x: 0, z: 80, headingRad: 0 },
    marks: [
      createBuoy("tri-start-port", "Start Pin", "start-pin", -28, 55, "gate", "#eab308"),
      createBuoy("tri-start-stbd", "Committee Buoy", "start-committee", 28, 55, "gate", "#f97316"),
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
    boundsRadiusM: 280,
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

function crossXZ(ax: number, az: number, bx: number, bz: number): number {
  return ax * bz - az * bx;
}

/**
 * Tests whether the boat trajectory segment `prevPos -> currPos` crossed `gate`.
 * Forward crossing direction (`expectedDirSign = +1`) places `gate.port` on port (left)
 * and `gate.starboard` on starboard (right). Pass `-1` for reverse crossing or omit for either.
 */
export function didCrossGate(
  prevPos: Vec2,
  currPos: Vec2,
  gate: CourseGateSpec,
  expectedDirSign?: 1 | -1,
): boolean {
  const vx = currPos.x - prevPos.x;
  const vz = currPos.z - prevPos.z;
  const gx = gate.starboard.x - gate.port.x;
  const gz = gate.starboard.z - gate.port.z;

  const denom = crossXZ(vx, vz, gx, gz);
  if (Math.abs(denom) < 1e-9) return false;

  const dx = gate.port.x - prevPos.x;
  const dz = gate.port.z - prevPos.z;
  const t = crossXZ(dx, dz, gx, gz) / denom;
  const u = crossXZ(dx, dz, vx, vz) / denom;

  // Exclude t === 0 so consecutive segments sharing an endpoint on the line do not double-count.
  if (t <= 0 || t > 1 || u < 0 || u > 1) return false;

  if (expectedDirSign !== undefined) {
    // Forward normal of (port -> starboard) in right-handed XZ is (gz, -gx).
    const forwardDot = vx * gz - vz * gx;
    const actualSign = forwardDot > 0 ? 1 : forwardDot < 0 ? -1 : 0;
    if (actualSign !== expectedDirSign) return false;
  }

  return true;
}

export interface MarkRoundingTracker {
  readonly proximityRadiusM: number;
  readonly minSweepRad: number;
  readonly accumulatedAngleRad: number;
  readonly insideZone: boolean;
  readonly rounded: boolean;
  readonly wrongWayDetected: boolean;
}

export function createMarkRoundingTracker(
  proximityRadiusM = MARK_PROXIMITY_RADIUS_M,
  minSweepRad = MARK_ROUNDING_MIN_SWEEP_RAD,
): MarkRoundingTracker {
  return {
    proximityRadiusM,
    minSweepRad,
    accumulatedAngleRad: 0,
    insideZone: false,
    rounded: false,
    wrongWayDetected: false,
  };
}

/**
 * Advances mark-rounding geometry for one step `prevPos -> currPos` around `mark`.
 * Enforces `mark.roundingSide`:
 * - `"port"` requires counter-clockwise winding (`accumulatedAngleRad <= -minSweepRad`).
 * - `"starboard"` requires clockwise winding (`accumulatedAngleRad >= +minSweepRad`).
 * - `"gate"` accepts proximity pass within `GATE_MARK_PROXIMITY_M` or full sweep either way.
 * Wrong-side roundings set `wrongWayDetected: true` and strictly NEVER set `rounded: true`.
 */
export function stepMarkRounding(
  tracker: MarkRoundingTracker,
  prevPos: Vec2,
  currPos: Vec2,
  mark: CourseMarkSpec,
): MarkRoundingTracker {
  if (tracker.rounded) return tracker;

  const prevDx = prevPos.x - mark.anchorX;
  const prevDz = prevPos.z - mark.anchorZ;
  const currDx = currPos.x - mark.anchorX;
  const currDz = currPos.z - mark.anchorZ;
  const prevDist = Math.hypot(prevDx, prevDz);
  const currDist = Math.hypot(currDx, currDz);

  if (mark.roundingSide === "gate" && currDist <= GATE_MARK_PROXIMITY_M) {
    return {
      ...tracker,
      insideZone: true,
      rounded: true,
    };
  }

  const inZoneNow = currDist <= tracker.proximityRadiusM;
  if (!inZoneNow) {
    if (!tracker.insideZone && tracker.accumulatedAngleRad === 0) return tracker;
    return {
      ...tracker,
      accumulatedAngleRad: 0,
      insideZone: false,
    };
  }

  // Only accumulate winding once both endpoints are meaningful outside the buoy center.
  if (prevDist < 1e-4 || currDist < 1e-4) {
    return { ...tracker, insideZone: true };
  }

  const prevAngle = Math.atan2(prevDz, prevDx);
  const currAngle = Math.atan2(currDz, currDx);
  const deltaRad = shortestAngleDelta(prevAngle, currAngle);
  const nextAccum = tracker.insideZone ? tracker.accumulatedAngleRad + deltaRad : deltaRad;

  let rounded = false;
  let wrongWayDetected = tracker.wrongWayDetected;

  if (mark.roundingSide === "port") {
    if (nextAccum <= -tracker.minSweepRad) rounded = true;
    else if (nextAccum >= tracker.minSweepRad) wrongWayDetected = true;
  } else if (mark.roundingSide === "starboard") {
    if (nextAccum >= tracker.minSweepRad) rounded = true;
    else if (nextAccum <= -tracker.minSweepRad) wrongWayDetected = true;
  } else {
    if (Math.abs(nextAccum) >= tracker.minSweepRad) rounded = true;
  }

  return {
    ...tracker,
    accumulatedAngleRad: nextAccum,
    insideZone: true,
    rounded,
    wrongWayDetected,
  };
}

/**
 * Signed distance from `pos` to the course boundary (positive inside, negative outside).
 * Returns `null` when the course has no boundary defined.
 */
export function distanceToCourseBoundaryM(pos: Vec2, course: CourseSpec): number | null {
  if (course.boundary) {
    const { centerX, centerZ, radiusM } = course.boundary;
    return radiusM - Math.hypot(pos.x - centerX, pos.z - centerZ);
  }
  if (course.boundsRadiusM !== undefined) {
    return course.boundsRadiusM - Math.hypot(pos.x, pos.z);
  }
  return null;
}

/** Returns `true` when `pos` lies strictly outside the course boundary radius. */
export function isOutOfCourseBounds(pos: Vec2, course: CourseSpec): boolean {
  const margin = distanceToCourseBoundaryM(pos, course);
  return margin !== null && margin < 0;
}
