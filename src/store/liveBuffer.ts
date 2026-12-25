import {
  TELEMETRY_FIELD_KEYS,
  copyTelemetryFrame,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type MutableTelemetryFrame,
} from "@/contracts";

export const DEFAULT_LIVE_BUFFER_CAPACITY = 32;
export const DEFAULT_MAX_EXTRAPOLATION_SEC = 1.5;

const TAU = Math.PI * 2;

function norm2Pi(rad: number): number {
  const r = rad % TAU;
  const a = r < 0 ? r + TAU : r;
  return a === TAU || a === 0 ? 0 : a;
}

function normPi(rad: number): number {
  const a = rad % TAU;
  if (a > Math.PI) return a - TAU;
  if (a < -Math.PI) return a + TAU;
  return a === 0 ? 0 : a;
}

function angleDelta(fromRad: number, toRad: number): number {
  return normPi(toRad - fromRad);
}

export interface LiveBufferEntry {
  readonly frame: CanonicalTelemetryFrame;
  /** Monotonic sample clock in seconds used for jitter-buffer playback alignment. */
  readonly receivedAtSec: number;
}

interface MutableLiveSlot {
  readonly frame: MutableTelemetryFrame;
  receivedAtSec: number;
}

/** Pre-allocated pair target for zero-allocation queries inside `useFrame`. */
export interface LiveBufferPair {
  before: LiveBufferEntry | null;
  after: LiveBufferEntry | null;
  /** Previous sample before `latest` when extrapolating, for optional rate estimation. */
  previous: LiveBufferEntry | null;
  alpha: number;
  extrapolateSec: number;
}

export function createLiveBufferPair(): LiveBufferPair {
  return {
    before: null,
    after: null,
    previous: null,
    alpha: 0,
    extrapolateSec: 0,
  };
}

/**
 * Zero-allocation fixed-capacity ring buffer for live telemetry packet interpolation.
 * Accepts 1-20 Hz incoming stream frames and serves smooth 60fps interpolated poses
 * with bounded dead-reckoning extrapolation during packet jitter.
 */
export class LiveBuffer {
  private readonly slots: MutableLiveSlot[];
  private writeIndex = 0;
  private itemCount = 0;
  private rev = 0;
  private readonly scratchPair: LiveBufferPair = createLiveBufferPair();

