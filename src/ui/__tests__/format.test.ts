import { afterEach, describe, expect, it } from "vitest";
import { DEG_TO_RAD, KNOTS_TO_MPS } from "@/contracts";
import {
  convertSpeedFromMps,
  formatBearing,
  formatBearingWithRef,
  formatClock,
  formatDistance,
  formatDuration,
  formatKnots,
  formatMeters,
  formatSidedDeg,
  formatSignedDeg,
  formatSpeed,
  formatSpeedWithUnit,
  getCompassCardinals,
  speedUnitLabel,
} from "../format";
import { i18next, setAppLocale } from "../i18n";

afterEach(async () => {
  await i18next.changeLanguage("zh-CN");
});

describe("HUD formatting", () => {
  it("converts SI speed to knots, m/s, and km/h in both en and zh-CN", () => {
    expect(formatKnots(10 * KNOTS_TO_MPS)).toBe("10.0");
    expect(convertSpeedFromMps(10, "mps")).toBe(10);
    expect(convertSpeedFromMps(10, "kmh")).toBeCloseTo(36, 5);
    expect(formatSpeed(10, "mps")).toBe("10.0");
    expect(formatSpeed(10, "kmh")).toBe("36.0");

    expect(formatSpeedWithUnit(10 * KNOTS_TO_MPS, "knots", 1, "en")).toBe("10.0 kn");
    expect(formatSpeedWithUnit(5.25, "mps", 1, "en")).toBe("5.3 m/s");
    expect(formatSpeedWithUnit(10, "kmh", 1, "en")).toBe("36.0 km/h");
    expect(speedUnitLabel("knots", "en")).toBe("kn");
    expect(speedUnitLabel("mps", "en")).toBe("m/s");
    expect(speedUnitLabel("kmh", "en")).toBe("km/h");

    expect(formatSpeedWithUnit(10 * KNOTS_TO_MPS, "knots", 1, "zh-CN")).toBe("10.0 节");
    expect(formatSpeedWithUnit(5.25, "mps", 1, "zh-CN")).toBe("5.3 m/s");
    expect(formatSpeedWithUnit(10, "kmh", 1, "zh-CN")).toBe("36.0 km/h");
    expect(speedUnitLabel("knots", "zh-CN")).toBe("节");
    expect(speedUnitLabel("mps", "zh-CN")).toBe("m/s");
    expect(speedUnitLabel("kmh", "zh-CN")).toBe("km/h");
  });

  it("keeps bearings within 000–359 and applies magnetic variation (+East subtracts, -West adds)", () => {
    expect(formatBearing(0)).toBe("000");
    expect(formatBearing(45 * DEG_TO_RAD)).toBe("045");
    expect(formatBearing(359.4 * DEG_TO_RAD)).toBe("359");
    expect(formatBearing(359.7 * DEG_TO_RAD)).toBe("000");
    // +10° East magnetic variation -> 045°T becomes 035°M; 005°T wraps to 355°M
    expect(formatBearing(45 * DEG_TO_RAD, 10 * DEG_TO_RAD)).toBe("035");
    expect(formatBearing(5 * DEG_TO_RAD, 10 * DEG_TO_RAD)).toBe("355");
    // -15° West magnetic variation -> 350°T wraps to 005°M
    expect(formatBearing(350 * DEG_TO_RAD, -15 * DEG_TO_RAD)).toBe("005");

    expect(formatBearingWithRef(45 * DEG_TO_RAD, 0, "en")).toBe("045°");
    expect(formatBearingWithRef(45 * DEG_TO_RAD, 10 * DEG_TO_RAD, "en")).toBe("035°M");
    expect(formatBearingWithRef(350 * DEG_TO_RAD, -15 * DEG_TO_RAD, "en")).toBe("005°M");

    expect(formatBearingWithRef(45 * DEG_TO_RAD, 0, "zh-CN")).toBe("045°");
    expect(formatBearingWithRef(45 * DEG_TO_RAD, 10 * DEG_TO_RAD, "zh-CN")).toBe("035°磁");
    expect(formatBearingWithRef(350 * DEG_TO_RAD, -15 * DEG_TO_RAD, "zh-CN")).toBe("005°磁");
  });

  it("formats duration, meters, distances, and compass cardinals in zh-CN and en", () => {
    expect(formatDuration(12.34, "zh-CN")).toBe("12.3 秒");
    expect(formatDuration(12.34, "en")).toBe("12.3s");

    expect(formatMeters(100, "zh-CN")).toBe("100 米");
    expect(formatMeters(100, "en")).toBe("100 m");
    expect(formatMeters(1.25, "zh-CN", 1)).toBe("1.3 米");
    expect(formatMeters(1.25, "en", 1)).toBe("1.3 m");

    expect(formatDistance(420, "zh-CN")).toBe("420 米");
    expect(formatDistance(420, "en")).toBe("420 m");
    expect(formatDistance(1852, "zh-CN")).toBe("1.00 海里");
    expect(formatDistance(1852, "en")).toBe("1.00 nm");
    expect(formatDistance(3704, "zh-CN")).toBe("2.00 海里");
    expect(formatDistance(3704, "en")).toBe("2.00 nm");

    expect(getCompassCardinals("zh-CN")).toEqual([
      { label: "北", deg: 0 },
      { label: "东", deg: 90 },
      { label: "南", deg: 180 },
      { label: "西", deg: 270 },
    ]);
    expect(getCompassCardinals("en")).toEqual([
      { label: "N", deg: 0 },
      { label: "E", deg: 90 },
      { label: "S", deg: 180 },
      { label: "W", deg: 270 },
    ]);
  });

  it("defaults omitted locale parameters to the active i18next language", () => {
    setAppLocale("zh-CN");
    expect(speedUnitLabel("knots")).toBe("节");
    expect(formatSpeedWithUnit(10 * KNOTS_TO_MPS, "knots")).toBe("10.0 节");
    expect(formatBearingWithRef(45 * DEG_TO_RAD, 10 * DEG_TO_RAD)).toBe("035°磁");
    expect(formatDuration(8.5)).toBe("8.5 秒");
    expect(formatMeters(250)).toBe("250 米");
    expect(formatDistance(1852)).toBe("1.00 海里");
    expect(getCompassCardinals()[0]?.label).toBe("北");

    setAppLocale("en");
    expect(speedUnitLabel("knots")).toBe("kn");
    expect(formatSpeedWithUnit(10 * KNOTS_TO_MPS, "knots")).toBe("10.0 kn");
    expect(formatBearingWithRef(45 * DEG_TO_RAD, 10 * DEG_TO_RAD)).toBe("035°M");
    expect(formatDuration(8.5)).toBe("8.5s");
    expect(formatMeters(250)).toBe("250 m");
    expect(formatDistance(1852)).toBe("1.00 nm");
    expect(getCompassCardinals()[0]?.label).toBe("N");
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
