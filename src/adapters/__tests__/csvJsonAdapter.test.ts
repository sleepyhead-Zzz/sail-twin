import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEA_STATE,
  DEG_TO_RAD,
  EARTH_RADIUS_M,
  KNOTS_TO_MPS,
  MAX_RUDDER_RAD,
  TELEMETRY_FIELD_KEYS,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  isFiniteTelemetryFrame,
  type CanonicalTelemetryFrame,
  type FieldMappingSpec,
  type TelemetryDataset,
  type TelemetryFieldKey,
  type TelemetryParser,
} from "@/contracts";
import {
  createWaveFieldSampler,
  createWindModel,
  headingToForwardXZ,
  headingToStarboardXZ,
} from "@/domain";
import {
  buildRecordedDataset,
  createBuiltinTrackGenerator,
  createCsvJsonParser,
  createSampleDirtyCsv,
  createSampleGpx,
  createSampleNmea,
  detectCsvDelimiter,
  detectTelemetryFormat,
  exportJson,
  extractRawTable,
  inspectTelemetryAsync,
  MAX_TELEMETRY_FILE_BYTES,
  parseTelemetryAsync,
  suggestFieldMapping,
  type TelemetryImportReport,
} from "../index";

const FLAT_SEA = { ...DEFAULT_SEA_STATE, waveHeightM: 0 };
const flat = createCsvJsonParser({ seaState: FLAT_SEA });
const wavy = createCsvJsonParser();

type Row = Partial<Record<TelemetryFieldKey | "lat" | "lon", string | number | null>>;

/** Imports rows whose keys already are canonical names, with lat and lon as the geo columns. */
function importRows(
  rows: readonly Row[],
  units: FieldMappingSpec["units"] = {},
  parser = flat,
): TelemetryImportReport {
  const present = new Set(rows.flatMap((row) => Object.keys(row)));
  const columns = Object.fromEntries(
    TELEMETRY_FIELD_KEYS.filter((key) => present.has(key)).map((key) => [key, key]),
  );
  return parser.parseWithIssues(JSON.stringify(rows), "json", {
    columns,
    latColumn: "lat",
    lonColumn: "lon",
    units,
  });
}

function accept(report: TelemetryImportReport): TelemetryDataset {
  expect(report.dataset).not.toBeNull();
  return report.dataset!;
}

function framesOf(...args: Parameters<typeof importRows>): readonly CanonicalTelemetryFrame[] {
  return accept(importRows(...args)).frames;
}

const codes = ({ issues }: TelemetryImportReport) => issues.map(({ code }) => code);

function expectCanonical({ meta, frames }: TelemetryDataset): void {
  expect(meta.frameCount).toBe(frames.length);
  expect(frames.length).toBeGreaterThan(0);
  expect(frames[0]!.timestampSec).toBe(0);
  expect(meta.durationSec).toBe(frames.at(-1)!.timestampSec);
  let previousSec = 0;
  for (const [i, frame] of frames.entries()) {
    expect(Object.keys(frame).toSorted()).toEqual([...TELEMETRY_FIELD_KEYS].toSorted());
    for (const key of TELEMETRY_FIELD_KEYS)
      expect(Number.isFinite(frame[key]), `frame ${i} ${key} = ${frame[key]}`).toBe(true);
    expect(frame.timestampSec).toBeGreaterThanOrEqual(previousSec);
    previousSec = frame.timestampSec;
    for (const key of ["headingRad", "cogRad", "trueWindDirRad"] as const) {
      expect(frame[key]).toBeGreaterThanOrEqual(0);
      expect(frame[key]).toBeLessThan(2 * Math.PI);
    }
    for (const key of ["pitchRad", "rollRad", "mainSailAngleRad", "jibSailAngleRad"] as const)
      expect(Math.abs(frame[key])).toBeLessThanOrEqual(Math.PI / 2);
    expect(Math.abs(frame.apparentWindAngleRad)).toBeLessThanOrEqual(Math.PI);
    expect(Math.abs(frame.rudderAngleRad)).toBeLessThanOrEqual(MAX_RUDDER_RAD);
    for (const key of ["sogMps", "trueWindSpeedMps", "apparentWindSpeedMps"] as const)
      expect(frame[key]).toBeGreaterThanOrEqual(0);
  }
}

/** A boat moving in a straight line at a constant velocity. */
function straight(vx: number, vz: number, extra: Row = {}, count = 4): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    timestampSec: i * 0.5,
    x: vx * i * 0.5,
    z: vz * i * 0.5,
    ...extra,
  }));
}

