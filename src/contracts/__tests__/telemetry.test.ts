import { describe, expect, it } from "vitest";
import {
  BOAT_NODE_NAMES,
  BOAT_RIG_DIMENSIONS,
  DEFAULT_AUTOPILOT_STATE,
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_PARAMS,
  DEG_TO_RAD,
  KNOTS_TO_MPS,
  MAX_RUDDER_RAD,
  MPS_TO_KNOTS,
  RAD_TO_DEG,
  SEA_STATE_PRESETS,
  TELEMETRY_FIELD_KEYS,
  copyTelemetryFrame,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  isFiniteTelemetryFrame,
  type CameraPreset,
  type SeaStatePresetId,
} from "../index";

describe("sloop geometry and sea state", () => {
  it("shares the rig anchors and named mesh slots", () => {
    expect(DEFAULT_SEA_STATE).toEqual({
      waveHeightM: 1.25,
      wavePeriodSec: 5.8,
      waveDirRad: Math.PI / 4,
    });
    expect(DEFAULT_WIND_PARAMS).toEqual({
      trueWindSpeedMps: 6,
      trueWindDirRad: Math.PI / 4,
    });
    expect(DEFAULT_AUTOPILOT_STATE).toEqual({ mode: "off", targetRad: 0 });
    const presets: readonly CameraPreset[] = ["chase", "stern", "cockpit", "overview"];
    expect(presets).toHaveLength(4);
    const presetIds: readonly SeaStatePresetId[] = ["calm", "moderate", "fresh", "storm"];
    expect(Object.keys(SEA_STATE_PRESETS)).toEqual(presetIds);
    expect(SEA_STATE_PRESETS).toEqual({
      calm: { id: "calm", trueWindSpeedMps: 3.5, waveHeightM: 0.45, wavePeriodSec: 4.5 },
      moderate: { id: "moderate", trueWindSpeedMps: 7.5, waveHeightM: 1.35, wavePeriodSec: 5.8 },
      fresh: { id: "fresh", trueWindSpeedMps: 12.5, waveHeightM: 2.3, wavePeriodSec: 6.8 },
      storm: { id: "storm", trueWindSpeedMps: 18.5, waveHeightM: 3.3, wavePeriodSec: 7.6 },
    });
    expect(BOAT_RIG_DIMENSIONS).toMatchObject({
      loaM: 11,
      bowZ: -5.5,
      sternZ: 5.5,
      beamM: 3.5,
      draftM: 2.1,
      freeboardM: 1.15,
      waterlineY: 0,
      displacementKg: 5800,
      mastHeightM: 15,
      mastBaseZ: -0.45,
      boomLengthM: 4.6,
      boomHeightM: 1.85,
      rudderAxisZ: 4.85,
      rudderDepthM: 1.45,
      forestayTackZ: -5.25,
      forestayTopY: 13.8,
    });
    expect(new Set(Object.values(BOAT_NODE_NAMES))).toEqual(
      new Set([
        "BoatRoot",
        "HullSlot",
        "HullMesh",
        "DeckAndFittings",
        "KeelMesh",
        "RudderPivot",
        "MastGroup",
        "BoomPivot",
        "MainSailMesh",
        "ForestayPivot",
        "JibSailMesh",
      ]),
    );
  });

  it("balances eight waterline stations around both axes", () => {
    const { buoyancyStations: stations, beamM, loaM } = BOAT_RIG_DIMENSIONS;
    expect(stations).toHaveLength(8);
    expect(new Set(stations.map((s) => s.id)).size).toBe(8);
    expect(new Set(stations.map((s) => s.z)).size).toBe(5);
    expect(stations.filter((s) => s.x === 0)).toHaveLength(2);
    for (const { x, y, z, weight } of stations) {
      expect(y).toBe(0);
      expect(Math.abs(x)).toBeLessThanOrEqual(beamM / 2);
      expect(Math.abs(z)).toBeLessThanOrEqual(loaM / 2);
      expect(weight).toBeGreaterThan(0);
      expect(stations.some((s) => s.x === -x && s.z === z && s.weight === weight)).toBe(true);
    }
    expect(stations.reduce((sum, s) => sum + s.weight, 0)).toBeCloseTo(1, 12);
    expect(stations.reduce((sum, s) => sum + s.z * s.weight, 0)).toBeCloseTo(0, 12);
  });
});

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
