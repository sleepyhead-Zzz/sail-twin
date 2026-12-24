import { describe, expect, it } from "vitest";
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
