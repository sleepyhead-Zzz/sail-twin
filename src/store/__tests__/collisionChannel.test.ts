import { describe, expect, it } from "vitest";
import type { CollisionEvent } from "@/contracts";
import { DEFAULT_COLLISION_CAPACITY, createCollisionChannel } from "../collisionChannel";

function peekAll(channel: ReturnType<typeof createCollisionChannel>): CollisionEvent[] {
  const out: CollisionEvent[] = [];
  channel.peek((event) => out.push({ ...event }));
  return out;
}

describe("CollisionChannel", () => {
  it("rejects invalid capacities before allocating slots", () => {
    for (const bad of [-2, 0, 1.5, NaN]) {
      expect(() => createCollisionChannel(bad)).toThrow(RangeError);
    }
  });

  it("stores collision events with zero-alloc slot reuse on wrap-around", () => {
    const channel = createCollisionChannel(3);
    expect(channel.capacity).toBe(3);
    expect(channel.size).toBe(0);
    expect(channel.revision).toBe(0);
    expect(channel.version).toBe(0);
    expect(channel.getLatest()).toBeNull();

    channel.pushFields("buoy", "mark-1", 2.4, 10, -9.5, -23.5);
    channel.push({
      kind: "dock",
      targetId: "dock-north",
      impactSpeedMps: 1.5,
      timestampSec: 12,
      worldX: 5,
      worldZ: 15,
    });
    channel.pushFields("breakwater", "bw-west", 3.1, 14, -40, 2);

    const slotsBefore: Readonly<CollisionEvent>[] = [];
    channel.peek((ev) => slotsBefore.push(ev));
    expect(slotsBefore).toHaveLength(3);
    expect(new Set(slotsBefore).size).toBe(3);

    channel.pushFields("boundary", "outer-ring", 4.0, 16, 200, -100);
    expect(channel.size).toBe(3);
    expect(channel.totalCount).toBe(4);
    expect(channel.revision).toBe(4);
    expect(channel.version).toBe(4);
    expect(channel.getLatest()).toEqual({
      kind: "boundary",
      targetId: "outer-ring",
      impactSpeedMps: 4.0,
      timestampSec: 16,
      worldX: 200,
      worldZ: -100,
    });

    const slotsAfter: Readonly<CollisionEvent>[] = [];
    channel.peek((ev) => slotsAfter.push(ev));
    expect(slotsAfter[0]).toBe(slotsBefore[1]);
    expect(slotsAfter[1]).toBe(slotsBefore[2]);
    expect(slotsAfter[2]).toBe(slotsBefore[0]);
    expect(slotsAfter.map((e) => e.targetId)).toEqual(["dock-north", "bw-west", "outer-ring"]);
  });

  it("drains unread events oldest-first without losing retained peek history", () => {
    const channel = createCollisionChannel();
    expect(channel.capacity).toBe(DEFAULT_COLLISION_CAPACITY);
    channel.pushFields("buoy", "m1", 1.1, 1, 0, 0);
    channel.pushFields("buoy", "m2", 2.2, 2, 1, 1);

    const drained: string[] = [];
    expect(channel.unreadCount).toBe(2);
    expect(channel.drain((ev) => drained.push(ev.targetId))).toBe(2);
    expect(drained).toEqual(["m1", "m2"]);
    expect(channel.unreadCount).toBe(0);
    expect(channel.drain((ev) => drained.push(ev.targetId))).toBe(0);
    expect(peekAll(channel).map((e) => e.targetId)).toEqual(["m1", "m2"]);

    channel.pushFields("dock", "d1", 0.9, 5, 2, 3);
    expect(channel.unreadCount).toBe(1);
    const secondDrain: string[] = [];
    expect(channel.drain((ev) => secondDrain.push(ev.targetId))).toBe(1);
    expect(secondDrain).toEqual(["d1"]);

    const revBeforeReset = channel.revision;
    channel.reset();
    expect(channel.size).toBe(0);
    expect(channel.unreadCount).toBe(0);
    expect(channel.totalCount).toBe(0);
    expect(channel.getLatest()).toBeNull();
    expect(channel.revision).toBeGreaterThan(revBeforeReset);
  });
});
