import {
  copyCollisionEvent,
  createEmptyCollisionEvent,
  type CollisionEvent,
  type CollisionKind,
  type MutableCollisionEvent,
} from "@/contracts";

export const DEFAULT_COLLISION_CAPACITY = 64;

/**
 * Zero-allocation fixed-capacity ring buffer for physics collision events.
 * Safe to write inside useFrame / Rapier callbacks and poll at 10-15Hz from UI/audio.
 */
export class CollisionChannel {
  private readonly slots: MutableCollisionEvent[];
  private writeIndex = 0;
  private count = 0;
  private unread = 0;
  private pushedTotal = 0;
  private rev = 0;

  constructor(readonly capacity = DEFAULT_COLLISION_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError("Expected a positive integer collision channel capacity");
    }
    this.slots = Array.from({ length: capacity }, () => createEmptyCollisionEvent());
  }

  get revision(): number {
    return this.rev;
  }

  /** Alias matching TelemetryChannel.version for uniform polling helpers. */
  get version(): number {
    return this.rev;
  }

  get size(): number {
    return this.count;
  }

  get unreadCount(): number {
    return this.unread;
  }

  get totalCount(): number {
    return this.pushedTotal;
  }

  push(event: CollisionEvent): void {
    const slot = this.slots[this.writeIndex]!;
    copyCollisionEvent(slot, event);
    this.advance();
  }

  /** Allocation-free push directly from scalar fields inside physics callbacks. */
  pushFields(
    kind: CollisionKind,
    targetId: string,
    impactSpeedMps: number,
    timestampSec: number,
    worldX: number,
    worldZ: number,
  ): void {
    const slot = this.slots[this.writeIndex]!;
    slot.kind = kind;
    slot.targetId = targetId;
    slot.impactSpeedMps = impactSpeedMps;
    slot.timestampSec = timestampSec;
    slot.worldX = worldX;
    slot.worldZ = worldZ;
    this.advance();
  }

  /** Borrowed view of the most recent collision, or null when empty. */
  getLatest(): Readonly<CollisionEvent> | null {
    if (this.count === 0) return null;
    const latestIndex = (this.writeIndex - 1 + this.capacity) % this.capacity;
    return this.slots[latestIndex]!;
  }

  /** Visits all retained events oldest-first without consuming unread state or allocating. */
  peek(visitor: (event: Readonly<CollisionEvent>) => void): void {
    const start = this.count === this.capacity ? this.writeIndex : 0;
    for (let i = 0; i < this.count; i++) {
      visitor(this.slots[(start + i) % this.capacity]!);
    }
  }

  /**
   * Visits all unread events oldest-first and marks them consumed.
   * Returns the number of events drained.
   */
  drain(visitor: (event: Readonly<CollisionEvent>) => void): number {
    const toDrain = this.unread;
    if (toDrain === 0) return 0;
    const start = (this.writeIndex - toDrain + this.capacity) % this.capacity;
    for (let i = 0; i < toDrain; i++) {
      visitor(this.slots[(start + i) % this.capacity]!);
    }
    this.unread = 0;
    return toDrain;
  }

  reset(): void {
    this.writeIndex = 0;
    this.count = 0;
    this.unread = 0;
    this.pushedTotal = 0;
    this.rev++;
  }

  private advance(): void {
    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
    if (this.unread < this.capacity) this.unread++;
    this.pushedTotal++;
    this.rev++;
  }
}

export function createCollisionChannel(capacity?: number): CollisionChannel {
  return new CollisionChannel(capacity);
}

export const collisionChannel = createCollisionChannel();
