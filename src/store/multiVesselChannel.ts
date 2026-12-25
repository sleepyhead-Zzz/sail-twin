import {
  createNeutralVesselPoseSnapshot,
  type CanonicalTelemetryFrame,
  type MutableVesselPoseSnapshot,
  type VesselPoseSnapshot,
} from "@/contracts";

export const MAX_COMPARISON_VESSELS = 6;

export const COMPARISON_TRACK_COLORS: readonly string[] = [
  "#38bdf8", // sky cyan
  "#f59e0b", // amber
  "#a855f7", // violet
  "#10b981", // emerald
  "#f43f5e", // rose
  "#eab308", // yellow
] as const;

export interface MultiVesselSlotMeta {
  readonly id: string;
  readonly datasetId: string;
  readonly label: string;
  readonly color: string;
  readonly isGhost: boolean;
  readonly active?: boolean;
}

export interface MultiVesselSlot {
  readonly slotIndex: number;
  readonly id: string;
  readonly datasetId: string;
  readonly label: string;
  readonly color: string;
  readonly isGhost: boolean;
  readonly active: boolean;
  readonly pose: Readonly<VesselPoseSnapshot>;
}

interface MutableMultiVesselSlot {
  readonly slotIndex: number;
  id: string;
  datasetId: string;
  label: string;
  color: string;
  isGhost: boolean;
  active: boolean;
  readonly pose: MutableVesselPoseSnapshot;
}

function isFullVesselPose(
  source: CanonicalTelemetryFrame | VesselPoseSnapshot,
): source is VesselPoseSnapshot {
  return "vesselId" in source;
}

/**
 * Zero-allocation fixed-capacity multi-vessel pose channel for up to 6 ghost/comparison boats.
 * Written at 60fps inside ReplayDriver / PhysicsWorld `useFrame`, read by GhostSailboat & 2D Chart.
 */
export class MultiVesselChannel {
  private readonly slots: MutableMultiVesselSlot[];
  private rev = 0;

  constructor(readonly capacity = MAX_COMPARISON_VESSELS) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_COMPARISON_VESSELS) {
      throw new RangeError(`Expected an integer capacity between 1 and ${MAX_COMPARISON_VESSELS}`);
    }
    this.slots = Array.from({ length: capacity }, (_, slotIndex) => ({
      slotIndex,
      id: "",
      datasetId: "",
      label: "",
      color: COMPARISON_TRACK_COLORS[slotIndex % COMPARISON_TRACK_COLORS.length]!,
      isGhost: false,
      active: false,
      pose: createNeutralVesselPoseSnapshot({
        color: COMPARISON_TRACK_COLORS[slotIndex % COMPARISON_TRACK_COLORS.length]!,
      }),
    }));
  }

  get revision(): number {
    return this.rev;
  }

  /** Alias matching TelemetryChannel.version. */
  get version(): number {
    return this.rev;
  }

  setSlotMeta(slotIndex: number, meta: MultiVesselSlotMeta): boolean {
    const slot = this.slots[slotIndex];
    if (!slot) return false;
    slot.id = meta.id;
    slot.datasetId = meta.datasetId;
    slot.label = meta.label;
    slot.color = meta.color;
    slot.isGhost = meta.isGhost;
    slot.active = meta.active ?? true;

    slot.pose.vesselId = meta.id;
    slot.pose.label = meta.label;
    slot.pose.color = meta.color;
    slot.pose.active = slot.active;
    this.rev++;
    return true;
  }

  /** Copies pose & rig kinematics into the pre-allocated slot in place (zero heap allocations). */
  updateSlotPose(slotIndex: number, source: CanonicalTelemetryFrame | VesselPoseSnapshot): boolean {
    const slot = this.slots[slotIndex];
    if (!slot) return false;
    const pose = slot.pose;
    pose.timestampSec = source.timestampSec;
    pose.x = source.x;
    pose.y = source.y;
    pose.z = source.z;
    pose.headingRad = source.headingRad;
    pose.pitchRad = source.pitchRad;
    pose.rollRad = source.rollRad;
    pose.sogMps = source.sogMps;
    pose.mainSailAngleRad = source.mainSailAngleRad;
    pose.jibSailAngleRad = source.jibSailAngleRad;
    pose.rudderAngleRad = source.rudderAngleRad;
    pose.apparentWindAngleRad = source.apparentWindAngleRad;
    pose.apparentWindSpeedMps = source.apparentWindSpeedMps;
    if (isFullVesselPose(source)) {
      pose.active = source.active;
      slot.active = source.active;
    } else {
      pose.active = true;
      slot.active = true;
    }
    this.rev++;
    return true;
  }

  clearSlot(slotIndex: number): void {
    const slot = this.slots[slotIndex];
    if (!slot) return;
    slot.id = "";
    slot.datasetId = "";
    slot.label = "";
    slot.isGhost = false;
    slot.active = false;
    const pose = slot.pose;
    pose.vesselId = "";
    pose.label = "";
    pose.active = false;
    pose.timestampSec = 0;
    pose.x = 0;
    pose.y = 0;
    pose.z = 0;
    pose.headingRad = 0;
    pose.pitchRad = 0;
    pose.rollRad = 0;
    pose.sogMps = 0;
    pose.mainSailAngleRad = 0;
    pose.jibSailAngleRad = 0;
    pose.rudderAngleRad = 0;
    pose.apparentWindAngleRad = 0;
    pose.apparentWindSpeedMps = 0;
    this.rev++;
  }

  clearAll(): void {
    let hadActive = false;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (slot.active || slot.id !== "" || slot.datasetId !== "") {
        hadActive = true;
        this.clearSlot(i);
      }
    }
    if (!hadActive) this.rev++;
  }

  /** Borrowed read-only view of one slot, or null if out of range. */
  getSlot(slotIndex: number): Readonly<MultiVesselSlot> | null {
    return this.slots[slotIndex] ?? null;
  }

  getActiveCount(): number {
    let count = 0;
    for (let i = 0; i < this.slots.length; i++) {
      if (this.slots[i]!.active) count++;
    }
    return count;
  }

  forEachActive(visitor: (slot: Readonly<MultiVesselSlot>) => void): void {
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      if (slot.active) visitor(slot);
    }
  }
}

export function createMultiVesselChannel(capacity?: number): MultiVesselChannel {
  return new MultiVesselChannel(capacity);
}

export const multiVesselChannel = createMultiVesselChannel();
