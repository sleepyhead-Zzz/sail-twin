import {
  MAX_RUDDER_RAD,
  TELEMETRY_FIELD_KEYS,
  createDefaultFieldProvenance,
  isFiniteTelemetryFrame,
  type CanonicalTelemetryFrame,
  type TelemetryDataset,
  type TelemetryDatasetMeta,
  type TelemetryExporter,
  type TelemetryRecorder,
} from "@/contracts";

export type { TelemetryExporter, TelemetryRecorder } from "@/contracts";

function isRecord(value: unknown, size: number): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === size
  );
}

function validOrigin(origin: unknown): boolean {
  return (
    origin === null ||
    (isRecord(origin, 2) &&
      typeof origin.latDeg === "number" &&
      Math.abs(origin.latDeg) <= 90 &&
      typeof origin.lonDeg === "number" &&
      Math.abs(origin.lonDeg) <= 180)
  );
}

function isFrame(value: unknown): value is CanonicalTelemetryFrame {
  if (!isRecord(value, TELEMETRY_FIELD_KEYS.length)) return false;
  const frame = value as CanonicalTelemetryFrame;
  return (
    isFiniteTelemetryFrame(frame) &&
    frame.sogMps >= 0 &&
    frame.trueWindSpeedMps >= 0 &&
    frame.apparentWindSpeedMps >= 0 &&
    isBearing(frame.headingRad) &&
    isBearing(frame.cogRad) &&
    isBearing(frame.trueWindDirRad) &&
    Math.abs(frame.apparentWindAngleRad) <= Math.PI &&
    Math.abs(frame.rudderAngleRad) <= MAX_RUDDER_RAD &&
    Math.abs(frame.rollRad) <= Math.PI / 2 &&
    Math.abs(frame.pitchRad) <= Math.PI / 2 &&
    Math.abs(frame.mainSailAngleRad) <= Math.PI / 2 &&
    Math.abs(frame.jibSailAngleRad) <= Math.PI / 2
  );
}

function isBearing(rad: number): boolean {
  return rad >= 0 && rad < 2 * Math.PI;
}

function assertRecording(value: unknown): asserts value is TelemetryDataset {
  if (!isRecord(value, 3)) throw new Error("Invalid recording");
  const { meta, fieldProvenance, frames } = value;
  if (!Array.isArray(frames)) throw new Error("Invalid recording frames");
  if (
    !isRecord(meta, 6) ||
    meta.source !== "recorded" ||
    typeof meta.id !== "string" ||
    !meta.id.trim() ||
    typeof meta.name !== "string" ||
    !meta.name.trim() ||
    !validOrigin(meta.originGeo) ||
    meta.frameCount !== frames.length
  ) {
    throw new Error("Invalid recording metadata");
  }
  if (
    !isRecord(fieldProvenance, TELEMETRY_FIELD_KEYS.length) ||
    !TELEMETRY_FIELD_KEYS.every((key) => fieldProvenance[key] === "measured")
  ) {
    throw new Error("Invalid recording provenance");
  }
  let elapsed = 0;
  for (const [index, frame] of frames.entries()) {
    if (!isFrame(frame)) throw new Error(`Invalid recording frame ${index}`);
    const time = frame.timestampSec;
    if (index === 0 ? time !== 0 : time < elapsed)
      throw new Error(`Invalid timestamp at frame ${index}`);
    elapsed = time;
  }
  if (meta.durationSec !== elapsed) throw new Error("Invalid recording duration");
}

export function buildRecordedDataset(
  frames: readonly CanonicalTelemetryFrame[],
  {
    id = "recorded",
    name = "Recorded simulation",
    originGeo = null,
  }: Partial<Pick<TelemetryDatasetMeta, "id" | "name" | "originGeo">> = {},
): TelemetryDataset {
  const start = frames[0]?.timestampSec ?? 0;
  const normalized = frames.map((frame) => {
    if (!Number.isFinite(frame.timestampSec)) throw new Error("Invalid recording timestamp");
    return { ...frame, timestampSec: frame.timestampSec - start };
  });
  const dataset = {
    meta: {
      id,
      name,
      source: "recorded",
      originGeo,
      frameCount: normalized.length,
      durationSec: normalized.at(-1)?.timestampSec ?? 0,
    },
    fieldProvenance: createDefaultFieldProvenance("measured"),
    frames: normalized,
  } satisfies TelemetryDataset;
  assertRecording(dataset);
  return dataset;
}

export function createTelemetryRecorder(): TelemetryRecorder {
  let frames: CanonicalTelemetryFrame[] | null = null;
  return {
    start() {
      frames = [];
    },
    append(frame) {
      frames?.push({ ...frame });
    },
    stop() {
      const dataset = buildRecordedDataset(frames ?? []);
      frames = null;
      return dataset;
    },
  };
}

export function exportJson(dataset: TelemetryDataset): string {
  if (dataset.meta.source === "recorded") assertRecording(dataset);
  // JSON.stringify loses the sign of -0. This object cannot occur in the
  // dataset schema, and quotes inside metadata strings are always escaped.
  const negativeZero = { $negativeZero: true };
  const json = JSON.stringify(dataset, (key, value: unknown) => {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error(`Nonfinite ${key}`);
    return Object.is(value, -0) ? negativeZero : value;
  });
  return json.replaceAll(JSON.stringify(negativeZero), "-0");
}

export function createTelemetryExporter(): TelemetryExporter {
  return { exportJson };
}

export function parseRecordedJson(json: string): TelemetryDataset {
  const dataset: unknown = JSON.parse(json);
  assertRecording(dataset);
  return dataset;
}
