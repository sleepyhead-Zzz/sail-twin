import { describe, expect, it } from "vitest";
import {
  BOAT_NODE_NAMES,
  BOAT_RIG_DIMENSIONS,
  CAMERA_PRESETS,
  DEFAULT_AUTOPILOT_STATE,
  DEFAULT_COURSE_SPEC,
  DEFAULT_CURRENT_PARAMS,
  DEFAULT_LAYER_VISIBILITY,
  DEFAULT_LIVE_STREAM_STATS,
  DEFAULT_MAGNETIC_VARIATION_RAD,
  DEFAULT_PERSISTED_SETTINGS,
  DEFAULT_SEA_STATE,
  DEFAULT_VIEW_MODE,
  VIEW_MODE_LAYERS,
  DEFAULT_WIND_PARAMS,
  DEG_TO_RAD,
  GRAVITY_MPS2,
  KNOTS_TO_MPS,
  MAX_MAGNETIC_VARIATION_RAD,
  MAX_RUDDER_RAD,
  METERS_PER_NM,
  MIN_MAGNETIC_VARIATION_RAD,
  MPS_TO_KMH,
  MPS_TO_KNOTS,
  RAD_TO_DEG,
  SEA_STATE_PRESETS,
  TELEMETRY_FIELD_KEYS,
  copyCollisionEvent,
  copyTelemetryFrame,
  createDefaultFieldProvenance,
  createEmptyCollisionEvent,
  createEmptyForceBreakdown,
  createNeutralTelemetryFrame,
  createNeutralVesselPoseSnapshot,
  isFiniteTelemetryFrame,
  normalizeAngle2Pi,
  normalizeAnglePi,
  normalizeLocale,
  shortestAngleDelta,
  type AppLocale,
  type AppMode,
  type CameraPreset,
  type GraphicsQuality,
  type LiveStreamErrorCode,
  type LiveStreamErrorDetail,
  type ManeuverAssistKind,
  type PhysicsEngineStatus,
  type ReefLevel,
  type SeaStatePresetId,
  type TelemetryDataset,
  type VesselProfileId,
  type ViewMode,
  type WeatherPresetId,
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
    const presets: readonly CameraPreset[] = ["chase", "stern", "cockpit", "overview", "cinematic"];
    expect(CAMERA_PRESETS).toEqual(presets);
    const viewModes: readonly ViewMode[] = ["showcase", "pro"];
    expect(viewModes).toContain(DEFAULT_VIEW_MODE);
    const maneuverKinds: readonly ManeuverAssistKind[] = ["tack", "gybe"];
    expect(maneuverKinds).toHaveLength(2);
    expect(DEFAULT_LAYER_VISIBILITY).toBe(VIEW_MODE_LAYERS[DEFAULT_VIEW_MODE]);
    expect(VIEW_MODE_LAYERS.showcase).toMatchObject({ airflow: false, bowArc: false });
    expect(VIEW_MODE_LAYERS.pro).toMatchObject({ airflow: true, bowArc: true });
    expect(createEmptyForceBreakdown()).toEqual({
      sailDriveWorld: { x: 0, y: 0, z: 0 },
      sailSideWorld: { x: 0, y: 0, z: 0 },
      keelSideWorld: { x: 0, y: 0, z: 0 },
      apparentWindWorld: { x: 0, y: 0, z: 0 },
      active: false,
    });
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
        "RudderBladeMesh",
        "MastGroup",
        "MastMesh",
        "BoomPivot",
        "BoomMesh",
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

  it("exposes SI unit constants, angle primitives, and SI magnetic variation bounds", () => {
    expect(METERS_PER_NM).toBe(1852);
    expect(MPS_TO_KMH).toBe(3.6);
    expect(KNOTS_TO_MPS).toBeCloseTo(METERS_PER_NM / 3600, 12);
    expect(KNOTS_TO_MPS * MPS_TO_KNOTS).toBeCloseTo(1, 12);
    expect(180 * DEG_TO_RAD).toBeCloseTo(Math.PI, 12);
    expect(DEG_TO_RAD * RAD_TO_DEG).toBeCloseTo(1, 12);
    expect(MAX_RUDDER_RAD).toBeCloseTo((35 * Math.PI) / 180, 12);
    expect(GRAVITY_MPS2).toBe(9.80665);

    expect(MIN_MAGNETIC_VARIATION_RAD).toBeCloseTo(-30 * DEG_TO_RAD, 12);
    expect(MAX_MAGNETIC_VARIATION_RAD).toBeCloseTo(30 * DEG_TO_RAD, 12);
    expect(DEFAULT_MAGNETIC_VARIATION_RAD).toBe(0);
    expect(DEFAULT_PERSISTED_SETTINGS.magneticVariationRad).toBe(0);

    expect(Object.is(normalizeAngle2Pi(-0), 0)).toBe(true);
    expect(normalizeAngle2Pi(-Math.PI / 2)).toBeCloseTo((3 * Math.PI) / 2, 12);
    expect(normalizeAngle2Pi(2 * Math.PI)).toBe(0);
    expect(Object.is(normalizeAnglePi(-0), 0)).toBe(true);
    expect(normalizeAnglePi((3 * Math.PI) / 2)).toBeCloseTo(-Math.PI / 2, 12);
    expect(shortestAngleDelta(350 * DEG_TO_RAD, 10 * DEG_TO_RAD)).toBeCloseTo(20 * DEG_TO_RAD, 12);
    expect(shortestAngleDelta(10 * DEG_TO_RAD, 350 * DEG_TO_RAD)).toBeCloseTo(-20 * DEG_TO_RAD, 12);
  });

  it("supports M1 contracts: modes, vessels, seaState on meta, vessel poses, and collisions", () => {
    const modes: readonly AppMode[] = ["replay", "simulation", "training", "live"];
    const vessels: readonly VesselProfileId[] = ["trainer-7m", "racer-11m", "cruiser-13m"];
    const weathers: readonly WeatherPresetId[] = ["midday", "golden", "squall", "dusk"];
    const qualities: readonly GraphicsQuality[] = ["low", "medium", "high"];
    const reefs: readonly ReefLevel[] = [0, 1, 2];
    const statuses: readonly PhysicsEngineStatus[] = ["idle", "loading", "ready", "error"];
    expect(modes).toHaveLength(4);
    expect(vessels).toHaveLength(3);
    expect(weathers).toHaveLength(4);
    expect(qualities).toHaveLength(3);
    expect(reefs).toEqual([0, 1, 2]);
    expect(statuses).toHaveLength(4);

    const sea = { waveHeightM: 2.1, wavePeriodSec: 6.4, waveDirRad: 1.1 };
    const dsMetaSea: TelemetryDataset = {
      meta: {
        id: "m",
        name: "m",
        source: "imported-csv",
        durationSec: 0,
        frameCount: 0,
        originGeo: null,
        seaState: sea,
      },
      fieldProvenance: createDefaultFieldProvenance(),
      frames: [],
    };
    expect(dsMetaSea.meta.seaState).toEqual(sea);

    const poseA = createNeutralVesselPoseSnapshot({ vesselId: "ghost-1", active: true, x: 12 });
    expect(poseA.vesselId).toBe("ghost-1");
    expect(poseA.active).toBe(true);
    expect(poseA.x).toBe(12);

    expect(DEFAULT_CURRENT_PARAMS).toEqual({ speedMps: 0, setDirRad: 0 });
    expect(DEFAULT_COURSE_SPEC.marks).toHaveLength(2);
    expect(DEFAULT_COURSE_SPEC.boundary).toEqual({ centerX: 0, centerZ: 0, radiusM: 600 });

    const ev = createEmptyCollisionEvent();
    copyCollisionEvent(ev, {
      kind: "buoy",
      targetId: "mark-windward",
      impactSpeedMps: 3.2,
      timestampSec: 15,
      worldX: -9.5,
      worldZ: -23.5,
    });
    expect(ev.kind).toBe("buoy");
    expect(ev.targetId).toBe("mark-windward");
    expect(ev.impactSpeedMps).toBe(3.2);
  });
});

describe("contracts i18n primitives", () => {
  it("normalizes locales and initializes structured live error defaults", () => {
    const locales: readonly AppLocale[] = ["zh-CN", "en"];
    expect(locales).toHaveLength(2);
    expect(normalizeLocale("zh-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh")).toBe("zh-CN");
    expect(normalizeLocale("ZH-Hant")).toBe("zh-CN");
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("")).toBe("en");
    expect(normalizeLocale(undefined)).toBe("en");
    expect(normalizeLocale(null)).toBe("en");

    expect(DEFAULT_LIVE_STREAM_STATS.lastErrorDetail).toBeNull();
    const errorCodes: readonly LiveStreamErrorCode[] = [
      "url-required",
      "unsupported-scheme",
      "invalid-url",
      "ws-unavailable",
      "simulated-protocol-mismatch",
      "ws-construct-failed",
      "ws-close-failed",
      "transport-error",
      "connection-closed",
    ];
    const detail: LiveStreamErrorDetail = { code: errorCodes[1]!, params: { scheme: "http:" } };
    expect(detail.code).toBe("unsupported-scheme");
  });
});
