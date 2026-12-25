export * from "./presets";
export {
  GATE_MARK_PROXIMITY_M,
  MARK_PROXIMITY_RADIUS_M,
  MARK_ROUNDING_MIN_SWEEP_RAD,
  createMarkRoundingTracker,
  didCrossGate,
  distanceToCourseBoundaryM,
  isOutOfCourseBounds,
  resolveCourseById,
  shouldRenderHarborObstacles,
  stepMarkRounding,
  type HarborObstacleVisibilityQuery,
  type MarkRoundingTracker,
} from "./geometry";
export * from "./collision";
