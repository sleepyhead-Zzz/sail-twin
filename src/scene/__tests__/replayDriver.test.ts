import { describe, expect, it } from "vitest";
import {
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type PlaybackState,
  type TelemetryDataset,
} from "@/contracts";
import { MAX_STEP_SEC, createReplayClockState, stepReplayClock } from "../drivers/ReplayDriver";

const DURATION_SEC = 60;

function createDataset(id: string): TelemetryDataset {
  return {
    meta: {
      id,
      name: id,
      source: "builtin",
      durationSec: DURATION_SEC,
      frameCount: 1,
      originGeo: { latDeg: 0, lonDeg: 0 },
    },
    frames: [createNeutralTelemetryFrame()],
    fieldProvenance: createDefaultFieldProvenance(),
  };
}

const dataset = createDataset("a");

function playbackAt(timeSec: number, patch: Partial<PlaybackState> = {}): PlaybackState {
  return { timeSec, durationSec: DURATION_SEC, isPlaying: true, speed: 1, ...patch };
}

/** A clock already synced to the given playback state. */
function syncedClock(playback: PlaybackState) {
  const clock = createReplayClockState();
  stepReplayClock(clock, dataset, playback, 0);
  return clock;
}

describe("stepReplayClock", () => {
  it.each([0.5, 1, 2, 4] as const)("advances at %sx speed", (speed) => {
    const playback = playbackAt(10, { speed });
    const clock = syncedClock(playback);
    for (let i = 0; i < 50; i++) {
      stepReplayClock(clock, dataset, playback, 0.02);
      expect(clock.shouldPublish).toBe(true);
    }
    expect(clock.localTimeSec).toBeCloseTo(10 + speed, 9);
  });

  it("clamps tab-switch and negative deltas before applying speed", () => {
    const playback = playbackAt(10, { speed: 4 });
    const clock = syncedClock(playback);
    stepReplayClock(clock, dataset, playback, 5);
    expect(clock.localTimeSec).toBeCloseTo(10 + MAX_STEP_SEC * 4, 9);

    const before = clock.localTimeSec;
    stepReplayClock(clock, dataset, playback, -1);
    expect(clock.localTimeSec).toBe(before);
  });

  it("carries the overshoot across the end of the loop", () => {
    const playback = playbackAt(59.95);
    const clock = syncedClock(playback);
    stepReplayClock(clock, dataset, playback, 0.1);
    expect(clock.localTimeSec).toBeCloseTo(0.05, 9);
    expect(clock.shouldPublish).toBe(true);
  });

  it("wraps to exactly zero when a step lands on the end", () => {
    const playback = playbackAt(59.9375);
    const clock = syncedClock(playback);
    stepReplayClock(clock, dataset, playback, 0.0625);
    expect(clock.localTimeSec).toBe(0);
  });

  it("keeps looping without leaving the timeline or stalling", () => {
    const playback = playbackAt(0, { speed: 4 });
    const clock = syncedClock(playback);
    let wraps = 0;
    for (let i = 0; i < 1000; i++) {
      const before = clock.localTimeSec;
      stepReplayClock(clock, dataset, playback, 0.1);
      expect(clock.localTimeSec).not.toBe(before);
      expect(clock.localTimeSec).toBeGreaterThanOrEqual(0);
      expect(clock.localTimeSec).toBeLessThan(DURATION_SEC);
      if (clock.localTimeSec < before) wraps++;
    }
    // 400 s of playback over a 60 s track.
    expect(wraps).toBe(6);
  });

  it("wraps a step longer than the whole track", () => {
    const playback = playbackAt(0, { durationSec: 0.15, speed: 4 });
    const clock = syncedClock(playback);
    stepReplayClock(clock, dataset, playback, 0.1);
    expect(clock.localTimeSec).toBeGreaterThanOrEqual(0);
    expect(clock.localTimeSec).toBeLessThan(0.15);
  });

  it("shows the last frame when scrubbed to the end, then loops", () => {
    const clock = syncedClock(playbackAt(10));
    const scrubbed = playbackAt(DURATION_SEC);
    stepReplayClock(clock, dataset, scrubbed, 0.02);
    expect(clock.localTimeSec).toBe(DURATION_SEC);
    expect(clock.shouldPublish).toBe(true);

    stepReplayClock(clock, dataset, scrubbed, 0.02);
    expect(clock.localTimeSec).toBeCloseTo(0.02, 9);
    expect(clock.shouldPublish).toBe(true);
  });

  it("holds at zero on a zero-length track", () => {
    const playback = playbackAt(5, { durationSec: 0 });
    const clock = syncedClock(playback);
    expect(clock.localTimeSec).toBe(0);
    for (let i = 0; i < 3; i++) stepReplayClock(clock, dataset, playback, 0.1);
    expect(clock.localTimeSec).toBe(0);
  });

  it("freezes without publishing while paused, then resumes in place", () => {
    const paused = playbackAt(12.5, { isPlaying: false });
    const clock = syncedClock(paused);
    expect(clock.shouldPublish).toBe(true);
    for (let i = 0; i < 3; i++) {
      stepReplayClock(clock, dataset, paused, 0.1);
      expect(clock.localTimeSec).toBe(12.5);
      expect(clock.shouldPublish).toBe(false);
    }
    stepReplayClock(clock, dataset, playbackAt(12.5), 0.1);
    expect(clock.localTimeSec).toBeCloseTo(12.6, 9);
    expect(clock.shouldPublish).toBe(true);
  });

  it.each([true, false])("seeks on any store time change (isPlaying: %s)", (isPlaying) => {
    const clock = syncedClock(playbackAt(10, { isPlaying }));
    stepReplayClock(clock, dataset, playbackAt(10, { isPlaying }), 0.1);
    for (const target of [42, 42 + 1e-6, 3]) {
      stepReplayClock(clock, dataset, playbackAt(target, { isPlaying }), 0.1);
      expect(clock.localTimeSec).toBe(target);
      expect(clock.shouldPublish).toBe(true);
    }
  });

  it("clamps out-of-range seeks once instead of reseeking every step", () => {
    const clock = syncedClock(playbackAt(10));
    stepReplayClock(clock, dataset, playbackAt(-5), 0.1);
    expect(clock.localTimeSec).toBe(0);

    const past = playbackAt(75);
    stepReplayClock(clock, dataset, past, 0.1);
    expect(clock.localTimeSec).toBe(DURATION_SEC);
    stepReplayClock(clock, dataset, past, 0.1);
    expect(clock.localTimeSec).toBeCloseTo(0.1, 9);
  });

  it("resyncs to the store clock when the dataset changes", () => {
    const playback = playbackAt(5);
    const clock = syncedClock(playback);
    for (let i = 0; i < 10; i++) stepReplayClock(clock, dataset, playback, 0.1);
    expect(clock.localTimeSec).toBeCloseTo(6, 9);

    const other = createDataset("b");
    stepReplayClock(clock, other, playbackAt(5, { isPlaying: false }), 0.1);
    expect(clock.localTimeSec).toBe(5);
    expect(clock.lastDataset).toBe(other);
    expect(clock.shouldPublish).toBe(true);
  });
});
