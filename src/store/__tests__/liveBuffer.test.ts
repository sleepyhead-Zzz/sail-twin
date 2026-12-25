import { describe, expect, it } from "vitest";
import { createNeutralTelemetryFrame } from "@/contracts";
import {
  DEFAULT_LIVE_BUFFER_CAPACITY,
  createLiveBuffer,
  createLiveBufferPair,
} from "../liveBuffer";

const TAU = Math.PI * 2;

describe("LiveBuffer", () => {
  it("validates capacity and reports empty state safely", () => {
    for (const bad of [-1, 0, 1, 2.5, NaN]) {
      expect(() => createLiveBuffer(bad)).toThrow(RangeError);
    }
    const buf = createLiveBuffer();
    expect(buf.capacity).toBe(DEFAULT_LIVE_BUFFER_CAPACITY);
    expect(buf.count).toBe(0);
    expect(buf.size).toBe(0);
    expect(buf.revision).toBe(0);
    expect(buf.version).toBe(0);
    expect(buf.getLatest()).toBeNull();
    expect(buf.getOldest()).toBeNull();

    const pair = createLiveBufferPair();
    expect(buf.getSurroundingPair(10, pair)).toBe(false);
    const out = createNeutralTelemetryFrame({ x: 99 });
    expect(buf.sampleInterpolated(10, out)).toBe(false);
    expect(out.x).toBe(99);
  });

  it("reuses pre-allocated slots on wrap-around and drops strictly regressive timestamps", () => {
    const buf = createLiveBuffer(3);
    expect(buf.push(createNeutralTelemetryFrame({ timestampSec: 1, x: 10 }), 1)).toBe(true);
    expect(buf.push(createNeutralTelemetryFrame({ timestampSec: 2, x: 20 }), 2)).toBe(true);
    expect(buf.push(createNeutralTelemetryFrame({ timestampSec: 3, x: 30 }), 3)).toBe(true);
    const oldestSlotBefore = buf.getOldest()!.frame;
    // Regressive packet rejected.
    expect(buf.push(createNeutralTelemetryFrame({ timestampSec: 2.5, x: 999 }), 2.5)).toBe(false);
    expect(buf.count).toBe(3);

    // 4th packet wraps into the oldest slot in place.
    expect(buf.push(createNeutralTelemetryFrame({ timestampSec: 4, x: 40 }), 4)).toBe(true);
    expect(buf.count).toBe(3);
    expect(buf.getOldest()!.frame.x).toBe(20);
    expect(buf.getLatest()!.frame).toBe(oldestSlotBefore);
    expect(buf.getLatest()!.frame.x).toBe(40);
  });

  it("interpolates positions and shortest-arc bearings across 0/2π and ±π seams", () => {
    const buf = createLiveBuffer(8);
    buf.push(
      createNeutralTelemetryFrame({
        timestampSec: 10,
        x: 0,
        z: 0,
        sogMps: 4,
        headingRad: TAU - 0.2,
        cogRad: 0.2,
        trueWindDirRad: TAU - 0.1,
        apparentWindAngleRad: Math.PI - 0.2,
      }),
      10,
    );
    buf.push(
      createNeutralTelemetryFrame({
        timestampSec: 11,
        x: 4,
        z: -6,
        sogMps: 6,
        headingRad: 0.2,
        cogRad: TAU - 0.2,
        trueWindDirRad: 0.3,
        apparentWindAngleRad: -Math.PI + 0.2,
      }),
      11,
    );

    const out = createNeutralTelemetryFrame();
    expect(buf.sampleInterpolated(10.5, out)).toBe(true);
    expect(out.timestampSec).toBeCloseTo(10.5, 12);
    expect(out.x).toBeCloseTo(2, 12);
    expect(out.z).toBeCloseTo(-3, 12);
    expect(out.sogMps).toBeCloseTo(5, 12);
    expect(out.headingRad).toBeCloseTo(0, 12);
    expect(out.cogRad).toBeCloseTo(0, 12);
    expect(out.trueWindDirRad).toBeCloseTo(0.1, 12);
    expect(Math.abs(out.apparentWindAngleRad)).toBeCloseTo(Math.PI, 12);
  });

  it("performs bounded dead-reckoning extrapolation during packet jitter and clears cleanly", () => {
    const buf = createLiveBuffer(8);
    buf.push(createNeutralTelemetryFrame({ timestampSec: 1, x: 0, z: 0, vx: 2, vz: -3 }), 1);
    buf.push(
      createNeutralTelemetryFrame({ timestampSec: 2, x: 2, z: -3, vx: 2, vz: -3, headingRad: 0.2 }),
      2,
    );

    const out = createNeutralTelemetryFrame();
    // 0.5 s past latest (< 1.5 s cap).
    expect(buf.sampleInterpolated(2.5, out, 1.5)).toBe(true);
    expect(out.x).toBeCloseTo(3, 12);
    expect(out.z).toBeCloseTo(-4.5, 12);
    expect(out.timestampSec).toBeCloseTo(2.5, 12);

    // 10 s past latest clamps cleanly at maxExtrapolationSec = 1.5 s.
    expect(buf.sampleInterpolated(12, out, 1.5)).toBe(true);
    expect(out.x).toBeCloseTo(2 + 2 * 1.5, 12);
    expect(out.z).toBeCloseTo(-3 - 3 * 1.5, 12);
    expect(out.timestampSec).toBeCloseTo(3.5, 12);

    const revBefore = buf.revision;
    buf.clear();
    expect(buf.count).toBe(0);
    expect(buf.revision).toBeGreaterThan(revBefore);
    expect(buf.sampleInterpolated(2.5, out)).toBe(false);
  });
});
