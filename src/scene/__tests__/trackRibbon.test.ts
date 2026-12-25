import { describe, expect, it, vi } from "vitest";
import { createNeutralTelemetryFrame } from "@/contracts";
import { createTelemetryChannel } from "@/store";
import { SailedTrailBuffer } from "../effects/TrackLine";
import { TrackRibbon } from "../effects/trackRibbon";

describe("TrackRibbon", () => {
  it("refills in place, never growing past its capacity", () => {
    const ribbon = new TrackRibbon(4, 0.1, 0.5);
    const { array } = ribbon.geometry.getAttribute("position");
    for (let i = 0; i < 10; i++) ribbon.push(i, 0);
    ribbon.commit();
    expect(ribbon.pointCount).toBe(4);
    expect(ribbon.geometry.drawRange.count).toBe(18);

    ribbon.clear();
    ribbon.push(0, 0);
    ribbon.push(0, -0.2);
    ribbon.push(0, -1);
    ribbon.commit();
    expect(ribbon.pointCount).toBe(2);
    expect(ribbon.geometry.drawRange.count).toBe(6);
    expect(ribbon.geometry.getAttribute("position").array).toBe(array);
    // Heading north, the ribbon spans east-west at both ends.
    expect(Math.abs(array[0]! - array[3]!)).toBeCloseTo(0.2);
    expect(Math.abs(array[6]! - array[9]!)).toBeCloseTo(0.2);
  });
});

describe("SailedTrailBuffer incremental append", () => {
  it("appends single new samples incrementally without iterating the full RingBuffer", () => {
    const channel = createTelemetryChannel(4);
    const trail = new SailedTrailBuffer(channel);
    const forEachSpy = vi.spyOn(channel, "forEachHistory");

    // Initial sync with 1 frame triggers one baseline history read.
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 1.0, x: 0, z: 0 }));
    trail.refresh();
    expect(forEachSpy).toHaveBeenCalledTimes(1);
    expect(trail.ribbon.pointCount).toBe(1);

    // Subsequent single-frame publishes append incrementally without iterating history.
    forEachSpy.mockClear();
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 1.1, x: 1, z: 0 }));
    trail.refresh();
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 1.2, x: 2, z: 0 }));
    trail.refresh();
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 1.3, x: 3, z: 0 }));
    trail.refresh();
    expect(forEachSpy).not.toHaveBeenCalled();
    expect(trail.ribbon.pointCount).toBe(4);

    // Unchanged version is a strict no-op.
    trail.refresh();
    expect(forEachSpy).not.toHaveBeenCalled();

    // Wrapping past capacity falls back cleanly to full rebuild.
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 1.4, x: 4, z: 0 }));
    trail.refresh();
    expect(forEachSpy).toHaveBeenCalledTimes(1);
    expect(trail.ribbon.pointCount).toBe(4);

    // Channel reset clears the ribbon cleanly without iterating history.
    forEachSpy.mockClear();
    channel.reset();
    trail.refresh();
    expect(forEachSpy).not.toHaveBeenCalled();
    expect(trail.ribbon.pointCount).toBe(0);

    trail.dispose();
  });
});
