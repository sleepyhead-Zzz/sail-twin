import {
  copyTelemetryFrame,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type MutableTelemetryFrame,
} from "@/contracts";

const NEUTRAL_FRAME = createNeutralTelemetryFrame();

class RingBuffer {
  private readonly slots: MutableTelemetryFrame[];
  private next = 0;
  size = 0;

  constructor(readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1)
      throw new RangeError("Expected a positive integer capacity");
    this.slots = Array.from({ length: capacity }, () => createNeutralTelemetryFrame());
  }

  push(frame: CanonicalTelemetryFrame): void {
    copyTelemetryFrame(this.slots[this.next]!, frame);
    this.next = (this.next + 1) % this.capacity;
    if (this.size < this.capacity) this.size++;
  }

  forEach(visitor: (frame: CanonicalTelemetryFrame) => void): void {
    const start = this.size === this.capacity ? this.next : 0;
    for (let i = 0; i < this.size; i++) {
      visitor(this.slots[(start + i) % this.capacity]!);
    }
  }

  reset(): void {
    this.next = 0;
    this.size = 0;
  }
}

export class TelemetryChannel {
  private readonly liveFrame: MutableTelemetryFrame = createNeutralTelemetryFrame();
  private readonly history: RingBuffer;
  private revision = 0;

  constructor(capacity = 600) {
    this.history = new RingBuffer(capacity);
  }

  get version(): number {
    return this.revision;
  }
  get size(): number {
    return this.history.size;
  }
  get capacity(): number {
    return this.history.capacity;
  }

  publishFrame(source: CanonicalTelemetryFrame): void {
    copyTelemetryFrame(this.liveFrame, source);
    this.history.push(this.liveFrame);
    this.revision++;
  }

  /** Borrowed view. Copy at the consumption boundary to retain a snapshot. */
  getLiveFrame(): Readonly<CanonicalTelemetryFrame> {
    return this.liveFrame;
  }

  /** Oldest first. Slots are reused on subsequent writes. */
  forEachHistory(visitor: (frame: CanonicalTelemetryFrame) => void): void {
    this.history.forEach(visitor);
  }

  reset(): void {
    copyTelemetryFrame(this.liveFrame, NEUTRAL_FRAME);
    this.history.reset();
    this.revision++;
  }
}

export function createTelemetryChannel(capacity?: number): TelemetryChannel {
  return new TelemetryChannel(capacity);
}

export const telemetryChannel = createTelemetryChannel();
