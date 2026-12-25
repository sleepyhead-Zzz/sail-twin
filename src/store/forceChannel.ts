import {
  createEmptyForceBreakdown,
  type ForceBreakdownSnapshot,
  type MutableForceBreakdownSnapshot,
  type MutableVec3,
  type Vec3,
} from "@/contracts";

function writeVec3(target: MutableVec3, source: Vec3): void {
  target.x = Number.isFinite(source.x) ? source.x : 0;
  target.y = Number.isFinite(source.y) ? source.y : 0;
  target.z = Number.isFinite(source.z) ? source.z : 0;
}

function zeroVec3(target: MutableVec3): void {
  target.x = 0;
  target.y = 0;
  target.z = 0;
}

/**
 * Zero-allocation real-time force breakdown channel for 3D AR force vector rendering.
 * Written at 60fps from PhysicsWorld / ReplayDriver and read inside useFrame without React re-renders.
 */
export class ForceChannel {
  private readonly snapshot: MutableForceBreakdownSnapshot = createEmptyForceBreakdown();
  private rev = 0;

  get revision(): number {
    return this.rev;
  }

  /** Alias matching TelemetryChannel.version for uniform polling helpers. */
  get version(): number {
    return this.rev;
  }

  /** Borrowed read-only view of the live force breakdown. Do not retain across frames. */
  get live(): Readonly<ForceBreakdownSnapshot> {
    return this.snapshot;
  }

  getLiveSnapshot(): Readonly<ForceBreakdownSnapshot> {
    return this.snapshot;
  }

  publish(
    sailDrive: Vec3,
    sailSide: Vec3,
    keelSide: Vec3,
    apparentWind: Vec3,
    active = true,
  ): void {
    writeVec3(this.snapshot.sailDriveWorld, sailDrive);
    writeVec3(this.snapshot.sailSideWorld, sailSide);
    writeVec3(this.snapshot.keelSideWorld, keelSide);
    writeVec3(this.snapshot.apparentWindWorld, apparentWind);
    this.snapshot.active = active;
    this.rev++;
  }

  publishSnapshot(source: ForceBreakdownSnapshot): void {
    this.publish(
      source.sailDriveWorld,
      source.sailSideWorld,
      source.keelSideWorld,
      source.apparentWindWorld,
      source.active,
    );
  }

  clear(): void {
    zeroVec3(this.snapshot.sailDriveWorld);
    zeroVec3(this.snapshot.sailSideWorld);
    zeroVec3(this.snapshot.keelSideWorld);
    zeroVec3(this.snapshot.apparentWindWorld);
    this.snapshot.active = false;
    this.rev++;
  }
}

export function createForceChannel(): ForceChannel {
  return new ForceChannel();
}

export const forceChannel = createForceChannel();