  constructor(readonly capacity = DEFAULT_LIVE_BUFFER_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity < 2) {
      throw new RangeError("Expected an integer live buffer capacity >= 2");
    }
    this.slots = Array.from({ length: capacity }, () => ({
      frame: createNeutralTelemetryFrame(),
      receivedAtSec: 0,
    }));
  }

  get count(): number {
    return this.itemCount;
  }

  /** Alias matching TelemetryChannel.size. */
  get size(): number {
    return this.itemCount;
  }

  get revision(): number {
    return this.rev;
  }

  /** Alias matching TelemetryChannel.version. */
  get version(): number {
    return this.rev;
  }

  /**
   * Appends a frame in place (zero allocation).
   * Strictly regressive `receivedAtSec` packets are dropped to keep the timeline monotonic.
   */
  push(frame: CanonicalTelemetryFrame, receivedAtSec = frame.timestampSec): boolean {
    if (!Number.isFinite(receivedAtSec)) return false;
    if (this.itemCount > 0) {
      const latest = this.slotAt(this.itemCount - 1);
      if (receivedAtSec < latest.receivedAtSec) return false;
      // Overwrite in place if duplicate exact receive timestamp arrives.
      if (receivedAtSec === latest.receivedAtSec) {
        copyTelemetryFrame(latest.frame, frame);
        this.rev++;
        return true;
      }
    }
    const slot = this.slots[this.writeIndex]!;
    copyTelemetryFrame(slot.frame, frame);
    slot.receivedAtSec = receivedAtSec;
    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    if (this.itemCount < this.capacity) this.itemCount++;
    this.rev++;
    return true;
  }

  /** Borrowed view of the newest buffered sample, or null if empty. */
  getLatest(): Readonly<LiveBufferEntry> | null {
    if (this.itemCount === 0) return null;
    return this.slotAt(this.itemCount - 1);
  }

  /** Borrowed view of the oldest buffered sample, or null if empty. */
  getOldest(): Readonly<LiveBufferEntry> | null {
    if (this.itemCount === 0) return null;
    return this.slotAt(0);
  }

  /**
   * Locates the surrounding buffered samples for `playTimeSec` into `out` (zero alloc).
   * Returns `false` when the buffer is empty.
   */
  getSurroundingPair(playTimeSec: number, out: LiveBufferPair): boolean {
    const n = this.itemCount;
    if (n === 0) {
      out.before = null;
      out.after = null;
      out.previous = null;
      out.alpha = 0;
      out.extrapolateSec = 0;
      return false;
    }

    const oldest = this.slotAt(0);
    if (n === 1 || playTimeSec <= oldest.receivedAtSec) {
      out.before = oldest;
      out.after = oldest;
      out.previous = null;
      out.alpha = 0;
      out.extrapolateSec = Math.max(0, playTimeSec - oldest.receivedAtSec);
      return true;
    }

    const latest = this.slotAt(n - 1);
    if (playTimeSec >= latest.receivedAtSec) {
      out.before = latest;
      out.after = latest;
      out.previous = this.slotAt(n - 2);
      out.alpha = 1;
      out.extrapolateSec = playTimeSec - latest.receivedAtSec;
      return true;
    }

    // Binary search on monotonic ordered slots [0, n - 1].
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.slotAt(mid).receivedAtSec <= playTimeSec) lo = mid;
      else hi = mid;
    }
    const before = this.slotAt(lo);
    const after = this.slotAt(hi);
    const span = after.receivedAtSec - before.receivedAtSec;
    out.before = before;
    out.after = after;
    out.previous = lo > 0 ? this.slotAt(lo - 1) : null;
    out.alpha = span > 0 ? (playTimeSec - before.receivedAtSec) / span : 0;
    out.extrapolateSec = 0;
    return true;
  }

  /**
   * Interpolates (or boundedly dead-reckons) the live frame at `playTimeSec` directly into `out`.
   * Zero per-call allocations; returns `false` when the buffer is empty.
   */
  sampleInterpolated(
    playTimeSec: number,
    out: MutableTelemetryFrame,
    maxExtrapolationSec = DEFAULT_MAX_EXTRAPOLATION_SEC,
  ): boolean {
    const pair = this.scratchPair;
    if (
      !this.getSurroundingPair(playTimeSec, pair) ||
      pair.before === null ||
      pair.after === null
    ) {
      return false;
    }

    const a = pair.before.frame;
    const b = pair.after.frame;

    if (pair.extrapolateSec > 0) {
      copyTelemetryFrame(out, b);
      const dt = Math.min(Math.max(0, maxExtrapolationSec), pair.extrapolateSec);
      out.timestampSec = b.timestampSec + dt;
      out.x = b.x + b.vx * dt;
      out.z = b.z + b.vz * dt;
      if (pair.previous !== null) {
        const prevSpan = pair.after.receivedAtSec - pair.previous.receivedAtSec;
        if (prevSpan > 1e-3 && prevSpan <= 5) {
          const yawRate = angleDelta(pair.previous.frame.headingRad, b.headingRad) / prevSpan;
          // Damp extrapolated turn rate slightly so brief packet drops stay smooth.
          const clampedRate = Math.max(-0.6, Math.min(0.6, yawRate));
          out.headingRad = norm2Pi(b.headingRad + clampedRate * dt * 0.65);
        }
      }
      return true;
    }

    const alpha = pair.alpha;
    if (a === b || alpha <= 0) {
      copyTelemetryFrame(out, a);
      return true;
    }
    if (alpha >= 1) {
      copyTelemetryFrame(out, b);
      return true;
    }

    for (let i = 0; i < TELEMETRY_FIELD_KEYS.length; i++) {
      const key = TELEMETRY_FIELD_KEYS[i]!;
      switch (key) {
        case "headingRad":
        case "cogRad":
        case "trueWindDirRad":
          out[key] = norm2Pi(a[key] + angleDelta(a[key], b[key]) * alpha);
          break;
        case "apparentWindAngleRad":
          out[key] = normPi(a[key] + angleDelta(a[key], b[key]) * alpha);
          break;
        default:
          out[key] = a[key] + (b[key] - a[key]) * alpha;
      }
    }
    return true;
  }

  clear(): void {
    this.writeIndex = 0;
    this.itemCount = 0;
    this.rev++;
  }

  private slotAt(logicalIndex: number): MutableLiveSlot {
    const start = this.itemCount === this.capacity ? this.writeIndex : 0;
    return this.slots[(start + logicalIndex) % this.capacity]!;
  }
}

export function createLiveBuffer(capacity?: number): LiveBuffer {
  return new LiveBuffer(capacity);
}

export const liveBuffer = createLiveBuffer();
