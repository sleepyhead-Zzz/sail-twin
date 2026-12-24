import { describe, expect, it } from "vitest";
import { createBuiltinTrackGenerator } from "@/adapters";
import { COURSE_MARK_POSITIONS } from "@/scene/effects/wakeMath";

/** Spans the adapters and scene layers, which may not import each other. */
describe("course marks on the built-in track", () => {
  it("sit inside the tack and the rounding, about ten metres clear of the boat", () => {
    const { frames } = createBuiltinTrackGenerator().generate();
    const turns = [
      { from: 6, to: 17 },
      { from: 43, to: 56 },
    ];
    expect(COURSE_MARK_POSITIONS).toHaveLength(turns.length);
    COURSE_MARK_POSITIONS.forEach((mark, i) => {
      const nearest = frames.reduce((best, frame) =>
        Math.hypot(frame.x - mark.x, frame.z - mark.z) <
        Math.hypot(best.x - mark.x, best.z - mark.z)
          ? frame
          : best,
      );
      expect(nearest.timestampSec).toBeGreaterThan(turns[i]!.from);
      expect(nearest.timestampSec).toBeLessThan(turns[i]!.to);
      const dx = mark.x - nearest.x;
      const dz = mark.z - nearest.z;
      expect(Math.hypot(dx, dz)).toBeGreaterThan(8);
      expect(Math.hypot(dx, dz)).toBeLessThan(13);
      // Both turns go to starboard, so the inside is the starboard side.
      const { headingRad } = nearest;
      expect(dx * Math.cos(headingRad) + dz * Math.sin(headingRad)).toBeGreaterThan(8);
    });
  });
});
