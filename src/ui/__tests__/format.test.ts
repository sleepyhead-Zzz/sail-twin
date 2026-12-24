import { describe, expect, it } from "vitest";
import { DEG_TO_RAD, KNOTS_TO_MPS } from "@/contracts";
import {
  formatBearing,
  formatClock,
  formatKnots,
  formatSidedDeg,
  formatSignedDeg,
} from "../format";

describe("HUD formatting", () => {
  it("converts SI speed to knots", () => {
    expect(formatKnots(10 * KNOTS_TO_MPS)).toBe("10.0");
  });

  it("keeps bearings within 000–359", () => {
    expect(formatBearing(0)).toBe("000");
    expect(formatBearing(45 * DEG_TO_RAD)).toBe("045");
    expect(formatBearing(359.4 * DEG_TO_RAD)).toBe("359");
    expect(formatBearing(359.7 * DEG_TO_RAD)).toBe("000");
  });

  it("signs pitch without a negative zero", () => {
    expect(formatSignedDeg(1.25 * DEG_TO_RAD)).toBe("+1.3");
    expect(formatSignedDeg(-2 * DEG_TO_RAD)).toBe("\u22122.0");
    expect(formatSignedDeg(-0.01 * DEG_TO_RAD)).toBe("0.0");
  });

  it("maps positive angles to starboard and negative to port", () => {
    expect(formatSidedDeg(12 * DEG_TO_RAD)).toEqual({ magnitude: "12.0", side: "starboard" });
    expect(formatSidedDeg(-12 * DEG_TO_RAD)).toEqual({ magnitude: "12.0", side: "port" });
    expect(formatSidedDeg(-0.3 * DEG_TO_RAD, 0)).toEqual({ magnitude: "0", side: "center" });
  });

  it("carries tenths into seconds and minutes", () => {
    expect(formatClock(0)).toBe("00:00.0");
    expect(formatClock(0.1 + 0.2)).toBe("00:00.3");
    expect(formatClock(59.99)).toBe("00:59.9");
    expect(formatClock(60)).toBe("01:00.0");
    expect(formatClock(754.25)).toBe("12:34.2");
  });
});
