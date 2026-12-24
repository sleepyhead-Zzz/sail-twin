import { describe, expect, it } from "vitest";
import {
  DEG_TO_RAD,
  KNOTS_TO_MPS,
  MAX_RUDDER_RAD,
  MPS_TO_KNOTS,
  RAD_TO_DEG,
  TELEMETRY_FIELD_KEYS,
  copyTelemetryFrame,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  isFiniteTelemetryFrame,
} from "../index";

describe("canonical telemetry", () => {
  it("covers all 20 fields exactly once in frames and provenance", () => {
    expect(TELEMETRY_FIELD_KEYS).toHaveLength(20);
    expect(new Set(TELEMETRY_FIELD_KEYS).size).toBe(20);
    expect(Object.keys(createNeutralTelemetryFrame())).toEqual(TELEMETRY_FIELD_KEYS);
    const provenance = createDefaultFieldProvenance();
    expect(Object.keys(provenance)).toEqual(TELEMETRY_FIELD_KEYS);
    expect(new Set(Object.values(provenance))).toEqual(new Set(["derived"]));
    expect(new Set(Object.values(createDefaultFieldProvenance("measured")))).toEqual(
      new Set(["measured"]),
    );
  });

  it("creates independent finite frames with partial overrides", () => {
    const neutral = createNeutralTelemetryFrame();
    const overrides = { timestampSec: 3, z: -5, headingRad: Math.PI };
    expect(isFiniteTelemetryFrame(neutral)).toBe(true);
    expect(Object.values(neutral).every(Number.isFinite)).toBe(true);
    expect(createNeutralTelemetryFrame(overrides)).toEqual({ ...neutral, ...overrides });
    expect(neutral.timestampSec).toBe(0);
    for (const key of TELEMETRY_FIELD_KEYS) {
      expect(isFiniteTelemetryFrame({ ...neutral, [key]: NaN })).toBe(false);
      expect(isFiniteTelemetryFrame({ ...neutral, [key]: Infinity })).toBe(false);
    }
  });

  it("overwrites every field of the existing target", () => {
    const source = createNeutralTelemetryFrame();
    TELEMETRY_FIELD_KEYS.forEach((key, i) => {
      source[key] = (i + 1) / 100;
    });
    const target = createNeutralTelemetryFrame();
    const original = target;
    copyTelemetryFrame(target, source);
    expect(original).toStrictEqual(source);
    expect(target).toBe(original);
    source.x = 10;
    expect(target.x).toBe(0.02);
  });

  it("converts knots, degrees and the rudder limit", () => {
    expect(KNOTS_TO_MPS).toBeCloseTo(1852 / 3600, 12);
    expect(KNOTS_TO_MPS * MPS_TO_KNOTS).toBeCloseTo(1, 12);
    expect(180 * DEG_TO_RAD).toBeCloseTo(Math.PI, 12);
    expect(DEG_TO_RAD * RAD_TO_DEG).toBeCloseTo(1, 12);
    expect(MAX_RUDDER_RAD).toBeCloseTo((35 * Math.PI) / 180, 12);
  });
});
