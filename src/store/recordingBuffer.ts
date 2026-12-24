import type { CanonicalTelemetryFrame } from "@/contracts";

const MAX_FRAMES = 12_000;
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
  isRecording(): boolean;
  getDurationSec(): number;
}

export function createRecordingBuffer({
  minIntervalSec = 0.05,
  maxFrames = MAX_FRAMES,
}: RecordingBufferOptions = {}): RecordingBuffer {
  if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > MAX_FRAMES)
    throw new RangeError(`Expected an integer capacity between 1 and ${MAX_FRAMES}`);
  if (!Number.isFinite(minIntervalSec) || minIntervalSec < 0)
    throw new RangeError("Expected a finite nonnegative sampling interval");

  const frames: CanonicalTelemetryFrame[] = [];
  let active = false;

  function getFrames(): readonly CanonicalTelemetryFrame[] {
    return Object.freeze(frames.slice());
  }

  return {
    start(): void {
      frames.length = 0;
      active = true;
    },
    recordFrame(frame: CanonicalTelemetryFrame): boolean {
      if (!active) return false;
      const last = frames.at(-1);
      if (last) {
        const elapsed = frame.timestampSec - last.timestampSec;
        if (elapsed <= 0 || elapsed + TIMESTAMP_EPSILON_SEC < minIntervalSec) return false;
      }
      frames.push(Object.freeze({ ...frame }));
      if (frames.length === maxFrames) active = false;
      return true;
    },
    stop(): readonly CanonicalTelemetryFrame[] {
      active = false;
      return getFrames();
    },
    clear(): void {
      frames.length = 0;
      active = false;
    },
    getFrames,
    getCount: () => frames.length,
    isRecording: () => active,
    getDurationSec(): number {
      return frames.length < 2 ? 0 : frames.at(-1)!.timestampSec - frames[0]!.timestampSec;
    },
  };
}

export const recordingBuffer = createRecordingBuffer();
