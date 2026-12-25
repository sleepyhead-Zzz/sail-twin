import {
  DEFAULT_COURSE_SPEC,
  DEG_TO_RAD,
  createHarborObstacle,
  type AppMode,
  type CourseGateSpec,
  type CourseMarkPhysicsGeometry,
  type CourseMarkSpec,
  type CoursePresetId,
  type CourseSpec,
  type HarborObstacleSpec,
  type SailboatPoseSnapshot,
  type TelemetryDatasetMeta,
  type Vec2,
  type Vec3,
  type VesselProfile,
} from "@/contracts";
import { headingToForwardXZ, shortestAngleDelta } from "./coordinates";

export const MARK_PROXIMITY_RADIUS_M = 50;
export const MARK_ROUNDING_MIN_SWEEP_RAD = 180 * DEG_TO_RAD;
export const GATE_MARK_PROXIMITY_M = 24;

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
    rounding: roundingSide,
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
    rounding: "gate",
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
    boundsRadiusM: 420,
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
    boundsRadiusM: 460,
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

/** Finds a course by id among the built-in presets, the open-water default, and custom courses. */
export function resolveCourseById(
  courseId: string,
  customCourses: readonly CourseSpec[],
): CourseSpec | null {
  if (courseId === DEFAULT_COURSE_SPEC.id) return DEFAULT_COURSE_SPEC;
  return (
    Object.values(COURSE_PRESETS).find((course) => course.id === courseId) ??
    customCourses.find((course) => course.id === courseId) ??
    null
  );
}

/**
 * Returns the id of the course a voyage was sailed on, or `null` when unknown.
 * Harbor-approach voyages saved before `meta.courseId` existed are recognized by their mission,
 * or by their id once a rename has dropped `meta.autoName`.
 */
export function resolveDatasetCourseId(meta: TelemetryDatasetMeta): string | null {
  if (meta.courseId !== undefined) return meta.courseId;
  const isHarborApproach =
    meta.id === "coach-harbor-approach" ||
    meta.id.startsWith("mission-harbor-approach-") ||
    (meta.autoName?.kind === "mission" && meta.autoName.missionId === "harbor-approach");
  return isHarborApproach ? COURSE_PRESETS["nearshore-harbor"].id : null;
}

export interface HarborObstacleVisibilityQuery {
  readonly mode: AppMode;
  readonly course: CourseSpec;
  readonly activeDatasetMeta: TelemetryDatasetMeta | null;
}

/**
 * Single source of truth for drawing harbor obstacles in 3D and on the 2D chart. Live and replay
 * have no collision physics, so obstacles show only for a replay sailed on the active course.
 */
export function shouldRenderHarborObstacles({
  mode,
  course,
  activeDatasetMeta,
}: HarborObstacleVisibilityQuery): boolean {
  if (course.obstacles.length === 0 || mode === "live") return false;
  if (mode === "simulation" || mode === "training") return true;
  if (activeDatasetMeta === null) return false;
  if (activeDatasetMeta.courseId !== undefined) return activeDatasetMeta.courseId === course.id;
  return (
    resolveDatasetCourseId(activeDatasetMeta) !== null && course.presetId === "nearshore-harbor"
  );
}

const VISUAL_HULL_HALF_BEAM_M = 1.85;
const SAFE_SEARCH_RING_STEP_M = 2;
const SAFE_SEARCH_RING_COUNT = 12;
const SAFE_SEARCH_DIRECTIONS = 16;

/** Hull capsule and keel box dimensions shared by Rapier colliders and 2D overlap checks. */
export function computeHullColliderGeometry(vessel: VesselProfile) {
  const { loaM, beamM, draftM, freeboardM } = vessel.dimensions;
  const hullRadius = Math.max(beamM * 0.5, VISUAL_HULL_HALF_BEAM_M * vessel.visualScale);
  return {
    hullRadius,
    hullHalfLength: Math.max(0.25, loaM * 0.5 - hullRadius),
    // Below a racing buoy's center of mass, so a hit tips the buoy instead of just sliding it.
    hullCenterY: freeboardM * 0.15,
    keelHalfWidth: Math.max(0.12, beamM * 0.08),
    keelHalfHeight: Math.max(0.2, draftM * 0.45),
    keelHalfLength: Math.max(0.35, loaM * 0.14),
    keelCenterY: -draftM * 0.5,
  };
}

/** Horizontal margin from an obstacle's nominal footprint to its visual envelope, in metres. */
export function getObstacleCollisionPaddingM(obstacle: HarborObstacleSpec): number {
  // Breakwater: overhanging crown cap. Piers: rubber fenders. Posts: flared piling base.
  if (obstacle.kind === "breakwater") return 0.15;
  return obstacle.kind === "channel-post" ? 0.05 : 0.25;
}

/** Collision radius of a round channel post, including its padding. */
export function getChannelPostCollisionRadiusM(obstacle: HarborObstacleSpec): number {
  return (
    Math.min(obstacle.halfWidthM, obstacle.halfLengthM) + getObstacleCollisionPaddingM(obstacle)
  );
}

function pointToBoxDistance(x: number, z: number, hx: number, hz: number): number {
  return Math.hypot(Math.max(0, Math.abs(x) - hx), Math.max(0, Math.abs(z) - hz));
}

function pointToSegmentDistance(x: number, z: number, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(x - a.x - t * dx, z - a.z - t * dz);
}

/** Separating-axis test between segment `ab` and the origin-centered box `[±hx] × [±hz]`. */
function segmentIntersectsBox(a: Vec2, b: Vec2, hx: number, hz: number): boolean {
  if (Math.min(a.x, b.x) > hx || Math.max(a.x, b.x) < -hx) return false;
  if (Math.min(a.z, b.z) > hz || Math.max(a.z, b.z) < -hz) return false;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  return Math.abs(crossXZ(a.x, a.z, dx, dz)) <= hx * Math.abs(dz) + hz * Math.abs(dx);
}

