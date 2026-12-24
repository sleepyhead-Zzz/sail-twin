import { describe, expect, it } from "vitest";
import {
  TELEMETRY_FIELD_KEYS,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type TelemetryExporter,
  type TelemetryRecorder,
} from "@/contracts";
import {
  buildRecordedDataset,
  createTelemetryExporter,
  createTelemetryRecorder,
  exportJson,
  parseRecordedJson,
} from "../index";

describe("telemetry recording", () => {
  it("accepts samples only between start and stop", () => {
    const recorder = createTelemetryRecorder();
    const sample = createNeutralTelemetryFrame();
    recorder.append(sample);
    expect(recorder.stop().frames).toHaveLength(0);
    recorder.start();
    recorder.append(sample);
    expect(recorder.stop().frames).toHaveLength(1);
    recorder.append(sample);
    expect(recorder.stop().frames).toHaveLength(0);
  });

  it("snapshots a reused live frame and round-trips every field including negative zero", () => {
    const recorder: TelemetryRecorder = createTelemetryRecorder();
    const exporter: TelemetryExporter = createTelemetryExporter();
    const live = createNeutralTelemetryFrame();
    recorder.start();
    const expected = [0, 0.125, 0.75].map((elapsed, i) => {
      TELEMETRY_FIELD_KEYS.forEach((key, j) => {
        live[key] = ((i + 1) * (j + 1)) / 1000;
      });
      live.timestampSec = 42 + elapsed;
      if (i === 0) live.vz = -0;
      const snapshot = { ...live, timestampSec: elapsed };
      recorder.append(live);
      return snapshot;
    });
    live.x = 99;
    const dataset = recorder.stop();
    expect(dataset.frames).toStrictEqual(expected);
    expect(dataset.meta).toMatchObject({
      source: "recorded",
      frameCount: dataset.frames.length,
      durationSec: 0.75,
    });
    expect(dataset.fieldProvenance).toStrictEqual(createDefaultFieldProvenance("measured"));
    const json = exporter.exportJson(dataset);
    expect(JSON.parse(json)).toStrictEqual(dataset);
    const restored = parseRecordedJson(json);
    expect(restored).toStrictEqual(dataset);
    expect(restored.frames[0]!.vz).toBe(-0);
  });

  it("normalizes timestamps without changing the input and preserves supplied metadata", () => {
    const frames = [12, 12.25, 14].map((timestampSec) =>
      createNeutralTelemetryFrame({ timestampSec, rollRad: -0 }),
    );
    const meta = {
      id: "run-1",
      name: 'Harbor trial {"$negativeZero":true}',
      originGeo: { latDeg: -0, lonDeg: 120 },
    };
    const dataset = buildRecordedDataset(frames, meta);
    expect(frames.map((f) => f.timestampSec)).toEqual([12, 12.25, 14]);
    expect(dataset.frames.map((f) => f.timestampSec)).toEqual([0, 0.25, 2]);
    expect(dataset.meta).toMatchObject({
      ...meta,
      source: "recorded",
      frameCount: 3,
      durationSec: 2,
    });
    expect(dataset.fieldProvenance).toStrictEqual(createDefaultFieldProvenance("measured"));
    expect(parseRecordedJson(exportJson(dataset))).toStrictEqual(dataset);
  });

  it("rejects invalid samples before they can be serialized as null", () => {
    const dataset = buildRecordedDataset([createNeutralTelemetryFrame()]);
    for (const x of [NaN, Infinity, -Infinity]) {
      const frame = createNeutralTelemetryFrame({ x });
      expect(() => buildRecordedDataset([frame])).toThrow(Error);
      expect(() => exportJson({ ...dataset, frames: [frame] })).toThrow(Error);
    }
  });

  it("allows an empty recording even after a previous session", () => {
    const recorder = createTelemetryRecorder();
    recorder.start();
    recorder.append(createNeutralTelemetryFrame());
    const first = recorder.stop();
    recorder.start();
    for (const dataset of [recorder.stop(), buildRecordedDataset([])]) {
      expect(dataset.frames).toStrictEqual([]);
      expect(dataset.meta).toMatchObject({ source: "recorded", frameCount: 0, durationSec: 0 });
      expect(parseRecordedJson(exportJson(dataset))).toStrictEqual(dataset);
    }
    expect(first.frames).toHaveLength(1);
  });
});

