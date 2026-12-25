import { describe, expect, it } from "vitest";
import { createNeutralTelemetryFrame } from "@/contracts";
import { SprayPool, WAKE_COLUMNS, WakeRibbon } from "../effects/wakeBuffers";

const TRANSOM_Z_M = 5.1;

/** Due east at 3 m/s, from the origin. */
function eastbound(timeSec: number, x = 3 * timeSec) {
  return createNeutralTelemetryFrame({
    timestampSec: timeSec,
    x,
    headingRad: Math.PI / 2,
    sogMps: 3,
  });
}

describe("WakeRibbon", () => {
  it("lays rows astern of the transom and reuses its buffers once full", () => {
    const ribbon = new WakeRibbon(16);
    const { array } = ribbon.geometry.getAttribute("position");
    let longest = 0;
    for (let i = 0; i <= 600; i++) {
      ribbon.update(eastbound(i / 60), TRANSOM_Z_M);
      longest = Math.max(longest, ribbon.rowCount);
    }
    expect(longest).toBe(16);
    const position = ribbon.geometry.getAttribute("position");
    expect(position.array).toBe(array);

    const newest = (ribbon.rowCount - 1) * WAKE_COLUMNS;
    expect(position.getX(newest)).toBeCloseTo(30 - TRANSOM_Z_M, 4);
    expect(position.getX(newest - WAKE_COLUMNS)).toBeLessThan(position.getX(newest));
    expect(ribbon.geometry.drawRange.count).toBe((ribbon.rowCount - 1) * (WAKE_COLUMNS - 1) * 6);
    // Births run oldest to newest, so the foam fades away from the boat.
    const births = ribbon.geometry.getAttribute("aBirth");
    for (let row = 1; row < ribbon.rowCount; row++) {
      expect(births.getX(row * WAKE_COLUMNS)).toBeGreaterThanOrEqual(
        births.getX((row - 1) * WAKE_COLUMNS),
      );
    }
  });

  it("keeps every row whole when it drops the oldest ones", () => {
    const ribbon = new WakeRibbon(16);
    for (let i = 0; i <= 600; i++) ribbon.update(eastbound(i / 60), TRANSOM_Z_M);
    const position = ribbon.geometry.getAttribute("position");
    const sides = ribbon.geometry.getAttribute("aSide");
    const births = ribbon.geometry.getAttribute("aBirth");
    for (let i = 0; i < ribbon.rowCount * WAKE_COLUMNS; i++) {
      // Each vertex still sits where the transom was at the time it was laid down.
      expect(position.getX(i)).toBeCloseTo(3 * births.getX(i) - TRANSOM_Z_M, 3);
      expect(position.getZ(i)).toBeCloseTo(0, 5);
      expect(sides.getX(i)).toBeCloseTo(0, 5);
      expect(sides.getY(i)).toBeCloseTo(1, 5);
      // The shader spaces the wave crests by the speed they were made at.
      expect(sides.getZ(i)).toBeCloseTo(3, 5);
    }
  });

  it("trails south of a northbound boat and spreads east to west", () => {
    const ribbon = new WakeRibbon(8);
    ribbon.update(createNeutralTelemetryFrame({ sogMps: 3 }), TRANSOM_Z_M);
    const position = ribbon.geometry.getAttribute("position");
    const sides = ribbon.geometry.getAttribute("aSide");
    expect([position.getX(0), position.getZ(0)]).toEqual([0, expect.closeTo(TRANSOM_Z_M, 5)]);
    expect([sides.getX(0), sides.getY(0)]).toEqual([1, 0]);
  });

  it("starts a fresh wake after a long gap even if the boat has barely moved", () => {
    const ribbon = new WakeRibbon(64);
    for (let i = 0; i <= 120; i++) ribbon.update(eastbound(i / 60), TRANSOM_Z_M);
    // One clamped 4x replay step still belongs to the same wake.
    ribbon.update(eastbound(2.4), TRANSOM_Z_M);
    expect(ribbon.rowCount).toBeGreaterThan(10);
    ribbon.update(eastbound(9, 3 * 2.4 + 1), TRANSOM_Z_M);
    expect(ribbon.rowCount).toBe(2);
  });

  it("starts a fresh wake after a seek, a reset or a jump", () => {
    const sail = () => {
      const ribbon = new WakeRibbon(64);
      for (let i = 0; i <= 120; i++) ribbon.update(eastbound(i / 60), TRANSOM_Z_M);
      expect(ribbon.rowCount).toBeGreaterThan(10);
      return ribbon;
    };
    for (const frame of [eastbound(0.5), eastbound(9), eastbound(2 + 1 / 60, 400)]) {
      const ribbon = sail();
      ribbon.update(frame, TRANSOM_Z_M);
      expect(ribbon.rowCount).toBe(2);
    }
  });

  it("leaves no foam when the boat is stopped", () => {
    const ribbon = new WakeRibbon(8);
    ribbon.update(createNeutralTelemetryFrame(), TRANSOM_Z_M);
    expect(ribbon.geometry.getAttribute("aBirth").getY(0)).toBe(0);
  });
});

describe("SprayPool", () => {
  it("throws droplets on a ballistic arc and retires them", () => {
    const pool = new SprayPool(4);
    expect(pool.liveCount).toBe(0);
    pool.emit(1, 0, 2, 0.5, 3, 0, 0.8, 0.1);
    expect(pool.liveCount).toBe(1);
    const position = pool.geometry.getAttribute("position");
    pool.advance(0.1);
    expect(position.getX(0)).toBeCloseTo(1.05, 5);
    expect(position.getY(0)).toBeGreaterThan(0.1);
    for (let i = 0; i < 6; i++) pool.advance(0.1);
    expect(position.getY(0)).toBeLessThan(0);
    expect(pool.liveCount).toBe(1);
    pool.advance(0.2);
    expect(pool.liveCount).toBe(0);
  });

  it("recycles the oldest slot instead of growing, and clears on demand", () => {
    const pool = new SprayPool(4);
    const { array } = pool.geometry.getAttribute("position");
    for (let i = 0; i < 6; i++) pool.emit(i, 0, 0, 0, 0, 0, 1, 0.1);
    expect(pool.liveCount).toBe(4);
    expect(pool.geometry.getAttribute("position").array).toBe(array);
    expect([array[0], array[3], array[6], array[9]]).toEqual([4, 5, 2, 3]);
    pool.clear();
    expect(pool.liveCount).toBe(0);
  });
});
