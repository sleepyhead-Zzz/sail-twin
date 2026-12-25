import type { CanonicalTelemetryFrame } from "@/contracts";

export const RECORDING_MAX_FRAMES = 12_000;
// Repeated 1/60 s steps can land just short of the sampling boundary.
const TIMESTAMP_EPSILON_SEC = 1e-9;

export interface RecordingBufferOptions {
  readonly minIntervalSec?: number;
  readonly maxFrames?: number;
}

export interface RecordingBuffer {
  start(): void;
  recordFrame(frame: CanonicalTelemetryFrame): boolean;
  stop(): readonly CanonicalTelemetryFrame[];
  clear(): void;
  getFrames(): readonly CanonicalTelemetryFrame[];
  getCount(): number;
  getMaxFrames(): number;
  isRecording(): boolean;
  /** True after recording auto-stopped because it reached maxFrames; cleared on start/clear. */
  isCapacityReached(): boolean;
  /** Monotonic revision incremented on start, stop, clear, and capacity auto-stop. */
  getStatusRevision(): number;
  /**
   * Registers a callback invoked asynchronously (microtask, never synchronously inside useFrame)
   * when recording auto-stops at maxFrames. Returns an unsubscribe function.
   */
  onAutoStop(listener: () => void): () => void;
  getDurationSec(): number;
}

export function createRecordingBuffer({
  minIntervalSec = 0.05,
  maxFrames = RECORDING_MAX_FRAMES,
}: RecordingBufferOptions = {}): RecordingBuffer {
  if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > RECORDING_MAX_FRAMES)
    throw new RangeError(`Expected an integer capacity between 1 and ${RECORDING_MAX_FRAMES}`);
  if (!Number.isFinite(minIntervalSec) || minIntervalSec < 0)
    throw new RangeError("Expected a finite nonnegative sampling interval");

  const frames: CanonicalTelemetryFrame[] = [];
  const autoStopListeners = new Set<() => void>();
  let active = false;
  let capacityReached = false;
  let statusRevision = 0;

  function getFrames(): readonly CanonicalTelemetryFrame[] {
    return Object.freeze(frames.slice());
  }

  function notifyAutoStop(): void {
    if (autoStopListeners.size === 0) return;
    const expectedRevision = statusRevision;
    queueMicrotask(() => {
      if (!capacityReached || statusRevision !== expectedRevision) return;
      for (const listener of autoStopListeners) listener();
    });
  }

  return {
    start(): void {
      frames.length = 0;
      active = true;
      capacityReached = false;
      statusRevision++;
    },
    recordFrame(frame: CanonicalTelemetryFrame): boolean {
      if (!active) return false;
      const last = frames.at(-1);
      if (last) {
        const elapsed = frame.timestampSec - last.timestampSec;
        if (elapsed <= 0 || elapsed + TIMESTAMP_EPSILON_SEC < minIntervalSec) return false;
      }
      frames.push(Object.freeze({ ...frame }));
      if (frames.length === maxFrames) {
        active = false;
        capacityReached = true;
        statusRevision++;
        notifyAutoStop();
      }
      return true;
    },
    stop(): readonly CanonicalTelemetryFrame[] {
      if (active) {
        active = false;
        statusRevision++;
      }
      return getFrames();
    },
    clear(): void {
      frames.length = 0;
      active = false;
      capacityReached = false;
      statusRevision++;
    },
    getFrames,
    getCount: () => frames.length,
    getMaxFrames: () => maxFrames,
    isRecording: () => active,
    isCapacityReached: () => capacityReached,
    getStatusRevision: () => statusRevision,
    onAutoStop(listener: () => void): () => void {
      autoStopListeners.add(listener);
      return () => {
        autoStopListeners.delete(listener);
      };
    },
    getDurationSec(): number {
      return frames.length < 2 ? 0 : frames.at(-1)!.timestampSec - frames[0]!.timestampSec;
    },
  };
}

export const recordingBuffer = createRecordingBuffer();
