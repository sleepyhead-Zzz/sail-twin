import type {
  CourseSpec,
  HarborObstacleSpec,
  SailboatPoseSnapshot,
  Vec2,
  VesselProfile,
} from "@/contracts";
import { headingToForwardXZ } from "../coordinates";
import { clamp } from "../math";
import { crossXZ } from "./geometry";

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
  const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz), 0, 1);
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
