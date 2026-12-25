import { describe, expect, it } from "vitest";
import { createNeutralTelemetryFrame, createNeutralVesselPoseSnapshot } from "@/contracts";
import {
  COMPARISON_TRACK_COLORS,
  MAX_COMPARISON_VESSELS,
  createMultiVesselChannel,
} from "../multiVesselChannel";

describe("MultiVesselChannel", () => {
  it("validates capacity bounds and starts empty with pre-allocated slots", () => {
    for (const bad of [-1, 0, 1.5, MAX_COMPARISON_VESSELS + 1, NaN]) {
      expect(() => createMultiVesselChannel(bad)).toThrow(RangeError);
    }
    const channel = createMultiVesselChannel();
    expect(channel.capacity).toBe(MAX_COMPARISON_VESSELS);
    expect(channel.getActiveCount()).toBe(0);
    expect(channel.revision).toBe(0);
    expect(channel.version).toBe(0);
    expect(channel.getSlot(-1)).toBeNull();
    expect(channel.getSlot(MAX_COMPARISON_VESSELS)).toBeNull();
    expect(channel.getSlot(0)?.active).toBe(false);
    expect(COMPARISON_TRACK_COLORS).toHaveLength(MAX_COMPARISON_VESSELS);
  });

  it("updates metadata and poses in place with zero slot reallocation up to 6 vessels", () => {
    const channel = createMultiVesselChannel();
    const initialPoseRefs = Array.from({ length: MAX_COMPARISON_VESSELS }, (_, i) => {
      const slot = channel.getSlot(i)!;
      expect(
        channel.setSlotMeta(i, {
          id: `v-${i}`,
          datasetId: `ds-${i}`,
          label: `Vessel ${i}`,
          color: COMPARISON_TRACK_COLORS[i]!,
          isGhost: i === 0,
        }),
      ).toBe(true);
      return slot.pose;
    });

    expect(channel.getActiveCount()).toBe(MAX_COMPARISON_VESSELS);

    // Update from CanonicalTelemetryFrame and VesselPoseSnapshot in place.
    const frame = createNeutralTelemetryFrame({
      timestampSec: 12.5,
      x: 42,
      y: 0.4,
      z: -80,
      headingRad: 1.2,
      pitchRad: 0.05,
      rollRad: -0.25,
      sogMps: 4.5,
      mainSailAngleRad: -0.4,
      jibSailAngleRad: -0.35,
      rudderAngleRad: 0.1,
      apparentWindAngleRad: 0.9,
      apparentWindSpeedMps: 9.2,
    });
    expect(channel.updateSlotPose(0, frame)).toBe(true);
    expect(channel.getSlot(0)?.pose).toBe(initialPoseRefs[0]);
    expect(channel.getSlot(0)?.pose).toMatchObject({
      vesselId: "v-0",
      label: "Vessel 0",
      x: 42,
      z: -80,
      headingRad: 1.2,
      mainSailAngleRad: -0.4,
      active: true,
    });

    const snapshot = createNeutralVesselPoseSnapshot({
      vesselId: "v-1",
      active: true,
      x: -10,
      z: 20,
      sogMps: 3.1,
    });
    expect(channel.updateSlotPose(1, snapshot)).toBe(true);
    expect(channel.getSlot(1)?.pose).toBe(initialPoseRefs[1]);
    expect(channel.getSlot(1)?.pose.x).toBe(-10);

    const activeIds: string[] = [];
    channel.forEachActive((slot) => activeIds.push(slot.id));
    expect(activeIds).toEqual(["v-0", "v-1", "v-2", "v-3", "v-4", "v-5"]);

    // Clearing individual slot and clearAll reuse existing slot storage cleanly.
    channel.clearSlot(2);
    expect(channel.getActiveCount()).toBe(5);
    expect(channel.getSlot(2)?.active).toBe(false);
    expect(channel.getSlot(2)?.pose).toBe(initialPoseRefs[2]);

    const revBefore = channel.revision;
    channel.clearAll();
    expect(channel.getActiveCount()).toBe(0);
    expect(channel.revision).toBeGreaterThan(revBefore);
    expect(channel.getSlot(0)?.pose).toBe(initialPoseRefs[0]);
    expect(channel.getSlot(0)?.pose.x).toBe(0);
  });
});
