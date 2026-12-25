import type { Vec3 } from "./coordinates";

export type CollisionKind = "buoy" | "dock" | "breakwater" | "boundary";

export interface CollisionEvent {
  readonly kind: CollisionKind;
  readonly targetId: string;
  readonly impactSpeedMps: number;
  readonly timestampSec: number;
  readonly worldX: number;
  readonly worldZ: number;
}

declare const writableCollisionEvent: unique symbol;
export type MutableCollisionEvent = {
  -readonly [K in keyof CollisionEvent]: CollisionEvent[K];
} & {
  readonly [writableCollisionEvent]: true;
};

export type CourseMarkRole =
  | "windward"
  | "leeward"
  | "wing"
  | "start-pin"
  | "start-committee"
  | "channel"
  | "custom";

export type RoundingDirection = "port" | "starboard" | "gate";

export interface CourseMarkSpec {
  readonly id: string;
  readonly label: string;
  readonly role: CourseMarkRole;
  /** World-frame mooring anchor X (east, m). */
  readonly anchorX: number;
  /** World-frame mooring anchor Z (south, m). */
  readonly anchorZ: number;
  /** Buoy hull collision radius in metres. */
  readonly collisionRadiusM: number;
  /** Total buoy vertical height in metres. */
  readonly heightM: number;
  /** Dynamic buoy rigid-body mass in kg. */
  readonly massKg: number;
  /** Horizontal mooring tether spring stiffness in N/m. */
  readonly tetherStiffnessNpm: number;
  /** Horizontal mooring tether linear damping in N·s/m. */
  readonly tetherDampingNspm: number;
  /** Maximum horizontal mooring excursion radius in metres. */
  readonly tetherLengthM: number;
  /** Optional race/training rounding side. */
  readonly rounding?: RoundingDirection;
  /** Optional display accent color hex string. */
  readonly color?: string;
}

export type HarborObstacleKind = "dock" | "breakwater" | "pier" | "jetty";

export interface HarborObstacleSpec {
  readonly id: string;
  readonly label: string;
  readonly kind: HarborObstacleKind;
  /** World-frame center position in metres. */
  readonly center: Vec3;
  /** Half-extents (halfWidth X, halfHeight Y, halfLength Z) in metres. */
  readonly halfExtents: Vec3;
  /** Y-axis clockwise yaw rotation in radians. */
  readonly yawRad: number;
}

export interface CourseStartLineSpec {
  readonly portPinId: string;
  readonly starboardCommitteeId: string;
}

export interface CourseBoundarySpec {
  readonly centerX: number;
  readonly centerZ: number;
  readonly radiusM: number;
}

export interface CourseSpawnPose {
  readonly x: number;
  readonly z: number;
  readonly headingRad: number;
}

export interface CourseSpec {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly marks: readonly CourseMarkSpec[];
  readonly obstacles: readonly HarborObstacleSpec[];
  readonly startLine?: CourseStartLineSpec;
  readonly boundary?: CourseBoundarySpec;
  readonly spawnPose?: CourseSpawnPose;
}

/** Default open-water course aligned with the built-in track's two turning marks. */
export const DEFAULT_COURSE_MARKS: readonly CourseMarkSpec[] = [
  {
    id: "mark-windward",
    label: "Windward Mark",
    role: "windward",
    anchorX: -9.5,
    anchorZ: -23.5,
    collisionRadiusM: 0.75,
    heightM: 1.9,
    massKg: 140,
    tetherStiffnessNpm: 450,
    tetherDampingNspm: 180,
    tetherLengthM: 4.5,
    rounding: "starboard",
    color: "#f97316",
  },
  {
    id: "mark-wing",
    label: "Wing Mark",
    role: "wing",
    anchorX: 91,
    anchorZ: -37.5,
    collisionRadiusM: 0.75,
    heightM: 1.9,
    massKg: 140,
    tetherStiffnessNpm: 450,
    tetherDampingNspm: 180,
    tetherLengthM: 4.5,
    rounding: "starboard",
    color: "#f97316",
  },
];

export const DEFAULT_COURSE_SPEC: CourseSpec = {
  id: "open-water-default",
  name: "Open Water Course",
  marks: DEFAULT_COURSE_MARKS,
  obstacles: [],
};

export function createEmptyCollisionEvent(): MutableCollisionEvent {
  return {
    kind: "buoy",
    targetId: "",
    impactSpeedMps: 0,
    timestampSec: 0,
    worldX: 0,
    worldZ: 0,
  } as MutableCollisionEvent;
}

export function copyCollisionEvent(target: MutableCollisionEvent, source: CollisionEvent): void {
  target.kind = source.kind;
  target.targetId = source.targetId;
  target.impactSpeedMps = source.impactSpeedMps;
  target.timestampSec = source.timestampSec;
  target.worldX = source.worldX;
  target.worldZ = source.worldZ;
}
