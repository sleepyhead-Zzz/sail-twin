import { createElement } from "react";
import { act, createRoot, extend } from "@react-three/fiber";
import { Object3D, type WebGLRenderer } from "three";
import {
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type PlaybackState,
  type TelemetryDataset,
} from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_STEP_SEC,
  ReplayDriver,
  TRAIL_RESET_JUMP_SEC,
  createReplayClockState,
  stepReplayClock,
} from "../drivers/ReplayDriver";

const DURATION_SEC = 60;
const initialState = useAppStore.getInitialState();

afterEach(() => {
  vi.unstubAllGlobals();
  useAppStore.setState(initialState, true);
  telemetryChannel.reset();
});

function createDataset(id: string, frameCount = 2): TelemetryDataset {
  const frames = Array.from({ length: frameCount }, (_, idx) =>
    createNeutralTelemetryFrame({
      timestampSec: frameCount === 1 ? 0 : (idx / (frameCount - 1)) * DURATION_SEC,
      x: idx * 10,
      z: -idx * 20,
    }),
  );
  return {
    meta: {
      id,
      name: id,
      source: "builtin",
      durationSec: DURATION_SEC,
      frameCount: frames.length,
      originGeo: { latDeg: 0, lonDeg: 0 },
    },
    frames,
    fieldProvenance: createDefaultFieldProvenance(),
  };
}

const dataset = createDataset("a");

