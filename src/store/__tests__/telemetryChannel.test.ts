import { describe, expect, expectTypeOf, it } from "vitest";
import {
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type copyTelemetryFrame,
} from "@/contracts";
import { createTelemetryChannel, type TelemetryChannel } from "../telemetryChannel";

function history(channel: TelemetryChannel) {
  const slots: CanonicalTelemetryFrame[] = [];
  channel.forEachHistory((frame) => slots.push(frame));
  return slots;
}

describe("TelemetryChannel", () => {
  it("rejects negative, zero and fractional capacities before allocating slots", () => {
    expect(() => createTelemetryChannel(-1)).toThrow(RangeError);
    expect(() => createTelemetryChannel(0)).toThrow(RangeError);
    expect(() => createTelemetryChannel(1.5)).toThrow(RangeError);
  });

  it("copies a mutable producer into stable live storage and increments the version", () => {
    const channel = createTelemetryChannel();
    const live = channel.getLiveFrame();
    expectTypeOf(live).not.toExtend<Parameters<typeof copyTelemetryFrame>[0]>();
    expect(channel.capacity).toBe(600);
    expect(channel.version).toBe(0);
    const source = createNeutralTelemetryFrame({ timestampSec: 1, x: 7 });
    channel.publishFrame(source);
    expect(channel.version).toBe(1);
    expect(channel.getLiveFrame()).toBe(live);
    expect(live).toEqual(source);
    source.x = 8;
    expect(live.x).toBe(7);
    channel.publishFrame(source);
    expect(channel.version).toBe(2);
    expect(live.x).toBe(8);
    expect(history(channel).map((frame) => frame.x)).toEqual([7, 8]);
  });

  it("visits oldest first and reuses the three original slots on wrap-around", () => {
    const channel = createTelemetryChannel(3);
    for (const timestampSec of [1, 2, 3])
      channel.publishFrame(createNeutralTelemetryFrame({ timestampSec }));
    const before = history(channel);
    expect(before.map((frame) => frame.timestampSec)).toEqual([1, 2, 3]);
    expect(new Set([...before, channel.getLiveFrame()]).size).toBe(4);
    for (const timestampSec of [4, 5])
      channel.publishFrame(createNeutralTelemetryFrame({ timestampSec }));
    const after = history(channel);
    expect(channel.size).toBe(3);
    expect(channel.capacity).toBe(3);
    expect(after.map((frame) => frame.timestampSec)).toEqual([3, 4, 5]);
    expect(after[0]).toBe(before[2]);
    expect(after[1]).toBe(before[0]);
    expect(after[2]).toBe(before[1]);
  });

  it("makes reset observable, neutralizes live storage and restarts history", () => {
    const channel = createTelemetryChannel(1);
    const live = channel.getLiveFrame();
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 8, rollRad: -0.4 }));
    const slot = history(channel)[0];
    const version = channel.version;
    channel.reset();
    expect(channel.version).toBeGreaterThan(version);
    expect(channel.size).toBe(0);
    expect(history(channel)).toEqual([]);
    expect(channel.getLiveFrame()).toBe(live);
    expect(live).toEqual(createNeutralTelemetryFrame());
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 2 }));
    expect(history(channel)[0]).toBe(slot);
    expect(slot?.timestampSec).toBe(2);
  });
});