describe("extractRawTable", () => {
  it("reads RFC 4180 quoting, a BOM, CRLF, padded headers and trailing blank lines", () => {
    const text =
      '\uFEFF time , "note, long" ,x\r\n1,"a ""b"", c",2\r\n2,"two\r\nlines",3\r\n\r\n  \r\n';
    expect(extractRawTable(text, "csv")).toEqual({
      headers: ["time", "note, long", "x"],
      rows: [
        { time: "1", "note, long": 'a "b", c', x: "2" },
        { time: "2", "note, long": "two\r\nlines", x: "3" },
      ],
      unreadable: false,
    });
  });

  it("accepts bare LF and CR line ends and a last line without one", () => {
    for (const eol of ["\n", "\r"])
      expect(extractRawTable(["t,x", "1,2", "3,4"].join(eol), "csv").rows).toEqual([
        { t: "1", x: "2" },
        { t: "3", x: "4" },
      ]);
  });

  it("keeps repeated headers apart and skips unnamed columns", () => {
    const table = extractRawTable("t,speed,speed,\n1,2,3,4\n", "csv");
    expect(table.headers).toEqual(["t", "speed", "speed (2)"]);
    expect(table.rows[0]).toMatchObject({ speed: "2", "speed (2)": "3" });
  });

  it("never renames a repeated header onto one the file already uses", () => {
    const { headers, rows } = extractRawTable("t,x,x,x (2)\n1,2,3,4\n", "csv");
    expect(headers).toHaveLength(4);
    expect(new Set(headers).size).toBe(4);
    expect(headers.map((header) => rows[0]![header])).toEqual(["1", "2", "3", "4"]);
  });

  it("leaves unnamed columns out of the rows and never reads a field from one", () => {
    const text = "t,,x,z,\n0,7,1,2,9\n1,7,2,2,9\n";
    expect(extractRawTable(text, "csv").rows[0]).toEqual({ t: "0", x: "1", z: "2" });
    const { dataset, issues } = flat.parseWithIssues(text, "csv", {
      columns: { timestampSec: "t", x: "x", z: "z", sogMps: "" },
      units: {},
    });
    expect(dataset!.fieldProvenance.sogMps).toBe("derived");
    expect(dataset!.frames[0]!.sogMps).toBeCloseTo(1, 9);
    expect(issues.filter(({ field }) => field === "sogMps")).toEqual([]);
  });

  it("reads JSON arrays, wrapper objects and NDJSON alike", () => {
    const rows = [
      { t: 0, x: 1 },
      { t: 1, x: null, extra: "a" },
    ];
    const json = JSON.stringify(rows);
    const inputs = [
      json,
      `{"frames":${json}}`,
      `{"meta":{},"records":${json}}`,
      `{"data":${json}}`,
      `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    ];
    for (const input of inputs)
      expect(extractRawTable(input, "json"), input).toEqual({
        headers: ["t", "x", "extra"],
        rows,
        unreadable: false,
      });
  });

  it("turns nested JSON values into missing cells", () => {
    expect(extractRawTable('[{"a":{"b":1},"c":[1],"d":true}]', "json").rows).toEqual([
      { a: null, c: null, d: null },
    ]);
  });

  it.each([
    ["csv", 't,x\n1,"never closed\n2,3'],
    ["json", "{"],
    ["json", "[1, 2]"],
    ["json", '"text"'],
    ["json", '{"t":0}\n{"t":'],
  ] as const)("flags malformed %s: %s", (format, text) => {
    expect(extractRawTable(text, format)).toEqual({ headers: [], rows: [], unreadable: true });
    const report = flat.parseWithIssues(text, format, { columns: {}, units: {} });
    expect(report.dataset).toBeNull();
    expect(codes(report)).toEqual(["unreadable"]);
  });

  it.each([
    ["csv", ""],
    ["csv", "t,x\n"],
    ["json", " \n"],
    ["json", "[]"],
    ["json", '{"frames":[]}'],
  ] as const)("reports an empty %s file: %j", (format, text) => {
    const report = flat.parseWithIssues(text, format, { columns: {}, units: {} });
    expect(report.dataset).toBeNull();
    expect(report.issues).toEqual([{ severity: "error", code: "empty", rows: 0, firstRow: 0 }]);
  });
});

describe("suggestFieldMapping", () => {
  it("recognizes marine logger headers and the units written in them", () => {
    const headers = ["Date/Time", "Lat", "Lng", "SOG (kn)", "COG °", "HDG", "Heel", "TWS", "TWD"];
    const row = Object.fromEntries(headers.map((header) => [header, "1"]));
    expect(suggestFieldMapping(headers, [{ ...row, "Date/Time": "2026-06-18T09:30:00Z" }])).toEqual(
      {
        columns: {
          timestampSec: "Date/Time",
          sogMps: "SOG (kn)",
          cogRad: "COG °",
          headingRad: "HDG",
          rollRad: "Heel",
          trueWindSpeedMps: "TWS",
          trueWindDirRad: "TWD",
        },
        latColumn: "Lat",
        lonColumn: "Lng",
        units: { angle: "deg", speed: "knots", time: "iso" },
      },
    );
  });

  it("maps every canonical name to itself in SI", () => {
    const { columns, units } = suggestFieldMapping(TELEMETRY_FIELD_KEYS, [
      createNeutralTelemetryFrame(),
    ]);
    expect(columns).toEqual(Object.fromEntries(TELEMETRY_FIELD_KEYS.map((key) => [key, key])));
    expect(units).toEqual({ angle: "rad", speed: "mps", time: "sec" });
  });

  it.each([
    [["speed_kmh"], { speed_kmh: 20 }, { speed: "kmh" }],
    [["speed (km/h)"], { "speed (km/h)": 20 }, { speed: "kmh" }],
    [["speed m/s"], { "speed m/s": 4 }, { speed: "mps" }],
    [["sog"], { sog: 4 }, { speed: "knots" }],
    [["sog", "vx"], { sog: 4, vx: 1 }, { speed: "mps" }],
    [["heading"], { heading: 270 }, { angle: "deg" }],
    [["heading"], { heading: 3.1 }, { angle: "rad" }],
    [["heading_deg"], { heading_deg: 3.1 }, { angle: "deg" }],
    [["time"], { time: 1_781_775_000_000 }, { time: "ms" }],
    [["time"], { time: "1781775000" }, { time: "sec" }],
    [["time_ms"], { time_ms: 250 }, { time: "ms" }],
  ])("infers units from %j and %j", (headers, row, expected) => {
    expect(suggestFieldMapping(headers, [row]).units).toMatchObject(expected);
  });

  it("leaves unknown headers unmapped", () => {
    const mapping = suggestFieldMapping(["foo", "battery_v"], [{ foo: 1, battery_v: 12 }]);
    expect(mapping.columns).toEqual({});
    expect(mapping).not.toHaveProperty("latColumn");
  });
});

describe("§4.1 position", () => {
  it("projects fixes around the first one, east to +X and north to -Z", () => {
    const [lat, lon] = [36, 120];
    const report = importRows([
      { timestampSec: 0, lat, lon },
      { timestampSec: 100, lat, lon: lon + 0.001 },
      { timestampSec: 200, lat: lat + 0.001, lon },
    ]);
    const { frames, meta, fieldProvenance } = accept(report);
    const metres = EARTH_RADIUS_M * 0.001 * DEG_TO_RAD;
    expect(metres).toBeCloseTo(111.195, 3);
    expect(frames[0]).toMatchObject({ x: 0, z: 0 });
    expect(frames[1]!.x).toBeCloseTo(metres * Math.cos(36 * DEG_TO_RAD), 6);
    expect(frames[1]!.z).toBeCloseTo(0, 9);
    expect(frames[2]!.x).toBeCloseTo(0, 9);
    expect(frames[2]!.z).toBeCloseTo(-metres, 6);
    expect(meta.originGeo).toEqual({ latDeg: lat, lonDeg: lon });
    expect(fieldProvenance).toMatchObject({ x: "measured", z: "measured" });
    expect(report.issues).toEqual([]);
  });

  it("prefers local coordinates and has no geographic origin without fixes", () => {
    const { frames, meta } = accept(importRows(straight(3, -4)));
    expect(frames.map(({ x, z }) => [x, z])).toEqual([
      [0, 0],
      [1.5, -2],
      [3, -4],
      [4.5, -6],
    ]);
    expect(meta.originGeo).toBeNull();
  });

  it("keeps rows that only have a fix on the same chart as local coordinates", () => {
    const { frames, meta } = accept(
      importRows([
        { timestampSec: 0, x: null, z: null, lat: 36, lon: 120 },
        { timestampSec: 100, x: 500, z: -200, lat: 36.001, lon: 120 },
        { timestampSec: 200, x: 500, z: -300, lat: null, lon: null },
      ]),
    );
    const metres = EARTH_RADIUS_M * 0.001 * DEG_TO_RAD;
    expect(frames[0]!.x).toBeCloseTo(500, 6);
    expect(frames[0]!.z).toBeCloseTo(-200 + metres, 6);
    expect(frames[2]).toMatchObject({ x: 500, z: -300 });
    expect(meta.originGeo!.latDeg).toBeCloseTo(36.001 - (0.001 * 200) / metres, 9);
  });

  it("rejects rows with neither position as errors, wherever the values fail", () => {
    const report = importRows([
      { timestampSec: 0, lat: 36, lon: 120 },
      { timestampSec: 1, lat: null, lon: null },
      { timestampSec: 2, lat: 91, lon: 120 },
      { timestampSec: 3, lat: 36, lon: "181" },
      { timestampSec: 4, lat: "n/a", lon: 120 },
      { timestampSec: 5, x: 3, lat: 36, lon: "" },
      { timestampSec: 6, lat: 36, lon: 120 },
    ]);
    expect(accept(report).frames.map(({ timestampSec }) => timestampSec)).toEqual([0, 6]);
    expect(report.issues).toEqual([
      { severity: "error", code: "position-missing", rows: 5, firstRow: 2 },
    ]);
  });

  it("returns no dataset when no row has a position", () => {
    const report = importRows([{ timestampSec: 0, lat: null, lon: null }]);
    expect(report.dataset).toBeNull();
    expect(codes(report)).toEqual(["position-missing", "no-valid-rows"]);
  });

  it("requires mapped time and position columns", () => {
    const text = "t,x,z\n0,1,2\n";
    const none = flat.parseWithIssues(text, "csv", { columns: {}, units: {} });
    expect(none.dataset).toBeNull();
    expect(codes(none)).toEqual(["time-unmapped", "position-unmapped"]);
    const half = { columns: { timestampSec: "t", x: "x" }, latColumn: "z", units: {} };
    expect(codes(flat.parseWithIssues(text, "csv", half))).toEqual(["position-unmapped"]);
  });
});

describe("§4.2 timestamps", () => {
  it.each([
    ["sec", [1_781_775_000, 1_781_775_000.25, 1_781_775_002]],
    ["ms", [1_781_775_000_000, 1_781_775_000_250, 1_781_775_002_000]],
    ["iso", ["2026-06-18T09:30:00Z", "2026-06-18T09:30:00.250Z", "2026-06-18T09:30:02Z"]],
    ["iso", ["2026-06-18T17:30:00+08:00", "2026-06-18T09:30:00.250Z", "2026-06-18T02:30:02-0700"]],
    ["iso", ["2026-06-18 09:30", "2026-06-18 09:30:00.25", "2026-06-18 09:30:02"]],
  ] as const)("rebases %s stamps to zero: %j", (time, stamps) => {
    const report = importRows(
      stamps.map((timestampSec) => ({ timestampSec, x: 0, z: 0 })),
      { time },
    );
    expect(accept(report).frames.map(({ timestampSec }) => timestampSec)).toEqual([0, 0.25, 2]);
    expect(accept(report).meta.durationSec).toBe(2);
    expect(report.issues).toEqual([]);
  });

  it("drops rows whose clock jumps back, keeps ties and never lets a dropped row set the pace", () => {
    const report = importRows(
      [10, 11, 5, 6, 11, 12].map((timestampSec, x) => ({ timestampSec, x, z: 0 })),
    );
    expect(accept(report).frames.map(({ timestampSec, x }) => [timestampSec, x])).toEqual([
      [0, 0],
      [1, 1],
      [1, 4],
      [2, 5],
    ]);
    expect(report.issues).toEqual([
      { severity: "warning", code: "time-regressed", rows: 2, firstRow: 3 },
    ]);
  });

  it("drops unreadable stamps with a warning", () => {
    const seconds = importRows(
      ["", null, "soon", "Infinity", 3].map((timestampSec) => ({ timestampSec, x: 0, z: 0 })),
    );
    expect(accept(seconds).frames).toHaveLength(1);
    expect(seconds.issues).toEqual([
      { severity: "warning", code: "time-invalid", rows: 4, firstRow: 1 },
    ]);
    // Date.parse alone would read some of these as dates.
    const iso = importRows(
      [12, "12", "2026-13-40T00:00:00Z"].map((timestampSec) => ({ timestampSec, x: 0, z: 0 })),
      { time: "iso" },
    );
    expect(iso.dataset).toBeNull();
    expect(codes(iso)).toEqual(["no-valid-rows", "time-invalid"]);
  });
});

describe("§4.3 velocity, SOG and COG", () => {
  it("uses central differences inside and one-sided ones at the ends", () => {
    const frames = framesOf([
      { timestampSec: 0, x: 0, z: 0 },
      { timestampSec: 1, x: 1, z: -2 },
      { timestampSec: 3, x: 9, z: -4 },
      { timestampSec: 4, x: 10, z: -10 },
    ]);
    expect(frames.map(({ vx }) => vx)).toEqual([1, 3, 3, 1]);
    [-2, -4 / 3, -8 / 3, -6].forEach((vz, i) => expect(frames[i]!.vz).toBeCloseTo(vz, 12));
    for (const { vx, vz, sogMps, cogRad } of frames) {
      expect(sogMps).toBe(Math.hypot(vx, vz));
      expect(cogRad).toBeCloseTo(Math.atan2(vx, -vz), 12);
    }
  });

  it.each([
    ["north", 0, -3, 0],
    ["east", 3, 0, Math.PI / 2],
    ["south", 0, 3, Math.PI],
    ["west", -3, 0, 1.5 * Math.PI],
  ])("reads a course to the %s", (_, vx, vz, cogRad) => {
    for (const frame of framesOf(straight(vx, vz))) {
      expect(frame.sogMps).toBeCloseTo(3, 12);
      expect(frame.cogRad).toBeCloseTo(cogRad, 12);
    }
  });

  it("projects SOG along the heading when positions are stationary and both are measured", () => {
    const headingRad = 2.1;
    const frames = framesOf(straight(0, 0, { sogMps: 4, headingRad }));
    for (const frame of frames) {
      expect(frame.vx).toBeCloseTo(4 * Math.sin(headingRad), 12);
      expect(frame.vz).toBeCloseTo(-4 * Math.cos(headingRad), 12);
      expect(frame.cogRad).toBeCloseTo(headingRad, 12);
    }
  });

  it("derives unmeasured COG from real GPS/position displacement instead of overwriting with heading", () => {
    // Boat pointing due east (90 deg) with 10 deg leeway -> actual GPS course over ground is 100 deg.
    const headingRad = 90 * DEG_TO_RAD;
    const gpsCog = 100 * DEG_TO_RAD;
    const speedMps = 4;
    const dir = headingToForwardXZ(gpsCog);
    const startLat = 36.05;
    const startLon = 120.4;
    const cosLat0 = Math.cos(startLat * DEG_TO_RAD);
    const mPerDeg = EARTH_RADIUS_M * DEG_TO_RAD;
    const rows = Array.from({ length: 6 }, (_, i) => {
      const t = i * 1;
      const x = speedMps * dir.x * t;
      const z = speedMps * dir.z * t;
      return {
        timestampSec: t,
        lat: startLat - z / mPerDeg,
        lon: startLon + x / (mPerDeg * cosLat0),
        sogMps: speedMps,
        headingRad,
      };
    });
    const report = importRows(rows);
    const dataset = accept(report);
    expect(dataset.fieldProvenance.cogRad).toBe("derived");
    expect(dataset.fieldProvenance.headingRad).toBe("measured");
    for (const frame of dataset.frames) {
      expect(frame.headingRad).toBeCloseTo(headingRad, 6);
      expect(Math.abs(frame.cogRad - gpsCog)).toBeLessThan(0.02);
      expect(frame.sogMps).toBeCloseTo(speedMps, 6);
    }
  });

  it("stays finite across tied timestamps and for a single row", () => {
    const tied = framesOf(
      [0, 0, 1, 1, 1, 2].map((timestampSec, i) => ({ timestampSec, x: i, z: 0 })),
    );
    expect(tied.map(({ vx }) => vx)).toEqual([2, 2, 2, 2, 2, 1]);
    const dataset = accept(importRows([{ timestampSec: 7, x: 5, z: 5 }]));
    expectCanonical(dataset);
    expect(dataset.meta.durationSec).toBe(0);
    expect(dataset.frames[0]).toMatchObject({ vx: 0, vz: 0, sogMps: 0, cogRad: 0, vy: 0 });
  });

  it.each([
    ["mps", 1],
    ["knots", 1852 / 3600],
    ["kmh", 1 / 3.6],
  ] as const)("converts every speed column from %s", (speed, factor) => {
    const row = {
      vx: 3,
      vy: -1,
      vz: -4,
      sogMps: 5,
      trueWindSpeedMps: 10,
      apparentWindSpeedMps: 12,
    };
    for (const frame of framesOf(straight(0, 0, row), { speed }))
      for (const [key, value] of Object.entries(row))
        expect(frame[key as keyof typeof row]).toBeCloseTo(value * factor, 12);
  });
});

describe("§4.4 heading", () => {
  it("follows COG above 0.2 m/s and holds the last heading below it, starting at zero", () => {
    // Speeds are measured so that differencing cannot blur the threshold.
    const frames = framesOf(
      [
        [0.1, 0],
        [0.2, 0],
        [0.21, 0],
        [0, 3],
        [-0.1, 0],
        [-3, 0],
      ].map(([vx, vz], i) => ({ timestampSec: i, x: 0, z: 0, vx: vx!, vz: vz! })),
    );
    [0, 0, Math.PI / 2, Math.PI, Math.PI, 1.5 * Math.PI].forEach((heading, i) =>
      expect(frames[i]!.headingRad).toBeCloseTo(heading, 12),
    );
  });

  it("holds the last measured heading through a gap at rest", () => {
    const { frames, fieldProvenance } = accept(
      importRows(
        [1.2, null, null].map((headingRad, i) => ({ timestampSec: i, x: 0, z: 0, headingRad })),
      ),
    );
    expect(frames.map(({ headingRad }) => headingRad)).toEqual([1.2, 1.2, 1.2]);
    expect(fieldProvenance.headingRad).toBe("derived");
  });

  it("wraps measured angles into their canonical turn", () => {
    const [frame] = framesOf(
      straight(0, 0, {
        headingRad: -90,
        cogRad: 360,
        trueWindDirRad: 405,
        apparentWindAngleRad: 300,
        rollRad: 350,
      }),
      { angle: "deg" },
    );
    expect(frame!.headingRad).toBeCloseTo(1.5 * Math.PI, 12);
    expect(frame!.cogRad).toBe(0);
    expect(frame!.trueWindDirRad).toBeCloseTo(Math.PI / 4, 12);
    expect(frame!.apparentWindAngleRad).toBeCloseTo(-Math.PI / 3, 12);
    expect(frame!.rollRad).toBeCloseTo(-10 * DEG_TO_RAD, 12);
  });
});

describe("§4.5 and §4.6 wind", () => {
  it("falls back to the demonstration wind and marks it derived", () => {
    const { frames, fieldProvenance } = accept(importRows(straight(2, 0)));
    for (const frame of frames) {
      expect(frame.trueWindSpeedMps).toBe(6);
      expect(frame.trueWindDirRad).toBe(Math.PI / 4);
      expect(frame.trueWindDirRad).toBeCloseTo(0.7854, 4);
    }
    expect(fieldProvenance).toMatchObject({
      trueWindSpeedMps: "derived",
      trueWindDirRad: "derived",
    });
  });

  it("gives a boat at rest the true wind, seen from its bow", () => {
    const [frame] = framesOf(
      straight(0, 0, { headingRad: 0.5, trueWindSpeedMps: 9, trueWindDirRad: 1.3 }),
    );
    expect(frame!.apparentWindSpeedMps).toBeCloseTo(9, 12);
    expect(frame!.apparentWindAngleRad).toBeCloseTo(0.8, 12);
  });

  it("subtracts the boat's velocity from the wind's", () => {
    // Heading east at 4 m/s in a 3 m/s northerly: 5 m/s from the port bow.
    const [frame] = framesOf(
      straight(4, 0, { headingRad: Math.PI / 2, trueWindSpeedMps: 3, trueWindDirRad: 0 }),
    );
    expect(frame!.apparentWindSpeedMps).toBeCloseTo(5, 12);
    expect(frame!.apparentWindAngleRad).toBeCloseTo(-Math.atan2(3, 4), 12);
  });
});

describe("§4.7 sail trim", () => {
  it("sheets to leeward, wider as the wind draws aft, with the jib tighter than the main", () => {
    for (const side of [1, -1]) {
      let previous = 0;
      for (const angle of [0.2, 0.8, 1.5, 2.4, Math.PI]) {
        const [frame] = framesOf(straight(0, 0, { apparentWindAngleRad: side * angle }));
        const { mainSailAngleRad: main, jibSailAngleRad: jib } = frame!;
        expect(Math.sign(main)).toBe(-side);
        expect(Math.sign(jib)).toBe(-side);
        expect(Math.abs(main)).toBeGreaterThan(previous);
        expect(Math.abs(main)).toBeLessThanOrEqual(Math.PI / 2);
        expect(Math.abs(jib)).toBeLessThan(Math.abs(main));
        previous = Math.abs(main);
      }
    }
  });

  it("matches the simulator's trim curve", () => {
    const apparentWindAngleRad = -1.1;
    const [frame] = framesOf(straight(0, 0, { apparentWindAngleRad }));
    expect(frame).toMatchObject(createWindModel().computeAutoSailTrim(apparentWindAngleRad));
  });
});

describe("§4.8 rudder", () => {
  const turning = (ratePerSec: number, sogMps: number, start = 0) =>
    framesOf(
      Array.from({ length: 5 }, (_, i) => ({
        timestampSec: i,
        x: 0,
        z: 0,
        sogMps,
        headingRad: start + ratePerSec * i,
      })),
    );

  it("is proportional to yaw rate over speed, positive for a turn to starboard", () => {
    const slow = turning(0.05, 4)[2]!.rudderAngleRad;
    expect(slow).toBeGreaterThan(0);
    expect(turning(0.1, 4)[2]!.rudderAngleRad).toBeCloseTo(2 * slow, 12);
    expect(turning(0.05, 2)[2]!.rudderAngleRad).toBeCloseTo(2 * slow, 12);
    expect(turning(-0.05, 4, 1)[2]!.rudderAngleRad).toBeCloseTo(-slow, 12);
  });

  it("takes the short way through north", () => {
    const steady = turning(0.05, 4)[2]!.rudderAngleRad;
    for (const { rudderAngleRad } of turning(0.05, 4, 2 * Math.PI - 0.1))
      expect(rudderAngleRad).toBeCloseTo(steady, 9);
  });

  it("clamps at the stops and stays bounded at rest", () => {
    for (const sogMps of [1, 0]) {
      expect(turning(1, sogMps)[2]!.rudderAngleRad).toBe(MAX_RUDDER_RAD);
      expect(turning(-1, sogMps, 5)[2]!.rudderAngleRad).toBe(-MAX_RUDDER_RAD);
    }
  });
});

describe("§4.9 and §4.10 heave and attitude", () => {
  it("lies level on a flat calm", () => {
    const { frames, fieldProvenance } = accept(
      importRows(straight(3, 0, { trueWindSpeedMps: 0, apparentWindSpeedMps: 0 })),
    );
    for (const frame of frames) {
      for (const key of ["y", "vy", "waveHeightM", "pitchRad", "rollRad"] as const)
        expect(frame[key], key).toBeCloseTo(0, 15);
    }
    for (const key of ["y", "vy", "waveHeightM", "pitchRad", "rollRad"] as const)
      expect(fieldProvenance[key]).toBe("derived");
  });

  it("rides the wave field: heave on the surface, pitch along it, roll across it", () => {
    const frames = framesOf(
      straight(3, -2, { trueWindSpeedMps: 7, trueWindDirRad: 5 }, 40),
      {},
      wavy,
    );
    const waves = createWaveFieldSampler();
    frames.forEach((frame, i) => {
      const { x, z, timestampSec, headingRad } = frame;
      const wave = waves.sample(x, z, timestampSec, DEFAULT_SEA_STATE);
      const forward = headingToForwardXZ(headingRad);
      const starboard = headingToStarboardXZ(headingRad);
      expect(frame.y).toBe(wave.elevationM);
      expect(frame.waveHeightM).toBe(wave.elevationM);
      const bowSlope = wave.slopeX * forward.x + wave.slopeZ * forward.z;
      expect(Math.tan(frame.pitchRad)).toBeCloseTo(bowSlope, 12);
      const crossSlope = wave.slopeX * starboard.x + wave.slopeZ * starboard.z;
      const calm = accept(
        importRows([
          {
            timestampSec: 0,
            x: 0,
            z: 0,
            apparentWindSpeedMps: frame.apparentWindSpeedMps,
            apparentWindAngleRad: frame.apparentWindAngleRad,
          },
        ]),
      ).frames[0]!;
      // Water rising to starboard tips the mast to port.
      expect(Math.sign(frame.rollRad - calm.rollRad)).toBe(-Math.sign(crossSlope));
      if (i > 0 && i < frames.length - 1)
        expect(frame.vy).toBeCloseTo(frames[i + 1]!.y - frames[i - 1]!.y, 12);
    });
    expect(Math.max(...frames.map(({ y }) => Math.abs(y)))).toBeGreaterThan(0.05);
  });

  it("heels to leeward, harder in more wind and never past 35 degrees", () => {
    const heel = (apparentWindSpeedMps: number, apparentWindAngleRad: number) =>
      framesOf(straight(0, 0, { apparentWindSpeedMps, apparentWindAngleRad }))[0]!.rollRad;
    expect(heel(6, 1)).toBeLessThan(0);
    expect(heel(6, -1)).toBe(-heel(6, 1));
    expect(heel(9, 1)).toBeLessThan(heel(6, 1));
    expect(heel(60, 1.5)).toBe(-35 * DEG_TO_RAD);
    expect(heel(60, -1.5)).toBe(35 * DEG_TO_RAD);
  });
});

describe("provenance", () => {
  const measured = createBuiltinTrackGenerator()
    .generate()
    .frames.slice(0, 20)
    .map((frame) => ({ ...frame, timestampSec: frame.timestampSec + 3 }));

  it("calls a column measured only when every row is", () => {
    const complete = importRows(measured);
    expect(accept(complete).fieldProvenance).toEqual(createDefaultFieldProvenance("measured"));
    expect(complete.issues).toEqual([]);

    const fillable = TELEMETRY_FIELD_KEYS.filter(
      (key) => !["timestampSec", "x", "z"].includes(key),
    );
    for (const key of fillable) {
      const gappy = importRows(measured.map((row, i) => (i === 7 ? { ...row, [key]: "" } : row)));
      expect(accept(gappy).fieldProvenance, key).toEqual({
        ...createDefaultFieldProvenance("measured"),
        [key]: "derived",
      });
      expect(gappy.issues).toEqual([
        { severity: "warning", code: "cells-derived", field: key, rows: 1, firstRow: 8 },
      ]);
      expectCanonical(accept(gappy));
    }
  });

  it("marks everything but time and position derived for a bare track, without warnings", () => {
    const report = importRows(straight(2, 1), {}, wavy);
    expect(accept(report).fieldProvenance).toEqual({
      ...createDefaultFieldProvenance("derived"),
      timestampSec: "measured",
      x: "measured",
      z: "measured",
    });
    expect(report.issues).toEqual([]);
    expectCanonical(accept(report));
  });

  it("derives cells outside the canonical domain instead of passing them on", () => {
    for (const row of [
      { sogMps: -1 },
      { trueWindSpeedMps: "1e300" },
      { rudderAngleRad: 0.7 },
      { pitchRad: 2 },
    ] satisfies Row[]) {
      const report = importRows(straight(1, 0, row));
      const [field] = Object.keys(row);
      expect(report.issues).toEqual([
        { severity: "warning", code: "cells-derived", field, rows: 4, firstRow: 1 },
      ]);
      expect(accept(report).fieldProvenance).toHaveProperty(field!, "derived");
      expectCanonical(accept(report));
    }
  });

  it("refuses a dataset whose derivation overflows", () => {
    const report = importRows([
      { timestampSec: 0, x: 0, z: 0 },
      { timestampSec: "1e-320", x: 1e6, z: 0 },
    ]);
    expect(report.dataset).toBeNull();
    expect(codes(report)).toContain("not-finite");
  });
});

describe("order of magnitude", () => {
  it("flags degrees read as radians, and nothing within one turn", () => {
    const rows = [5, 6.28, 45, -200].map((headingRad, i) => ({
      timestampSec: i,
      x: 0,
      z: 0,
      headingRad,
    }));
    const wrong = importRows(rows, { angle: "rad" });
    expect(wrong.issues).toEqual([
      { severity: "warning", code: "angle-magnitude", field: "headingRad", rows: 2, firstRow: 3 },
    ]);
    expectCanonical(accept(wrong));
    expect(importRows(rows, { angle: "deg" }).issues).toEqual([]);
  });

  it("flags speeds no sailing boat reaches, measured or differenced", () => {
    const fast = (sogMps: number) => codes(importRows(straight(0, 0, { sogMps })));
    expect(fast(35)).toEqual([]);
    expect(fast(35.1)).toEqual(["speed-magnitude"]);
    // Seconds declared as milliseconds.
    expect(codes(importRows(straight(3, 0), { time: "ms" }))).toEqual(["speed-magnitude"]);
  });

  it("flags millisecond epochs read as seconds", () => {
    const rows = [1_781_775_000_000, 1_781_775_000_500].map((timestampSec) => ({
      timestampSec,
      x: 0,
      z: 0,
    }));
    expect(importRows(rows, { time: "sec" }).issues).toEqual([
      {
        severity: "warning",
        code: "time-magnitude",
        field: "timestampSec",
        rows: 2,
        firstRow: 1,
      },
    ]);
    expect(importRows(rows, { time: "ms" }).issues).toEqual([]);
  });
});

describe("whole files", () => {
  function importSuggested(text: string, format: "csv" | "json"): TelemetryImportReport {
    const { headers, rows } = extractRawTable(text, format);
    return wavy.parseWithIssues(text, format, suggestFieldMapping(headers, rows));
  }

  it("brings an exported recording back bit for bit, fully measured and without issues", () => {
    const { frames } = createBuiltinTrackGenerator().generate();
    const recorded = buildRecordedDataset([
      ...frames.slice(0, 200),
      createNeutralTelemetryFrame({ timestampSec: 60, vz: -0, headingRad: -0, rollRad: -0 }),
    ]);
    const report = importSuggested(exportJson(recorded), "json");
    const dataset = accept(report);
    expect(dataset.frames).toStrictEqual(recorded.frames);
    expect(dataset.frames.at(-1)!.vz).toBe(-0);
    expect(dataset.fieldProvenance).toEqual(createDefaultFieldProvenance("measured"));
    expect(dataset.meta).toMatchObject({ source: "imported-json", durationSec: 60 });
    expect(report.issues).toEqual([]);
  });

  it("imports the sample with its two dirty rows reported and its gaps derived", () => {
    const text = createSampleDirtyCsv();
    expect(createSampleDirtyCsv()).toBe(text);
    const { headers, rows } = extractRawTable(text, "csv");
    expect(suggestFieldMapping(headers, rows)).toEqual({
      columns: {
        timestampSec: "UTC Time",
        sogMps: "SOG (kn)",
        cogRad: "COG (deg)",
        headingRad: "HDG (deg)",
        trueWindSpeedMps: "TWS (kn)",
        trueWindDirRad: "TWD (deg)",
      },
      latColumn: "Latitude",
      lonColumn: "Longitude",
      units: { angle: "deg", speed: "knots", time: "iso" },
    });

    const report = importSuggested(text, "csv");
    const dataset = accept(report);
    expectCanonical(dataset);
    expect(report.rowCount).toBe(93);
    expect(dataset.meta).toMatchObject({ source: "imported-csv", frameCount: 91, durationSec: 45 });
    expect(report.issues).toEqual([
      { severity: "error", code: "position-missing", rows: 1, firstRow: expect.any(Number) },
      { severity: "warning", code: "time-regressed", rows: 1, firstRow: expect.any(Number) },
    ]);
    const derived = TELEMETRY_FIELD_KEYS.filter(
      (key) => dataset.fieldProvenance[key] === "derived",
    );
    expect(derived).toEqual([
      "y",
      "pitchRad",
      "rollRad",
      "vx",
      "vy",
      "vz",
      "apparentWindSpeedMps",
      "apparentWindAngleRad",
      "rudderAngleRad",
      "mainSailAngleRad",
      "jibSailAngleRad",
      "waveHeightM",
    ]);

    // The fixes agree with the logged speed, so the replayed boat does not slide.
    dataset.frames.slice(1).forEach((frame, i) => {
      const before = dataset.frames[i]!;
      const travelled = Math.hypot(frame.x - before.x, frame.z - before.z);
      expect(travelled / 0.5).toBeCloseTo(before.sogMps, 0);
    });
    expect(dataset.frames[0]!.sogMps).toBeCloseTo(5.82 * KNOTS_TO_MPS, 1);
    // Wind over the port side all along, so the boat heels to starboard.
    for (const { apparentWindAngleRad, rollRad, mainSailAngleRad } of dataset.frames) {
      expect(apparentWindAngleRad).toBeLessThan(0);
      expect(rollRad).toBeGreaterThan(0);
      expect(mainSailAngleRad).toBeGreaterThan(0);
    }
  });

  it("warns as soon as the sample's degrees are declared as radians", () => {
    const text = createSampleDirtyCsv();
    const { headers, rows } = extractRawTable(text, "csv");
    const mapping = suggestFieldMapping(headers, rows);
    const report = wavy.parseWithIssues(text, "csv", {
      ...mapping,
      units: { ...mapping.units, angle: "rad" },
    });
    const flagged = report.issues.filter(({ code }) => code === "angle-magnitude");
    expect(flagged.map(({ field }) => field).toSorted()).toEqual([
      "cogRad",
      "headingRad",
      "trueWindDirRad",
    ]);
  });

  it("implements TelemetryParser with readable messages that name the field and row", () => {
    const parser: TelemetryParser = createCsvJsonParser({ name: "harbor.csv" });
    const { dataset, warnings, errors } = parser.parse(
      "t,x,z,sog\n0,0,0,1\n1,,,1\n2,2,0,\n",
      "csv",
      { columns: { timestampSec: "t", x: "x", z: "z", sogMps: "sog" }, units: {} },
    );
    expect(dataset!.meta).toMatchObject({ name: "harbor.csv", frameCount: 2 });
    expect(errors).toEqual(["position-missing: 1 row(s), first at data row 2"]);
    expect(warnings).toEqual(["cells-derived (sogMps): 1 row(s), first at data row 3"]);
  });
});

describe("M2 CSV upgrades: delimiters, comments, per-column units, antimeridian, and worker client", () => {
  it("auto-detects semicolon and tab delimiters and skips leading # comment metadata lines", () => {
    const semiCsv = [
      "# Exported by B&G Zeus",
      "# Vessel: Racer 11m",
      "time;x;z;sog;note",
      "0;0;0;5;wind, gusty",
      "1;3;0;5;clear",
    ].join("\n");
    expect(detectCsvDelimiter(semiCsv)).toBe(";");
    const semiTable = extractRawTable(semiCsv, "csv");
    expect(semiTable.headers).toEqual(["time", "x", "z", "sog", "note"]);
    expect(semiTable.rows).toHaveLength(2);
    expect(semiTable.rows[0]).toMatchObject({ time: "0", sog: "5", note: "wind, gusty" });

    const tsv = ["# comment", "time\tx\tz\tsog", "0\t0\t0\t4", "1\t2\t0\t4"].join("\r\n");
    expect(detectCsvDelimiter(tsv)).toBe("\t");
    const tsvTable = extractRawTable(tsv, "csv");
    expect(tsvTable.headers).toEqual(["time", "x", "z", "sog"]);
    expect(tsvTable.rows).toHaveLength(2);

    const onlyComments = "# only metadata\n# no header\n";
    const emptyReport = flat.parseWithIssues(onlyComments, "csv", { columns: {}, units: {} });
    expect(emptyReport.dataset).toBeNull();
    expect(codes(emptyReport)).toEqual(["empty"]);
  });

  it("applies per-column unit overrides (columnUnits) over global units", () => {
    const csv = [
      "time_ms,x,z,sog_kn,tws_mps,hdg_deg,roll_rad",
      "1000,0,0,10,8,90,-0.25",
      "2000,5,0,10,8,90,-0.25",
    ].join("\n");
    const table = extractRawTable(csv, "csv");
    const suggested = suggestFieldMapping(table.headers, table.rows);
    expect(suggested.units).toMatchObject({ speed: "knots", angle: "deg", time: "ms" });
    expect(suggested.columnUnits).toEqual({
      trueWindSpeedMps: "mps",
      rollRad: "rad",
    });

    const report = flat.parseWithIssues(csv, "csv", suggested);
    const dataset = accept(report);
    expect(report.issues).toEqual([]);
    expect(dataset.frames[0]!.sogMps).toBeCloseTo(10 * KNOTS_TO_MPS, 9);
    expect(dataset.frames[0]!.trueWindSpeedMps).toBeCloseTo(8, 9);
    expect(dataset.frames[0]!.headingRad).toBeCloseTo(Math.PI / 2, 9);
    expect(dataset.frames[0]!.rollRad).toBeCloseTo(-0.25, 9);
    expect(dataset.frames[1]!.timestampSec).toBeCloseTo(1, 9);
  });

  it("handles ±180° antimeridian crossings cleanly without a globe-spanning jump", () => {
    const lat = 0;
    const report = importRows([
      { timestampSec: 0, lat, lon: 179.999 },
      { timestampSec: 100, lat, lon: -179.999 },
    ]);
    const dataset = accept(report);
    const expectedDx = EARTH_RADIUS_M * 0.002 * DEG_TO_RAD;
    expect(dataset.frames[0]!.x).toBeCloseTo(0, 6);
    expect(dataset.frames[1]!.x).toBeCloseTo(expectedDx, 3);
    expect(dataset.frames[1]!.x).toBeGreaterThan(0);
    expect(dataset.frames[1]!.x).toBeLessThan(300);
    expect(dataset.frames[1]!.cogRad).toBeCloseTo(Math.PI / 2, 4);
  });

  it("detects formats, parses asynchronously via workerClient fallback, and enforces 50 MB size limit", async () => {
    expect(detectTelemetryFormat("voyage.gpx")).toBe("gpx");
    expect(detectTelemetryFormat("track.nmea")).toBe("nmea");
    expect(detectTelemetryFormat("dump.ndjson")).toBe("json");
    expect(detectTelemetryFormat("export.tsv")).toBe("csv");
    expect(detectTelemetryFormat("unknown.dat", createSampleGpx())).toBe("gpx");
    expect(detectTelemetryFormat("unknown.dat", createSampleNmea())).toBe("nmea");

    const inspected = await inspectTelemetryAsync({
      text: createSampleDirtyCsv(),
      format: "csv",
    });
    expect(inspected.tooLarge).toBe(false);
    expect(inspected.detectedDelimiter).toBe(",");
    expect(inspected.suggestedMapping).not.toBeNull();

    const parsedCsv = await parseTelemetryAsync({
      text: createSampleDirtyCsv(),
      format: "csv",
      name: "demo.csv",
    });
    expect(parsedCsv.dataset?.meta.frameCount).toBe(91);

    const parsedNmea = await parseTelemetryAsync({
      text: createSampleNmea(),
      format: "nmea",
    });
    expect(parsedNmea.dataset?.meta.source).toBe("imported-nmea");

    const parsedGpx = await parseTelemetryAsync({
      text: createSampleGpx(),
      format: "gpx",
    });
    expect(parsedGpx.dataset?.meta.source).toBe("imported-gpx");

    const tooLargeInspect = await inspectTelemetryAsync({
      text: "t,x,z\n0,0,0\n",
      format: "csv",
      byteSize: MAX_TELEMETRY_FILE_BYTES + 1,
    });
    expect(tooLargeInspect.tooLarge).toBe(true);

    const tooLargeParse = await parseTelemetryAsync({
      text: "t,x,z\n0,0,0\n",
      format: "csv",
      byteSize: MAX_TELEMETRY_FILE_BYTES + 1,
    });
    expect(tooLargeParse.dataset).toBeNull();
    expect(tooLargeParse.issues).toEqual([
      { severity: "error", code: "file-too-large", rows: 0, firstRow: 0 },
    ]);
  });

  it("preserves null gaps on sparse SOG/COG/Heading rows and derives finite kinematics without NaN", () => {
    const csv = [
      "t,x,z,sog,cog,hdg",
      "0,0,0,5,90,88",
      "1,5,0,,,",
      "2,10,0,5,,90",
      "3,10,0,4,,",
    ].join("\n");
    const table = extractRawTable(csv, "csv");
    const report = flat.parseWithIssues(csv, "csv", {
      columns: {
        timestampSec: "t",
        x: "x",
        z: "z",
        sogMps: "sog",
        cogRad: "cog",
        headingRad: "hdg",
      },
      units: { speed: "mps", angle: "deg", time: "sec" },
    });
    expect(table.rows).toHaveLength(4);
    const dataset = accept(report);
    expect(dataset.frames).toHaveLength(4);
    expect(dataset.frames.every(isFiniteTelemetryFrame)).toBe(true);
    expect(dataset.fieldProvenance).toMatchObject({
      sogMps: "derived",
      cogRad: "derived",
      headingRad: "derived",
    });
    // Row 2 has missing sog/cog/hdg: velocity & COG derive cleanly from eastbound displacement (5 m/s, 90 deg)
    expect(dataset.frames[1]!.sogMps).toBeCloseTo(5, 6);
    expect(dataset.frames[1]!.cogRad).toBeCloseTo(Math.PI / 2, 6);
    expect(dataset.frames[1]!.headingRad).toBeCloseTo(Math.PI / 2, 6);
    // Row 3 has measured sog (5) & hdg (90 deg) but missing cog: projects along eastbound track displacement
    expect(dataset.frames[2]!.sogMps).toBeCloseTo(5, 6);
    expect(dataset.frames[2]!.vx).toBeCloseTo(5, 6);
    expect(dataset.frames[2]!.vz).toBeCloseTo(0, 6);
    // Row 4 is stationary with measured sog (4) and missing cog/hdg: falls back cleanly without NaN
    expect(dataset.frames[3]!.sogMps).toBeCloseTo(4, 6);
    expect(dataset.frames[3]!.cogRad).toBeCloseTo(0, 6);
  });
});
