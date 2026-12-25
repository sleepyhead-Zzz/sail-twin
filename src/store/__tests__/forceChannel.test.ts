import { describe, expect, it } from "vitest";
import { createEmptyForceBreakdown } from "@/contracts";
import { createForceChannel, forceChannel } from "../forceChannel";

describe("ForceChannel", () => {
  it("mutates pre-allocated vectors in place with zero reference churn and monotonic version", () => {
    const channel = createForceChannel();
    const initialLive = channel.live;
    const driveRef = initialLive.sailDriveWorld;
    const sideRef = initialLive.sailSideWorld;
    const keelRef = initialLive.keelSideWorld;
    const windRef = initialLive.apparentWindWorld;

    expect(channel.version).toBe(0);
    expect(initialLive.active).toBe(false);

    channel.publish(
      { x: 1200, y: 0, z: -2400 },
      { x: -3100, y: 0, z: -900 },
      { x: 2950, y: 0, z: 850 },
      { x: -6.5, y: 0, z: 3.2 },
      true,
    );

    expect(channel.version).toBe(1);
    expect(channel.live).toBe(initialLive);
    expect(channel.live.sailDriveWorld).toBe(driveRef);
    expect(channel.live.sailSideWorld).toBe(sideRef);
    expect(channel.live.keelSideWorld).toBe(keelRef);
    expect(channel.live.apparentWindWorld).toBe(windRef);
    expect(channel.live).toEqual({
      sailDriveWorld: { x: 1200, y: 0, z: -2400 },
      sailSideWorld: { x: -3100, y: 0, z: -900 },
      keelSideWorld: { x: 2950, y: 0, z: 850 },
      apparentWindWorld: { x: -6.5, y: 0, z: 3.2 },
      active: true,
    });

    // publishSnapshot updates in place with zero reference churn.
    const snap = createEmptyForceBreakdown();
    snap.sailDriveWorld.x = 500;
    snap.sailDriveWorld.z = -125;
    snap.active = true;
    channel.publishSnapshot(snap);
    expect(channel.version).toBe(2);
    expect(channel.live.sailDriveWorld).toEqual({ x: 500, y: 0, z: -125 });
    expect(channel.live.sailDriveWorld).toBe(driveRef);

    // clear resets all vectors in place and marks inactive.
    channel.clear();
    expect(channel.version).toBe(3);
    expect(channel.live.sailDriveWorld).toBe(driveRef);
    expect(channel.live).toEqual({
      sailDriveWorld: { x: 0, y: 0, z: 0 },
      sailSideWorld: { x: 0, y: 0, z: 0 },
      keelSideWorld: { x: 0, y: 0, z: 0 },
      apparentWindWorld: { x: 0, y: 0, z: 0 },
      active: false,
    });
  });

  it("exposes an independent singleton forceChannel", () => {
    const startVer = forceChannel.version;
    forceChannel.publish(
      { x: 10, y: 0, z: -20 },
      { x: -30, y: 0, z: 0 },
      { x: 25, y: 0, z: 0 },
      { x: -4, y: 0, z: 2 },
      true,
    );
    expect(forceChannel.version).toBe(startVer + 1);
    expect(forceChannel.live.active).toBe(true);
    forceChannel.clear();
    expect(forceChannel.live.active).toBe(false);
  });
});
