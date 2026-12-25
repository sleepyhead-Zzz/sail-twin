import {
  DEFAULT_COURSE_SPEC,
  DEG_TO_RAD,
  type AppMode,
  type CourseGateSpec,
  type CourseMarkSpec,
  type CourseSpec,
  type TelemetryDatasetMeta,
  type Vec2,
} from "@/contracts";
import { shortestAngleDelta } from "../coordinates";
import { COURSE_PRESETS } from "./presets";

export const MARK_PROXIMITY_RADIUS_M = 50;
export const MARK_ROUNDING_MIN_SWEEP_RAD = 180 * DEG_TO_RAD;
export const GATE_MARK_PROXIMITY_M = 24;

export function crossXZ(ax: number, az: number, bx: number, bz: number): number {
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
  return activeDatasetMeta.courseId === course.id;
}
