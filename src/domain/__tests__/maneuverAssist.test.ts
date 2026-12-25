import { describe, expect, it } from "vitest";
import { DEG_TO_RAD } from "@/contracts";
import { shortestAngleDelta } from "../coordinates";
import {
  MANEUVER_ASSIST_SETTLE_SEC,
  MANEUVER_ASSIST_TIMEOUT_SEC,
  computeGybeTargetHeading,
  computeTackTargetHeading,
  isManeuverAssistComplete,
  isWithinManeuverHeadingBand,
} from "../maneuverAssist";

describe("maneuverAssist", () => {
  it("computes opposite-tack upwind targets cleanly across 0/2π wrap boundaries", () => {
    const optUpwind = 42 * DEG_TO_RAD;

    // North wind (0°), starboard tack (heading 318°, TWA = +42°) -> port tack (42°).
    const toPort = computeTackTargetHeading(318 * DEG_TO_RAD, 0, optUpwind);
    expect(toPort).toBeCloseTo(42 * DEG_TO_RAD, 10);
    expect(shortestAngleDelta(toPort, 0)).toBeCloseTo(-optUpwind, 10);

    // North wind (0°), port tack (heading 42°, TWA = -42°) -> starboard tack (318°).
    const toStarboard = computeTackTargetHeading(42 * DEG_TO_RAD, 0, optUpwind);
    expect(toStarboard).toBeCloseTo(318 * DEG_TO_RAD, 10);
    expect(shortestAngleDelta(toStarboard, 0)).toBeCloseTo(optUpwind, 10);

    // Wind from 350°, starboard tack (heading 308°, TWA = +42°) -> wraps across 0° to 32°.
    const wrappedToPort = computeTackTargetHeading(308 * DEG_TO_RAD, 350 * DEG_TO_RAD, optUpwind);
    expect(wrappedToPort).toBeCloseTo(32 * DEG_TO_RAD, 10);
    expect(wrappedToPort).toBeGreaterThanOrEqual(0);
    expect(wrappedToPort).toBeLessThan(Math.PI * 2);
    expect(shortestAngleDelta(wrappedToPort, 350 * DEG_TO_RAD)).toBeCloseTo(-optUpwind, 10);

    // Wind from 10°, port tack (heading 52°, TWA = -42°) -> wraps below 0° to 328°.
    const wrappedToStarboard = computeTackTargetHeading(
      52 * DEG_TO_RAD,
      10 * DEG_TO_RAD,
      optUpwind,
    );
    expect(wrappedToStarboard).toBeCloseTo(328 * DEG_TO_RAD, 10);
    expect(shortestAngleDelta(wrappedToStarboard, 10 * DEG_TO_RAD)).toBeCloseTo(optUpwind, 10);
  });

  it("computes opposite-tack downwind targets cleanly for gybes across wrap boundaries", () => {
    const optDownwind = 145 * DEG_TO_RAD;

    // North wind (0°), starboard broad reach (215°, TWA = +145°) -> port broad reach (145°).
    const toPort = computeGybeTargetHeading(215 * DEG_TO_RAD, 0, optDownwind);
    expect(toPort).toBeCloseTo(145 * DEG_TO_RAD, 10);
    expect(shortestAngleDelta(toPort, 0)).toBeCloseTo(-optDownwind, 10);

    // North wind (0°), port broad reach (145°, TWA = -145°) -> starboard broad reach (215°).
    const toStarboard = computeGybeTargetHeading(145 * DEG_TO_RAD, 0, optDownwind);
    expect(toStarboard).toBeCloseTo(215 * DEG_TO_RAD, 10);
    expect(shortestAngleDelta(toStarboard, 0)).toBeCloseTo(optDownwind, 10);

    // Wind from 170° (downwind 350°), starboard tack (25°, TWA = +145°) -> port tack (315°).
    const wrapped = computeGybeTargetHeading(25 * DEG_TO_RAD, 170 * DEG_TO_RAD, optDownwind);
    expect(wrapped).toBeCloseTo(315 * DEG_TO_RAD, 10);
    expect(shortestAngleDelta(wrapped, 170 * DEG_TO_RAD)).toBeCloseTo(-optDownwind, 10);
  });

  it("clamps or falls back cleanly when optimal TWA input is zero or non-finite", () => {
    const fallbackTack = computeTackTargetHeading(315 * DEG_TO_RAD, 0, 0);
    expect(fallbackTack).toBeCloseTo(42 * DEG_TO_RAD, 10);

    const fallbackGybe = computeGybeTargetHeading(215 * DEG_TO_RAD, 0, Number.NaN);
    expect(fallbackGybe).toBeCloseTo(145 * DEG_TO_RAD, 10);
  });

  it("detects completion only when inside 4 deg band for >= 1.2s with low yaw rate, or after 18s timeout", () => {
    const target = 359 * DEG_TO_RAD;
    const withinHeading = 1 * DEG_TO_RAD; // 2 deg wrapped delta
    const outsideHeading = 5 * DEG_TO_RAD; // 6 deg wrapped delta

    expect(isWithinManeuverHeadingBand(withinHeading, target, 0.05)).toBe(true);
    expect(isWithinManeuverHeadingBand(outsideHeading, target, 0.05)).toBe(false);
    expect(isWithinManeuverHeadingBand(withinHeading, target, 0.4)).toBe(false);

    // Within band but not settled long enough yet.
    expect(isManeuverAssistComplete(withinHeading, target, 0.05, 0.8)).toBe(false);
    // Settled >= 1.2s inside band with calm yaw rate.
    expect(isManeuverAssistComplete(withinHeading, target, 0.05, MANEUVER_ASSIST_SETTLE_SEC)).toBe(
      true,
    );
    // Outside band even after 2s settled -> still false.
    expect(isManeuverAssistComplete(outsideHeading, target, 0.05, 2.0)).toBe(false);
    // Timeout >= 18s always completes (via 5th arg or 4th arg).
    expect(
      isManeuverAssistComplete(outsideHeading, target, 0.5, 0, MANEUVER_ASSIST_TIMEOUT_SEC),
    ).toBe(true);
    expect(isManeuverAssistComplete(outsideHeading, target, 0.5, MANEUVER_ASSIST_TIMEOUT_SEC)).toBe(
      true,
    );
  });
});
