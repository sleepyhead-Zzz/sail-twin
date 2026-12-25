import { describe, expect, it } from "vitest";
import { scaleDpr } from "../SceneRoot";
import {
  MOBILE_START_STEP,
  QUALITY_LADDER,
  advanceGovernor,
  createGovernor,
} from "../adaptiveQuality";

const SMOOTH_MS = 16.7;
const STRUGGLING_MS = 50;

function feed(state: ReturnType<typeof createGovernor>, meanFrameMs: number, windows: number) {
  let changes = 0;
  for (let i = 0; i < windows; i++) if (advanceGovernor(state, meanFrameMs)) changes++;
  return changes;
}

describe("adaptive quality", () => {
  it("starts desktops at the full native picture and handhelds lower", () => {
    expect(QUALITY_LADDER[0]).toEqual({ quality: "high", renderScale: 1 });
    expect(QUALITY_LADDER[MOBILE_START_STEP]!.quality).toBe("medium");
  });

  it("never steps a machine down that keeps up, nor for one loading hitch", () => {
    const state = createGovernor(0);
    expect(feed(state, SMOOTH_MS, 600)).toBe(0);
    for (let i = 0; i < 50; i++) {
      expect(feed(state, STRUGGLING_MS, 3)).toBe(0);
      expect(feed(state, SMOOTH_MS, 1)).toBe(0);
    }
    expect(state.step).toBe(0);
  });

  it("steps down one rung at a time while frames stay slow, and stops at the last", () => {
    const state = createGovernor(0);
    expect(feed(state, STRUGGLING_MS, 4)).toBe(1);
    expect(state.step).toBe(1);
    feed(state, STRUGGLING_MS, 200);
    expect(state.step).toBe(QUALITY_LADDER.length - 1);
  });

  it("climbs back once there is room, but never past where it started", () => {
    const state = createGovernor(MOBILE_START_STEP);
    feed(state, STRUGGLING_MS, 4);
    expect(state.step).toBe(MOBILE_START_STEP + 1);
    feed(state, SMOOTH_MS, 300);
    expect(state.step).toBe(MOBILE_START_STEP);
  });

  it("remembers a rung that failed, so quality never flickers up and down", () => {
    const state = createGovernor(0);
    feed(state, STRUGGLING_MS, 4);
    let changes = 0;
    for (let i = 0; i < 20; i++) {
      changes += feed(state, SMOOTH_MS, 40);
      if (state.step === 0) changes += feed(state, STRUGGLING_MS, 4);
    }
    expect(state.step).toBe(1);
    expect(changes).toBe(2);
  });

  it("draws fewer pixels at a reduced scale on every screen, and native ones otherwise", () => {
    expect(scaleDpr([1, 2], 1, 1)).toEqual([1, 2]);
    // An ordinary desktop screen sits at the bottom of the range, where scaling must still bite.
    expect(scaleDpr([1, 2], 0.8, 1)).toBeCloseTo(0.8, 12);
    expect(scaleDpr([1, 2], 0.8, 3)).toBeCloseTo(1.6, 12);
    expect(scaleDpr(1, 0.8, 2)).toBeCloseTo(0.8, 12);
  });
});
