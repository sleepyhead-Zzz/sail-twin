import type { Vec2, Vec3 } from "./coordinates";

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

export type CoursePresetId =
  | "windward-leeward"
  | "triangle-regatta"
  | "nearshore-harbor"
  | "custom";

export type CourseMarkRole =
  | "windward"
  | "leeward"
  | "wing"
  | "start-pin"
  | "start-committee"
  | "channel"
  | "custom";

export type RoundingDirection = "port" | "starboard" | "gate";

export interface CourseGateSpec {
  readonly port: Vec2;
  readonly starboard: Vec2;
}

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
  /** Required race/training rounding side. */
  readonly roundingSide: RoundingDirection;
  /** Optional alias kept synced with `roundingSide`. */
  readonly rounding?: RoundingDirection;
  /** Optional display accent color hex string. */
  readonly color?: string;
  /** Optional 3D hull half-extents (m) for non-cylindrical marks such as a committee boat. */
  readonly colliderHalfExtents?: Vec3;
  /** Optional moored heading in radians (compass clockwise from north -Z). */
  readonly headingRad?: number;
}

export type CourseMarkPhysicsGeometry =
  | {
      readonly kind: "boat-hull";
      readonly halfExtents: Vec3;
      readonly centerY: number;
    }
  | {
      readonly kind: "buoy";
      readonly halfHeight: number;
      readonly radius: number;
      readonly centerY: number;
    };

export type HarborObstacleKind = "breakwater" | "dock" | "channel-post" | "pier" | "jetty";

export interface HarborObstacleSpec {
  readonly id: string;
  readonly label: string;
  readonly kind: HarborObstacleKind;
  /** World-frame horizontal center X (east, m). */
  readonly x: number;
  /** World-frame horizontal center Z (south, m). */
  readonly z: number;
  /** Half-width along local X in metres. */
  readonly halfWidthM: number;
  /** Half-length along local Z in metres. */
  readonly halfLengthM: number;
  /** Full vertical height in metres. */
  readonly heightM: number;
  /** Y-axis clockwise yaw rotation in radians. */
  readonly yawRad: number;
  /** World-frame 3D collider center synchronized with (x, z). */
  readonly center: Vec3;
  /** 3D cuboid half-extents synchronized with (halfWidthM, heightM / 2, halfLengthM). */
  readonly halfExtents: Vec3;
  /** Optional navigation light color for channel posts. */
  readonly beaconColor?: "red" | "green" | "white";
}

export interface HarborObstacleInput {
  readonly id: string;
  readonly label: string;
  readonly kind: HarborObstacleKind;
  readonly x: number;
  readonly z: number;
  readonly halfWidthM: number;
  readonly halfLengthM: number;
  readonly heightM: number;
  readonly yawRad?: number;
  /** Vertical midpoint relative to waterline (defaults to 0, spanning [-heightM/2, +heightM/2]). */
  readonly centerY?: number;
  readonly beaconColor?: "red" | "green" | "white";
}

export function createHarborObstacle(input: HarborObstacleInput): HarborObstacleSpec {
  const yawRad = input.yawRad ?? 0;
  const centerY = input.centerY ?? 0;
  return {
    id: input.id,
    label: input.label,
    kind: input.kind,
    x: input.x,
    z: input.z,
    halfWidthM: input.halfWidthM,
    halfLengthM: input.halfLengthM,
    heightM: input.heightM,
    yawRad,
    center: { x: input.x, y: centerY, z: input.z },
    halfExtents: { x: input.halfWidthM, y: input.heightM / 2, z: input.halfLengthM },
    ...(input.beaconColor !== undefined ? { beaconColor: input.beaconColor } : {}),
  };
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
  readonly presetId: CoursePresetId;
  readonly description?: string;
  readonly marks: readonly CourseMarkSpec[];
  readonly obstacles: readonly HarborObstacleSpec[];
  readonly startGate?: CourseGateSpec;
  readonly finishGate?: CourseGateSpec;
  readonly startLine?: CourseStartLineSpec;
  /** Circular course boundary radius in metres (centered at boundary or origin). */
  readonly boundsRadiusM?: number;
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
    roundingSide: "starboard",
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
    roundingSide: "starboard",
    rounding: "starboard",
    color: "#f97316",
  },
];

export const DEFAULT_COURSE_SPEC: CourseSpec = {
  id: "open-water-default",
  name: "Open Water Course",
  presetId: "custom",
  marks: DEFAULT_COURSE_MARKS,
  obstacles: [],
  boundsRadiusM: 600,
  boundary: { centerX: 0, centerZ: 0, radiusM: 600 },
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
