import { describe, expect, it } from "vitest";
import { DEG_TO_RAD, KNOTS_TO_MPS } from "@/contracts";
import {
  convertSpeedFromMps,
  formatBearing,
  formatBearingWithRef,
  formatClock,
  formatKnots,
  formatSidedDeg,
  formatSignedDeg,
  formatSpeed,
  formatSpeedWithUnit,
  speedUnitLabel,
} from "../format";

describe("HUD formatting", () => {
  it("converts SI speed to knots, m/s, and km/h", () => {
    expect(formatKnots(10 * KNOTS_TO_MPS)).toBe("10.0");
    expect(convertSpeedFromMps(10, "mps")).toBe(10);
    expect(convertSpeedFromMps(10, "kmh")).toBeCloseTo(36, 5);
    expect(formatSpeed(10, "mps")).toBe("10.0");
    expect(formatSpeed(10, "kmh")).toBe("36.0");
    expect(formatSpeedWithUnit(10 * KNOTS_TO_MPS, "knots")).toBe("10.0 kn");
    expect(formatSpeedWithUnit(5.25, "mps")).toBe("5.3 m/s");
    expect(formatSpeedWithUnit(10, "kmh")).toBe("36.0 km/h");
    expect(speedUnitLabel("knots")).toBe("kn");
    expect(speedUnitLabel("mps")).toBe("m/s");
    expect(speedUnitLabel("kmh")).toBe("km/h");
  });

  it("keeps bearings within 000–359 and applies magnetic variation (+East subtracts, -West adds)", () => {
    expect(formatBearing(0)).toBe("000");
    expect(formatBearing(45 * DEG_TO_RAD)).toBe("045");
    expect(formatBearing(359.4 * DEG_TO_RAD)).toBe("359");
    expect(formatBearing(359.7 * DEG_TO_RAD)).toBe("000");
    // +10° East magnetic variation -> 045°T becomes 035°M; 005°T wraps to 355°M
    expect(formatBearing(45 * DEG_TO_RAD, 10)).toBe("035");
    expect(formatBearing(5 * DEG_TO_RAD, 10)).toBe("355");
    // -15° West magnetic variation -> 350°T wraps to 005°M
    expect(formatBearing(350 * DEG_TO_RAD, -15)).toBe("005");
    expect(formatBearingWithRef(45 * DEG_TO_RAD, 0)).toBe("045°");
    expect(formatBearingWithRef(45 * DEG_TO_RAD, 10)).toBe("035°M");
    expect(formatBearingWithRef(350 * DEG_TO_RAD, -15)).toBe("005°M");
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
