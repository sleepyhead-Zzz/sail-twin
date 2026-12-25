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
  DEFAULT_SEA_STATE,
  DEFAULT_VIEW_MODE,
  DEFAULT_WIND_PARAMS,
  DEFAULT_WIND_VARIATION,
  DEG_TO_RAD,
  GRAVITY_MPS2,
  KNOTS_TO_MPS,
  MAX_RUDDER_RAD,
  MPS_TO_KNOTS,
  RAD_TO_DEG,
  SEA_STATE_PRESETS,
  SHARED_AUTO_NAME_PREFIXES,
  SHARED_COLLISION_KIND_LABELS,
  SHARED_COURSE_NAMES,
  SHARED_COURSE_PRESET_NAMES,
  SHARED_DATASET_LABELS,
  SHARED_DIMENSION_LABELS,
  SHARED_GRADE_LABELS,
  SHARED_MARK_LABELS,
  SHARED_MISSION_DESCS,
  SHARED_MISSION_DIFFICULTY,
  SHARED_MISSION_TITLES,
  SHARED_OBJECTIVE_LABELS,
  SHARED_OBSTACLE_LABELS,
  SHARED_PENALTY_LABELS,
  SHARED_REPORT_STRINGS,
  SHARED_UNIT_LABELS,
  SHARED_VESSEL_LABELS,
  TELEMETRY_FIELD_KEYS,
  composeWindFieldParams,
  copyCollisionEvent,
  copyTelemetryFrame,
  copyVesselPoseSnapshot,
  createDefaultFieldProvenance,
  createEmptyCollisionEvent,
  createEmptyForceBreakdown,
  createHarborObstacle,
  createNeutralTelemetryFrame,
  createNeutralVesselPoseSnapshot,
  getDatasetSeaState,
  isFiniteTelemetryFrame,
  normalizeLocale,
  resolveCollisionTargetLabel,
  resolveCourseName,
  resolveCourseNameById,
  resolveDatasetDisplayName,
  resolveGradeLabel,
  resolveMarkLabel,
  resolveObstacleLabel,
  resolveVesselName,
  type AppLocale,
  type AppMode,
  type CameraPreset,
  type DatasetAutoName,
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
    expect(DEFAULT_LAYER_VISIBILITY).toMatchObject({
      airflow: true,
      forceVectors: false,
      bowArc: true,
    });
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
    expect(GRAVITY_MPS2).toBe(9.80665);
  });

  it("supports M1 seaState resolution, multi-vessel pose snapshots, wind field, and course/collision contracts", () => {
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
    const dsTopSea: TelemetryDataset = { ...dsMetaSea, seaState: DEFAULT_SEA_STATE };
    expect(getDatasetSeaState(null)).toBeNull();
    expect(getDatasetSeaState(dsMetaSea)).toEqual(sea);
    expect(getDatasetSeaState(dsTopSea)).toEqual(DEFAULT_SEA_STATE);

    const poseA = createNeutralVesselPoseSnapshot({ vesselId: "ghost-1", active: true, x: 12 });
    const poseB = createNeutralVesselPoseSnapshot();
    copyVesselPoseSnapshot(poseB, poseA);
    expect(poseB).toStrictEqual(poseA);

    const windField = composeWindFieldParams(DEFAULT_WIND_PARAMS, DEFAULT_WIND_VARIATION);
    expect(windField).toEqual({ ...DEFAULT_WIND_PARAMS, ...DEFAULT_WIND_VARIATION });
    expect(DEFAULT_CURRENT_PARAMS).toEqual({ speedMps: 0, setDirRad: 0 });
    expect(DEFAULT_COURSE_SPEC.marks).toHaveLength(2);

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

describe("contracts i18n SSOT and resolvers", () => {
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

  it("keeps en and zh-CN shared tables structurally isomorphic and non-empty", () => {
    const tables = [
      SHARED_VESSEL_LABELS,
      SHARED_COURSE_PRESET_NAMES,
      SHARED_COURSE_NAMES,
      SHARED_MARK_LABELS,
      SHARED_OBSTACLE_LABELS,
      SHARED_DATASET_LABELS,
      SHARED_AUTO_NAME_PREFIXES,
      SHARED_MISSION_TITLES,
      SHARED_MISSION_DESCS,
      SHARED_MISSION_DIFFICULTY,
      SHARED_OBJECTIVE_LABELS,
      SHARED_DIMENSION_LABELS,
      SHARED_PENALTY_LABELS,
      SHARED_COLLISION_KIND_LABELS,
      SHARED_GRADE_LABELS,
      SHARED_REPORT_STRINGS,
    ] as const;

    for (const table of tables) {
      const enKeys = Object.keys(table.en).sort();
      const zhKeys = Object.keys(table["zh-CN"]).sort();
      expect(zhKeys).toEqual(enKeys);
      for (const key of enKeys) {
        expect((table.en as Record<string, string>)[key]!.trim().length).toBeGreaterThan(0);
        expect((table["zh-CN"] as Record<string, string>)[key]!.trim().length).toBeGreaterThan(0);
      }
    }

    expect(Object.keys(SHARED_MARK_LABELS.en)).toHaveLength(15);
    expect(Object.keys(SHARED_OBSTACLE_LABELS.en)).toHaveLength(9);
    expect(Object.keys(SHARED_DATASET_LABELS.en)).toHaveLength(7);
    expect(Object.keys(SHARED_OBJECTIVE_LABELS.en)).toHaveLength(11);
    expect(Object.keys(SHARED_DIMENSION_LABELS.en)).toHaveLength(5);

    expect(SHARED_UNIT_LABELS["zh-CN"]).toEqual({
      speed: { knots: "节", mps: "m/s", kmh: "km/h" },
      distanceNm: "海里",
      distanceM: "米",
      seconds: "秒",
      frames: "帧",
      magSuffix: "°磁",
      cardinals: { N: "北", E: "东", S: "南", W: "西" },
      colon: "：",
    });
    expect(SHARED_UNIT_LABELS.en).toEqual({
      speed: { knots: "kn", mps: "m/s", kmh: "km/h" },
      distanceNm: "nm",
      distanceM: "m",
      seconds: "s",
      frames: "frames",
      magSuffix: "°M",
      cardinals: { N: "N", E: "E", S: "S", W: "W" },
      colon: ": ",
    });
  });

  it("resolves vessels, grades, courses, marks, and obstacles while preserving custom renames", () => {
    expect(resolveVesselName("trainer-7m", "zh-CN")).toBe("7m 龙骨训练艇");
    expect(resolveVesselName("racer-11m", "en")).toBe("11m Racing Keelboat");
    expect(resolveVesselName("cruiser-13m", "zh-CN")).toBe("13m 远航巡航艇");

    expect(resolveGradeLabel("S", "zh-CN")).toBe("S");
    expect(resolveGradeLabel("Incomplete", "zh-CN")).toBe("未完赛");
    expect(resolveGradeLabel("Incomplete", "en")).toBe("Incomplete");

    expect(resolveCourseNameById("course-windward-leeward", "zh-CN")).toBe("上下风赛道");
    expect(resolveCourseNameById("windward-leeward", "en")).toBe("Windward-Leeward");
    expect(resolveCourseNameById("custom-bay", "zh-CN", "Qingdao Bay")).toBe("Qingdao Bay");
    expect(resolveCourseNameById("custom-bay", "en")).toBe("custom-bay");

    expect(
      resolveCourseName(
        { id: "course-windward-leeward", name: "Windward-Leeward Course" },
        "zh-CN",
      ),
    ).toBe("上下风赛道");
    expect(resolveCourseName({ id: "course-windward-leeward", name: "上下风赛道" }, "en")).toBe(
      "Windward-Leeward",
    );
    expect(
      resolveCourseName({ id: "course-windward-leeward", name: "Club Cup Heat 2" }, "zh-CN"),
    ).toBe("Club Cup Heat 2");
    expect(resolveCourseName(DEFAULT_COURSE_SPEC, "zh-CN")).toBe("开阔海域");

    expect(resolveMarkLabel({ id: "wl-windward", label: "Windward Mark" }, "zh-CN")).toBe("上风标");
    expect(resolveMarkLabel({ id: "wl-windward", label: "上风标" }, "en")).toBe("Windward Mark");
    expect(resolveMarkLabel({ id: "wl-windward", label: "North Pin" }, "zh-CN")).toBe("North Pin");
    expect(resolveMarkLabel({ id: "custom-m1", label: "Alpha" }, "zh-CN")).toBe("Alpha");

    expect(resolveObstacleLabel({ id: "bw-west", label: "West Breakwater" }, "zh-CN")).toBe(
      "西防波堤",
    );
    expect(resolveObstacleLabel({ id: "bw-west", label: "西防波堤" }, "en")).toBe(
      "West Breakwater",
    );
    expect(resolveObstacleLabel({ id: "bw-west", label: "Outer Wall" }, "zh-CN")).toBe(
      "Outer Wall",
    );
  });

  it("resolves collision targets cleanly without leaking raw built-in IDs", () => {
    const wlCourse = {
      id: "course-windward-leeward",
      name: "Windward-Leeward Course",
      marks: [{ ...DEFAULT_COURSE_SPEC.marks[0]!, id: "wl-windward", label: "Windward Mark" }],
      obstacles: [
        createHarborObstacle({
          id: "bw-west",
          label: "West Breakwater",
          kind: "breakwater",
          x: -88,
          z: 0,
          halfWidthM: 60,
          halfLengthM: 6,
          heightM: 7.5,
        }),
      ],
    };

    const zhBoundary = resolveCollisionTargetLabel(
      "boundary",
      "course-windward-leeward",
      wlCourse,
      "zh-CN",
    );
    const enBoundary = resolveCollisionTargetLabel(
      "boundary",
      "course-windward-leeward",
      wlCourse,
      "en",
    );
    expect(zhBoundary).toBe("上下风赛道安全边界");
    expect(zhBoundary).not.toContain("course-windward-leeward");
    expect(enBoundary).toBe("Windward-Leeward boundary");
    expect(enBoundary).not.toContain("course-windward-leeward");

    // Works even when course is null
    expect(resolveCollisionTargetLabel("boundary", "course-windward-leeward", null, "zh-CN")).toBe(
      "上下风赛道安全边界",
    );
    expect(resolveCollisionTargetLabel("buoy", "wl-windward", wlCourse, "zh-CN")).toBe("上风标");
    expect(resolveCollisionTargetLabel("buoy", "harbor-basin-mark", null, "zh-CN")).toBe(
      "港池转向标",
    );
    expect(resolveCollisionTargetLabel("breakwater", "bw-west", wlCourse, "zh-CN")).toBe(
      "西防波堤",
    );
    expect(resolveCollisionTargetLabel("dock", "dock-main", null, "zh-CN")).toBe("主游艇码头");
    expect(resolveCollisionTargetLabel("irons-stall", "irons", wlCourse, "zh-CN")).toBe("禁风区");
    expect(resolveCollisionTargetLabel("irons-stall", "irons", wlCourse, "en")).toBe("No-Go Zone");

    // Special replacement tokens like $& / $$ in custom course names must be preserved verbatim.
    expect(
      resolveCollisionTargetLabel(
        "boundary",
        "custom-1",
        { id: "custom-1", name: "Cup $& Final", marks: [], obstacles: [] },
        "en",
      ),
    ).toBe("Cup $& Final boundary");
    expect(
      resolveCollisionTargetLabel(
        "boundary",
        "custom-1",
        { id: "custom-1", name: "Cup $$ Final", marks: [], obstacles: [] },
        "zh-CN",
      ),
    ).toBe("Cup $$ Final安全边界");
  });

  it("resolves built-in, auto-named, and custom dataset display names", () => {
    expect(
      resolveDatasetDisplayName(
        { id: "builtin-2026", name: "Tack, beam reach and mark rounding", source: "builtin" },
        "zh-CN",
      ),
    ).toBe("迎风换舷、横风加速与绕标");
    expect(
      resolveDatasetDisplayName(
        { id: "demo-rival-2027", name: "Rival Yacht — Tactical Line", source: "builtin" },
        "zh-CN",
      ),
    ).toBe("对手船 — 战术对照航线");
    expect(
      resolveDatasetDisplayName(
        { id: "demo-rival-9999", name: "Rival Yacht — Tactical Line", source: "builtin" },
        "en",
      ),
    ).toBe("Rival Yacht — Tactical Line");
    expect(
      resolveDatasetDisplayName(
        {
          id: "coach-windward-leeward",
          name: "Coach Reference — Windward-Leeward Course",
          source: "builtin",
        },
        "zh-CN",
      ),
    ).toBe("教练参考 — 上下风绕标赛考核");
    expect(
      resolveDatasetDisplayName(
        { id: "test-track-dom", name: "DOM Test Track", source: "builtin" },
        "zh-CN",
      ),
    ).toBe("DOM Test Track");

    const recAuto: DatasetAutoName = { kind: "recorded", stamp: "14:22:05" };
    const liveAuto: DatasetAutoName = { kind: "live", stamp: "14:25:10" };
    const missionAuto: DatasetAutoName = {
      kind: "mission",
      missionId: "windward-leeward",
      stamp: "14:30:00",
    };

    expect(
      resolveDatasetDisplayName(
        { id: "rec-1", name: "fallback", source: "recorded", autoName: recAuto },
        "zh-CN",
      ),
    ).toBe("仿真录制 14:22:05");
    expect(
      resolveDatasetDisplayName(
        { id: "rec-1", name: "fallback", source: "recorded", autoName: recAuto },
        "en",
      ),
    ).toBe("Recorded simulation 14:22:05");
    expect(
      resolveDatasetDisplayName(
        { id: "live-1", name: "fallback", source: "recorded", autoName: liveAuto },
        "zh-CN",
      ),
    ).toBe("实时流 14:25:10");
    expect(
      resolveDatasetDisplayName(
        { id: "m-1", name: "fallback", source: "recorded", autoName: missionAuto },
        "zh-CN",
      ),
    ).toBe("上下风绕标赛考核 14:30:00");
    expect(
      resolveDatasetDisplayName(
        { id: "m-1", name: "fallback", source: "recorded", autoName: missionAuto },
        "en",
      ),
    ).toBe("Windward-Leeward Race 14:30:00");
    expect(
      resolveDatasetDisplayName(
        { id: "rec-renamed", name: "Qingdao Sea Trial", source: "recorded" },
        "zh-CN",
      ),
    ).toBe("Qingdao Sea Trial");
  });
});