describe("recorded JSON validation", () => {
  it.each(["{", "null", "[]", "{}"])("rejects invalid input %s", (json) => {
    expect(() => parseRecordedJson(json)).toThrow(Error);
  });

  it("rejects corrupt metadata, provenance and frame structure", () => {
    const dataset = buildRecordedDataset([createNeutralTelemetryFrame()]);
    const { meta, fieldProvenance } = dataset;
    for (const patch of [
      { meta: null },
      { meta: { ...meta, id: 1 } },
      { meta: { ...meta, name: " " } },
      { meta: { ...meta, originGeo: undefined } },
      { meta: { ...meta, originGeo: { latDeg: 91, lonDeg: 0 } } },
      { meta: { ...meta, source: "builtin" } },
      { meta: { ...meta, frameCount: 2 } },
      { meta: { ...meta, durationSec: 1 } },
      { fieldProvenance: { ...fieldProvenance, x: undefined } },
      { fieldProvenance: { ...fieldProvenance, x: "unknown" } },
      { fieldProvenance: { ...fieldProvenance, x: "derived" } },
      { frames: {} },
      { frames: [null] },
    ]) {
      const json = JSON.stringify({ ...dataset, ...patch });
      expect(() => parseRecordedJson(json), JSON.stringify(patch)).toThrow(Error);
    }
  });

  it("requires a zero start and nondecreasing timestamps, allowing tied samples", () => {
    const samples = (times: number[]) =>
      times.map((timestampSec) => createNeutralTelemetryFrame({ timestampSec }));
    const dataset = buildRecordedDataset(samples([8, 9, 9, 10]));
    expect(parseRecordedJson(exportJson(dataset)).frames).toStrictEqual(samples([0, 1, 1, 2]));
    expect(() => buildRecordedDataset(samples([8, 10, 9]))).toThrow(Error);
    for (const times of [
      [1, 1, 1, 2],
      [0, 1, 0.5, 2],
    ]) {
      const json = JSON.stringify({ ...dataset, frames: samples(times) });
      expect(() => parseRecordedJson(json)).toThrow(Error);
    }
  });

  it("rejects missing, null and nonfinite values in every frame field", () => {
    const frame = createNeutralTelemetryFrame();
    const dataset = buildRecordedDataset([frame]);
    for (const key of TELEMETRY_FIELD_KEYS) {
      for (const value of [undefined, null, "overflow"]) {
        const json = JSON.stringify({ ...dataset, frames: [{ ...frame, [key]: value }] });
        // A valid JSON number that overflows to Infinity when parsed.
        const input = json.replace('"overflow"', "1e400");
        expect(() => parseRecordedJson(input), `${key} = ${value}`).toThrow(Error);
      }
    }
  });

  it("rejects finite values outside the canonical angular and speed ranges", () => {
    const frame = createNeutralTelemetryFrame();
    const dataset = buildRecordedDataset([frame]);
    for (const patch of [
      { headingRad: 2 * Math.PI },
      { cogRad: -0.1 },
      { trueWindDirRad: 7 },
      { pitchRad: -1.6 },
      { rollRad: 1.6 },
      { rudderAngleRad: 2 },
      { mainSailAngleRad: 2 },
      { jibSailAngleRad: -2 },
      { apparentWindAngleRad: 3.2 },
      { sogMps: -1 },
      { trueWindSpeedMps: -0.5 },
      { apparentWindSpeedMps: -0.1 },
    ]) {
      const json = JSON.stringify({ ...dataset, frames: [{ ...frame, ...patch }] });
      expect(() => parseRecordedJson(json), JSON.stringify(patch)).toThrow(Error);
    }
  });
});
