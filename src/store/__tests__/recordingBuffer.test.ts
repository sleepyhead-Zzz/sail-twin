import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { createNeutralTelemetryFrame, type CanonicalTelemetryFrame } from "@/contracts";
import {
  createRecordingBuffer,
  createTelemetryChannel,
  recordingBuffer,
  useAppStore,
  type RecordingBuffer,
} from "@/store";

describe("recordingBuffer", () => {
  it("keeps factory recordings independent of the store singleton", () => {
    const buffer = createRecordingBuffer();
    expectTypeOf(buffer).toEqualTypeOf<RecordingBuffer>();
    buffer.start();
    expect(buffer.recordFrame(createNeutralTelemetryFrame())).toBe(true);
    expect(recordingBuffer.isRecording()).toBe(false);
    expect(recordingBuffer.getCount()).toBe(0);
  });

  it("records only while active and measures elapsed time between accepted frames", () => {
    const buffer = createRecordingBuffer();
    const first = createNeutralTelemetryFrame({ timestampSec: 12 });
    const last = createNeutralTelemetryFrame({ timestampSec: 13.25 });
    expect(buffer.isRecording()).toBe(false);
    expect(buffer.recordFrame(first)).toBe(false);
    expect(buffer.getCount()).toBe(0);
    expect(buffer.getDurationSec()).toBe(0);

    buffer.start();
    expect(buffer.isRecording()).toBe(true);
    expect(buffer.recordFrame(first)).toBe(true);
    expect(buffer.getDurationSec()).toBe(0);
    expect(buffer.recordFrame(last)).toBe(true);
    expect(buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 13.299 }))).toBe(false);
    expect(buffer.getDurationSec()).toBe(1.25);

    const frames = buffer.stop();
    expectTypeOf(frames).toEqualTypeOf<readonly CanonicalTelemetryFrame[]>();
    expect(frames).toEqual([first, last]);
    expect(buffer.isRecording()).toBe(false);
    expect(buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 14 }))).toBe(false);
    expect(buffer.getFrames()).toEqual([first, last]);
    expect(buffer.getCount()).toBe(2);
    expect(buffer.getDurationSec()).toBe(1.25);

    buffer.clear();
    expect(buffer.isRecording()).toBe(false);
    expect(buffer.getFrames()).toEqual([]);
    expect(buffer.getCount()).toBe(0);
    expect(buffer.getDurationSec()).toBe(0);
    expect(frames).toEqual([first, last]);
  });

  it("clears an active recording and stops accepting frames", () => {
    const buffer = createRecordingBuffer();
    buffer.start();
    buffer.recordFrame(createNeutralTelemetryFrame());
    buffer.clear();
    expect(buffer.isRecording()).toBe(false);
    expect(buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1 }))).toBe(false);
    expect(buffer.getCount()).toBe(0);
  });

  it("starts a fresh recording even when the simulation clock has reset", () => {
    const buffer = createRecordingBuffer();
    buffer.start();
    buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 10 }));
    buffer.stop();
    buffer.start();
    expect(buffer.getCount()).toBe(0);
    const first = createNeutralTelemetryFrame();
    expect(buffer.recordFrame(first)).toBe(true);
    expect(buffer.stop()).toEqual([first]);
  });

  it("samples every third 60 Hz tick at the default 0.05 s interval despite rounding", () => {
    const buffer = createRecordingBuffer();
    const frame = createNeutralTelemetryFrame();
    buffer.start();
    for (let tick = 0; tick <= 60; tick++) {
      expect(buffer.recordFrame(frame)).toBe(tick % 3 === 0);
      frame.timestampSec += 1 / 60;
    }
    expect(buffer.getCount()).toBe(21);
    expect(buffer.getDurationSec()).toBeCloseTo(1, 12);
    buffer.getFrames().forEach((sample, index) => {
      expect(sample.timestampSec).toBeCloseTo(index * 0.05, 12);
    });
  });

  it("retains independent snapshots when the telemetry channel overwrites its live frame", () => {
    const channel = createTelemetryChannel(1);
    const live = channel.getLiveFrame();
    const first = createNeutralTelemetryFrame({ timestampSec: 1, x: 4, headingRad: 0.5 });
    const second = createNeutralTelemetryFrame({ timestampSec: 2, x: 9, headingRad: -0.3 });
    const buffer = createRecordingBuffer();
    buffer.start();
    channel.publishFrame(first);
    expect(buffer.recordFrame(live)).toBe(true);
    const snapshot = buffer.getFrames();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot[0])).toBe(true);
    channel.publishFrame(second);
    expect(buffer.recordFrame(live)).toBe(true);
    channel.reset();
    expect(snapshot).toEqual([first]);
    const frames = buffer.stop();
    expect(Object.isFrozen(frames)).toBe(true);
    expect(frames.every(Object.isFrozen)).toBe(true);
    expect(frames).toEqual([first, second]);
  });

  it("retains the first 12,000 frames and rejects overflow by default", () => {
    const buffer = createRecordingBuffer();
    const frame = createNeutralTelemetryFrame();
    buffer.start();
    for (let i = 0; i < 12_000; i++) {
      frame.timestampSec = i / 20;
      buffer.recordFrame(frame);
    }
    expect(buffer.getCount()).toBe(12_000);
    expect(buffer.isRecording()).toBe(false);
    frame.timestampSec = 600;
    expect(buffer.recordFrame(frame)).toBe(false);
    const frames = buffer.stop();
    expect(frames).toHaveLength(12_000);
    expect(frames[0]?.timestampSec).toBe(0);
    expect(frames.at(-1)?.timestampSec).toBe(11_999 / 20);
  });

  it("honors custom spacing and capacity without counting rejected samples", () => {
    const buffer = createRecordingBuffer({ minIntervalSec: 0.25, maxFrames: 2 });
    buffer.start();
    const accepted = [0, 0.249, 0.25, 0.5].map((timestampSec) =>
      buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec })),
    );
    expect(accepted).toEqual([true, false, true, false]);
    expect(buffer.isRecording()).toBe(false);
    expect(buffer.getCount()).toBe(2);
    expect(buffer.getDurationSec()).toBe(0.25);
  });

  it("keeps timestamps strictly increasing even with sampling disabled", () => {
    const buffer = createRecordingBuffer({ minIntervalSec: 0 });
    buffer.start();
    const accepted = [1, 1, 0.9, 1.001].map((timestampSec) =>
      buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec })),
    );
    expect(accepted).toEqual([true, false, false, true]);
  });

  it("rejects invalid limits including capacities above the hard maximum", () => {
    for (const maxFrames of [0, 1.5, 12_001]) {
      expect(() => createRecordingBuffer({ maxFrames })).toThrow(RangeError);
    }
    for (const minIntervalSec of [-1, NaN, Infinity]) {
      expect(() => createRecordingBuffer({ minIntervalSec })).toThrow(RangeError);
    }
  });

  it("exposes capacityReached, statusRevision, and asynchronous onAutoStop notification at maxFrames", async () => {
    const buffer = createRecordingBuffer({ minIntervalSec: 0, maxFrames: 3 });
    expect(buffer.getMaxFrames()).toBe(3);
    expect(buffer.isCapacityReached()).toBe(false);
    const rev0 = buffer.getStatusRevision();

    const listener = vi.fn();
    const unsubscribe = buffer.onAutoStop(listener);

    buffer.start();
    const revStart = buffer.getStatusRevision();
    expect(revStart).toBeGreaterThan(rev0);
    expect(buffer.isCapacityReached()).toBe(false);

    buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0 }));
    buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1 }));
    expect(buffer.isCapacityReached()).toBe(false);
    expect(buffer.getStatusRevision()).toBe(revStart);

    // Third frame hits capacity: stops synchronously without invoking listeners synchronously inside useFrame.
    buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 2 }));
    expect(buffer.isRecording()).toBe(false);
    expect(buffer.isCapacityReached()).toBe(true);
    expect(buffer.getStatusRevision()).toBeGreaterThan(revStart);
    expect(listener).not.toHaveBeenCalled();

    // Microtask delivers auto-stop notification cleanly outside the frame call stack.
    await Promise.resolve();
    expect(listener).toHaveBeenCalledOnce();

    // Restarting resets capacityReached and skips stale notifications if restarted immediately.
    unsubscribe();
    const listener2 = vi.fn();
    buffer.onAutoStop(listener2);
    buffer.start();
    expect(buffer.isCapacityReached()).toBe(false);
    buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 0 }));
    buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 1 }));
    buffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 2 }));
    buffer.start(); // restarted before microtask flushes
    await Promise.resolve();
    expect(listener2).not.toHaveBeenCalled();
  });
});

describe("requestSimReset", () => {
  afterEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true);
    recordingBuffer.clear();
  });

  it("stops an active recording before the simulation clock restarts", () => {
    const { setRecording, requestSimReset, simResetVersion } = useAppStore.getState();
    const beforeReset = createNeutralTelemetryFrame({ timestampSec: 10, x: 50 });
    recordingBuffer.start();
    setRecording(true);
    recordingBuffer.recordFrame(beforeReset);
    requestSimReset();

    expect(recordingBuffer.isRecording()).toBe(false);
    expect(useAppStore.getState()).toMatchObject({
      isRecording: false,
      simResetVersion: simResetVersion + 1,
    });
    expect(recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 11 }))).toBe(
      false,
    );
    expect(recordingBuffer.getFrames()).toEqual([beforeReset]);
  });
});