function segmentToBoxDistance(a: Vec2, b: Vec2, hx: number, hz: number): number {
  if (segmentIntersectsBox(a, b, hx, hz)) return 0;
  return Math.min(
    pointToBoxDistance(a.x, a.z, hx, hz),
    pointToBoxDistance(b.x, b.z, hx, hz),
    pointToSegmentDistance(hx, hz, a, b),
    pointToSegmentDistance(hx, -hz, a, b),
    pointToSegmentDistance(-hx, hz, a, b),
    pointToSegmentDistance(-hx, -hz, a, b),
  );
}

type HullPlacement = Pick<SailboatPoseSnapshot, "x" | "z" | "headingRad">;

/** Exact horizontal overlap test between the upright hull capsule and one padded obstacle. */
export function doesHullOverlapObstacle(
  pose: HullPlacement,
  vessel: VesselProfile,
  obstacle: HarborObstacleSpec,
  extraMarginM = 0,
): boolean {
  const { hullRadius, hullHalfLength } = computeHullColliderGeometry(vessel);
  const forward = headingToForwardXZ(pose.headingRad);
  const cos = Math.cos(obstacle.yawRad);
  const sin = Math.sin(obstacle.yawRad);
  const toLocal = (along: number): Vec2 => {
    const dx = pose.x + forward.x * along - obstacle.x;
    const dz = pose.z + forward.z * along - obstacle.z;
    return { x: dx * cos + dz * sin, z: dz * cos - dx * sin };
  };
  const bow = toLocal(hullHalfLength);
  const stern = toLocal(-hullHalfLength);
  const reach = hullRadius + extraMarginM;
  if (obstacle.kind === "channel-post") {
    return (
      pointToSegmentDistance(0, 0, bow, stern) < reach + getChannelPostCollisionRadiusM(obstacle)
    );
  }
  const padding = getObstacleCollisionPaddingM(obstacle);
  return (
    segmentToBoxDistance(
      bow,
      stern,
      obstacle.halfWidthM + padding,
      obstacle.halfLengthM + padding,
    ) < reach
  );
}

/** Returns the first obstacle the hull overlaps, or `null` in clear water. */
export function doesHullOverlapAnyObstacle(
  pose: HullPlacement,
  vessel: VesselProfile,
  obstacles: readonly HarborObstacleSpec[],
  extraMarginM = 0,
): HarborObstacleSpec | null {
  return obstacles.find((o) => doesHullOverlapObstacle(pose, vessel, o, extraMarginM)) ?? null;
}

function createRestingPose({ x, z, headingRad }: HullPlacement): SailboatPoseSnapshot {
  return {
    x,
    y: 0,
    z,
    headingRad,
    pitchRad: 0,
    rollRad: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    angularVelocityWorld: { x: 0, y: 0, z: 0 },
  };
}

function findNearestClearPlacement(
  { x, z, headingRad }: HullPlacement,
  obstacles: readonly HarborObstacleSpec[],
  vessel: VesselProfile,
  marginM: number,
): HullPlacement {
  for (let ring = 1; ring <= SAFE_SEARCH_RING_COUNT; ring++) {
    const radius = ring * SAFE_SEARCH_RING_STEP_M;
    for (let i = 0; i < SAFE_SEARCH_DIRECTIONS; i++) {
      const angle = (i * 2 * Math.PI) / SAFE_SEARCH_DIRECTIONS;
      const candidate = {
        x: x + radius * Math.sin(angle),
        z: z - radius * Math.cos(angle),
        headingRad,
      };
      if (!doesHullOverlapAnyObstacle(candidate, vessel, obstacles, marginM)) return candidate;
    }
  }
  // Boxed in beyond the search rings: go east of every obstacle's bounding circle.
  const clearEastX = Math.max(
    ...obstacles.map(
      (o) => o.x + Math.hypot(o.halfWidthM, o.halfLengthM) + 2 * getObstacleCollisionPaddingM(o),
    ),
  );
  return { x: clearEastX + vessel.dimensions.loaM * 0.5 + marginM, z, headingRad };
}

/**
 * Keeps a teleported hull out of harbor obstacles. A clear pose is returned as is; an overlapping
 * one is replaced by a resting pose at the course spawn, or in the nearest clear water.
 */
export function resolveSafeVesselPose(
  desiredPose: SailboatPoseSnapshot,
  course: CourseSpec,
  vessel: VesselProfile,
  marginM = 1.0,
): { readonly pose: SailboatPoseSnapshot; readonly relocated: boolean } {
  const { obstacles, spawnPose } = course;
  if (!doesHullOverlapAnyObstacle(desiredPose, vessel, obstacles)) {
    return { pose: desiredPose, relocated: false };
  }
  const placement =
    spawnPose && !doesHullOverlapAnyObstacle(spawnPose, vessel, obstacles)
      ? spawnPose
      : findNearestClearPlacement(desiredPose, obstacles, vessel, marginM);
  return { pose: createRestingPose(placement), relocated: true };
}

/** Pose for a simulation reset, or `null` when the course has no preference over the origin. */
export function resolveCourseResetPose(
  course: CourseSpec,
  vessel: VesselProfile,
): SailboatPoseSnapshot | null {
  if (!course.spawnPose && course.obstacles.length === 0) return null;
  const start = createRestingPose(course.spawnPose ?? { x: 0, z: 0, headingRad: 0 });
  return resolveSafeVesselPose(start, course, vessel).pose;
}