function playbackAt(timeSec: number, patch: Partial<PlaybackState> = {}): PlaybackState {
  return {
    timeSec,
    durationSec: DURATION_SEC,
    isPlaying: true,
    speed: 1,
    loop: true,
    seekGeneration: 0,
    ...patch,
  };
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
      expect(clock.shouldResetTrail).toBe(false);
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

  it("carries the overshoot across the end of the loop and clears trail on wrap", () => {
    const playback = playbackAt(59.95);
    const clock = syncedClock(playback);
    stepReplayClock(clock, dataset, playback, 0.1);
    expect(clock.localTimeSec).toBeCloseTo(0.05, 9);
    expect(clock.shouldPublish).toBe(true);
    expect(clock.shouldResetTrail).toBe(true);
  });

  it("wraps to exactly zero when a step lands on the end", () => {
    const playback = playbackAt(59.9375);
    const clock = syncedClock(playback);
    stepReplayClock(clock, dataset, playback, 0.0625);
    expect(clock.localTimeSec).toBe(0);
    expect(clock.shouldResetTrail).toBe(true);
  });

  it("clamps cleanly at durationSec without wrapping when loop is false", () => {
    const playback = playbackAt(59.95, { loop: false });
    const clock = syncedClock(playback);

    stepReplayClock(clock, dataset, playback, 0.1);
    expect(clock.localTimeSec).toBe(DURATION_SEC);
    expect(clock.shouldPublish).toBe(true);
    expect(clock.shouldResetTrail).toBe(false);

    // Subsequent ticks stay pinned at durationSec without republishing.
    for (let i = 0; i < 5; i++) {
      stepReplayClock(clock, dataset, playback, 0.1);
      expect(clock.localTimeSec).toBe(DURATION_SEC);
      expect(clock.shouldPublish).toBe(false);
    }

    // Re-enabling loop wraps cleanly on the next tick.
    const looped = playbackAt(59.95, { loop: true });
    stepReplayClock(clock, dataset, looped, 0.05);
    expect(clock.localTimeSec).toBeCloseTo(0.05, 9);
    expect(clock.shouldPublish).toBe(true);
    expect(clock.shouldResetTrail).toBe(true);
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

  it("honors seekGeneration to re-seek to the exact same timeSec without timestamp nudge hacks", () => {
    const initial = playbackAt(10, { seekGeneration: 1 });
    const clock = syncedClock(initial);
    for (let i = 0; i < 20; i++) stepReplayClock(clock, dataset, initial, 0.1);
    expect(clock.localTimeSec).toBeCloseTo(12, 9);

    // Re-seek to exact timeSec = 10 by incrementing seekGeneration only.
    stepReplayClock(clock, dataset, playbackAt(10, { seekGeneration: 2 }), 0.1);
    expect(clock.localTimeSec).toBe(10);
    expect(clock.shouldPublish).toBe(true);
    expect(clock.shouldResetTrail).toBe(true);
  });

  it("resets trail on backward seeks or > 2s forward jumps, keeping small forward steps intact", () => {
    const clock = syncedClock(playbackAt(20, { isPlaying: false, seekGeneration: 1 }));

    // Small forward seek (<= 2s) keeps trail intact.
    stepReplayClock(
      clock,
      dataset,
      playbackAt(20 + TRAIL_RESET_JUMP_SEC * 0.5, { isPlaying: false, seekGeneration: 2 }),
      0.02,
    );
    expect(clock.shouldResetTrail).toBe(false);

    // Forward jump > 2s clears trail.
    stepReplayClock(clock, dataset, playbackAt(25, { isPlaying: false, seekGeneration: 3 }), 0.02);
    expect(clock.shouldResetTrail).toBe(true);

    // Backward seek clears trail.
    stepReplayClock(
      clock,
      dataset,
      playbackAt(24.5, { isPlaying: false, seekGeneration: 4 }),
      0.02,
    );
    expect(clock.shouldResetTrail).toBe(true);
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

  it("resyncs to the store clock and clears trail when the dataset changes", () => {
    const playback = playbackAt(5);
    const clock = syncedClock(playback);
    for (let i = 0; i < 10; i++) stepReplayClock(clock, dataset, playback, 0.1);
    expect(clock.localTimeSec).toBeCloseTo(6, 9);

    const other = createDataset("b");
    stepReplayClock(clock, other, playbackAt(5, { isPlaying: false }), 0.1);
    expect(clock.localTimeSec).toBe(5);
    expect(clock.lastDataset).toBe(other);
    expect(clock.shouldPublish).toBe(true);
    expect(clock.shouldResetTrail).toBe(true);
  });
});

describe("ReplayDriver component", () => {
  async function mountReplayDriver() {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    extend({ Object3D });
    const canvas = Object.assign(new EventTarget(), { width: 1, height: 1 });
    const root = createRoot(canvas as unknown as HTMLCanvasElement);
    await root.configure({
      frameloop: "never",
      size: { width: 1, height: 1, top: 0, left: 0 },
      gl: { render() {}, setSize() {}, setPixelRatio() {} } as unknown as WebGLRenderer,
    });
    const store = await act(async () => root.render(createElement(ReplayDriver)));
    return {
      advance: (timeSec: number) => act(async () => store.getState().advance(timeSec)),
      unmount: () => act(async () => root.unmount()),
    };
  }

  it("clears telemetryChannel trail on backward seek and safely skips empty datasets", async () => {
    const mounted = await mountReplayDriver();
    useAppStore.getState().setActiveDataset(dataset);
    useAppStore.getState().setPlayback({ isPlaying: true, timeSec: 10 });

    for (let i = 1; i <= 5; i++) await mounted.advance(i * 0.05);
    expect(telemetryChannel.size).toBeGreaterThan(2);

    // Seek backwards -> telemetryChannel resets to just the newly sought frame (size === 1).
    useAppStore.getState().seekPlayback(4);
    await mounted.advance(0.3);
    expect(telemetryChannel.size).toBe(1);
    expect(telemetryChannel.getLiveFrame().timestampSec).toBeCloseTo(4, 6);

    // Empty dataset never crashes or publishes invalid frames.
    useAppStore.getState().setActiveDataset(createDataset("empty", 0));
    await mounted.advance(0.35);
    expect(telemetryChannel.size).toBe(0);

    await mounted.unmount();
  });
});
