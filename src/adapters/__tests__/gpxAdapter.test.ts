import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEA_STATE,
  TELEMETRY_FIELD_KEYS,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  isFiniteTelemetryFrame,
  type TelemetryDataset,
} from "@/contracts";
import {
  createBuiltinTrackGenerator,
  createCsvJsonParser,
  createSampleGpx,
  exportCsv,
  exportDataset,
  exportGpx,
  extractRawTable,
  parseGpx,
  suggestFieldMapping,
} from "../index";

const FLAT_SEA = { ...DEFAULT_SEA_STATE, waveHeightM: 0 };

describe("GPX 1.1 importer (pure TS, no DOMParser)", () => {
  it("parses bare GPX 1.1 trackpoints and derives missing motion, wind, and attitude fields", () => {
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Coastal test track -->
<gpx version="1.1" creator="test">
  <metadata><name>Harbor &amp; Bay</name></metadata>
  <trk><trkseg>
    <trkpt lon='120.400000' lat='36.050000'><time>2026-06-18T09:00:00Z</time></trkpt>
    <trkpt lat="36.050000" lon="120.400050"><time>2026-06-18T09:00:01Z</time></trkpt>
    <trkpt lat="36.050000" lon="120.400100"><time>2026-06-18T09:00:02Z</time></trkpt>
  </trkseg></trk>
</gpx>`;

    const report = parseGpx(gpx, { seaState: FLAT_SEA });
    expect(report.issues).toEqual([]);
    expect(report.dataset).not.toBeNull();
    const dataset = report.dataset!;
    expect(dataset.meta).toMatchObject({
      source: "imported-gpx",
      name: "Harbor & Bay",
      frameCount: 3,
      durationSec: 2,
    });
    expect(dataset.fieldProvenance).toMatchObject({
      timestampSec: "measured",
      x: "measured",
      z: "measured",
      sogMps: "derived",
      cogRad: "derived",
      headingRad: "derived",
      trueWindSpeedMps: "derived",
    });
    expect(dataset.frames[1]!.cogRad).toBeCloseTo(Math.PI / 2, 4);
    expect(dataset.frames[1]!.sogMps).toBeGreaterThan(3);
  });

  it("rejects empty and malformed GPX XML cleanly", () => {
    expect(parseGpx("  ").issues[0]?.code).toBe("empty");
    expect(parseGpx("<notgpx></notgpx>").issues[0]?.code).toBe("unreadable");
    expect(parseGpx("<gpx><trk></trk>").issues[0]?.code).toBe("unreadable");
    expect(parseGpx("<gpx><trk><trkseg></trkseg></trk></gpx>").issues[0]?.code).toBe("empty");
  });

  it("ships a valid deterministic createSampleGpx() fixture", () => {
    const sample = createSampleGpx();
    expect(createSampleGpx()).toBe(sample);
    const report = parseGpx(sample);
    expect(report.issues).toEqual([]);
    expect(report.dataset).not.toBeNull();
    expect(report.dataset!.meta.source).toBe("imported-gpx");
    expect(report.dataset!.meta.frameCount).toBe(91);
    expect(report.dataset!.meta.durationSec).toBeCloseTo(45, 6);
    expect(report.dataset!.frames.every(isFiniteTelemetryFrame)).toBe(true);
  });
});

describe("GPX & CSV exporters round-trip fidelity", () => {
  it("round-trips exportGpx -> parseGpx within < 1e-4 across all 20 canonical fields", () => {
    const builtin = createBuiltinTrackGenerator().generate(2026);
    const subset = {
      ...builtin,
      meta: {
        ...builtin.meta,
        name: 'Round-Trip <"Demo"> & Sail',
        frameCount: 40,
        durationSec: builtin.frames[39]!.timestampSec,
      },
      frames: builtin.frames.slice(0, 40),
    };

    const xml = exportGpx(subset);
    expect(xml).toContain('version="1.1"');
    expect(xml).toContain("&lt;&quot;Demo&quot;&gt; &amp; Sail");

    const restored = parseGpx(xml, { seaState: DEFAULT_SEA_STATE });
    expect(restored.issues).toEqual([]);
    expect(restored.dataset).not.toBeNull();
    const out = restored.dataset!;
    expect(out.meta.name).toBe(subset.meta.name);
    expect(out.frames).toHaveLength(subset.frames.length);

    subset.frames.forEach((orig, i) => {
      const got = out.frames[i]!;
      for (const key of TELEMETRY_FIELD_KEYS) {
        const diff = Math.abs(got[key] - orig[key]);
        expect(diff, `frame ${i} field ${key}: orig=${orig[key]} got=${got[key]}`).toBeLessThan(
          1e-4,
        );
      }
    });
  });

  it("round-trips exportCsv -> csvJsonAdapter cleanly with all 20 fields measured", () => {
    const builtin = createBuiltinTrackGenerator().generate(2026);
    const subset = {
      ...builtin,
      meta: { ...builtin.meta, frameCount: 25, durationSec: builtin.frames[24]!.timestampSec },
      frames: builtin.frames.slice(0, 25),
    };
    const csv = exportCsv(subset);
    const table = extractRawTable(csv, "csv");
    const mapping = suggestFieldMapping(table.headers, table.rows);
    const report = createCsvJsonParser().parseWithIssues(csv, "csv", mapping);
    expect(report.issues).toEqual([]);
    expect(report.dataset).not.toBeNull();
    const restored = report.dataset!;
    expect(restored.frames).toHaveLength(25);
    for (const key of TELEMETRY_FIELD_KEYS) {
      expect(restored.fieldProvenance[key]).toBe("measured");
    }
    subset.frames.forEach((orig, i) => {
      for (const key of TELEMETRY_FIELD_KEYS) {
        expect(Math.abs(restored.frames[i]![key] - orig[key])).toBeLessThan(1e-9);
      }
    });
  });

  it("dispatches json, csv, and gpx via exportDataset", () => {
    const builtin = createBuiltinTrackGenerator().generate(2026);
    const small = {
      ...builtin,
      meta: { ...builtin.meta, frameCount: 5, durationSec: builtin.frames[4]!.timestampSec },
      frames: builtin.frames.slice(0, 5),
    };
    expect(exportDataset(small, "json").startsWith("{")).toBe(true);
    expect(exportDataset(small, "csv")).toContain("timestampSec,x,y,z");
    expect(exportDataset(small, "gpx")).toContain("<gpx ");
  });

  it("carries sub-millisecond microsecond rounding cleanly to the next millisecond without malformed .0001000Z", () => {
    const dataset: TelemetryDataset = {
      meta: {
        id: "carry-test",
        name: "Carry Test",
        source: "recorded",
        durationSec: 0.0015,
        frameCount: 3,
        originGeo: { latDeg: 36.05, lonDeg: 120.4 },
      },
      fieldProvenance: createDefaultFieldProvenance("measured"),
      frames: [
        createNeutralTelemetryFrame({ timestampSec: 0 }),
        createNeutralTelemetryFrame({ timestampSec: 0.0009998, x: 1 }),
        createNeutralTelemetryFrame({ timestampSec: 0.0015, x: 2 }),
      ],
    };

    const xml = exportGpx(dataset, { startEpochMs: Date.UTC(2026, 5, 18, 9, 30, 0) });
    expect(xml).not.toContain(".0001000Z");
    expect(xml).toContain("<time>2026-06-18T09:30:00.001Z</time>");
    expect(xml).toContain("<time>2026-06-18T09:30:00.001500Z</time>");

    const parsed = parseGpx(xml, { seaState: FLAT_SEA });
    expect(parsed.issues).toEqual([]);
    expect(parsed.dataset?.frames[1]?.timestampSec).toBeCloseTo(0.001, 9);
  });

  it("preserves out-of-range numeric XML entities without throwing RangeError in parseGpx", () => {
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test">
  <metadata><name>OutOfRange &#9999999; &#x999999; &#65; &#x42;</name></metadata>
  <trk><trkseg>
    <trkpt lat="36.050000" lon="120.400000"><time>2026-06-18T09:00:00Z</time></trkpt>
    <trkpt lat="36.050010" lon="120.400010"><time>2026-06-18T09:00:01Z</time></trkpt>
  </trkseg></trk>
</gpx>`;

    const report = parseGpx(gpx, { seaState: FLAT_SEA });
    expect(report.issues).toEqual([]);
    expect(report.dataset).not.toBeNull();
    expect(report.dataset?.meta.name).toBe("OutOfRange &#9999999; &#x999999; A B");
  });
});
