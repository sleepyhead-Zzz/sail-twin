import {
  MAX_RUDDER_RAD,
  TELEMETRY_FIELD_KEYS,
  createDefaultFieldProvenance,
  isFiniteTelemetryFrame,
  type CanonicalTelemetryFrame,
  type TelemetryDataset,
  type TelemetryDatasetMeta,
  type TelemetryExporter,
} from "@/contracts";
import { MISSION_IDS } from "@/domain";

export type { TelemetryExporter } from "@/contracts";

const RECORDING_ROOT_KEYS = new Set(["meta", "fieldProvenance", "frames", "seaState"]);
const RECORDING_META_KEYS = new Set([
  "id",
  "name",
  "source",
  "originGeo",
  "frameCount",
  "durationSec",
  "seaState",
  "autoName",
  "courseId",
]);
const VALID_MISSION_IDS = new Set<string>(MISSION_IDS);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRecord(value: unknown, size: number): value is Record<string, unknown> {
  return isPlainObject(value) && Object.keys(value).length === size;
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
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

function validSeaState(seaState: unknown): boolean {
  return (
    isRecord(seaState, 3) &&
    typeof seaState.waveHeightM === "number" &&
    Number.isFinite(seaState.waveHeightM) &&
    seaState.waveHeightM >= 0 &&
    typeof seaState.wavePeriodSec === "number" &&
    Number.isFinite(seaState.wavePeriodSec) &&
    seaState.wavePeriodSec > 0 &&
    typeof seaState.waveDirRad === "number" &&
    Number.isFinite(seaState.waveDirRad) &&
    isBearing(seaState.waveDirRad)
  );
}

function validAutoName(autoName: unknown): boolean {
  if (!isPlainObject(autoName)) return false;
  if (typeof autoName.stamp !== "string" || !autoName.stamp.trim()) return false;
  if (autoName.kind === "recorded" || autoName.kind === "live") {
    return Object.keys(autoName).length === 2;
  }
  if (autoName.kind === "mission") {
    return (
      Object.keys(autoName).length === 3 &&
      typeof autoName.missionId === "string" &&
      VALID_MISSION_IDS.has(autoName.missionId)
    );
  }
  return false;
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
  if (!isPlainObject(value) || !hasOnlyKeys(value, RECORDING_ROOT_KEYS)) {
    throw new Error("Invalid recording");
  }
  const { meta, fieldProvenance, frames, seaState } = value;
  if (seaState !== undefined && !validSeaState(seaState)) {
    throw new Error("Invalid recording");
  }
  if (!Array.isArray(frames)) throw new Error("Invalid recording frames");
  if (
    !isPlainObject(meta) ||
    !hasOnlyKeys(meta, RECORDING_META_KEYS) ||
    meta.source !== "recorded" ||
    typeof meta.id !== "string" ||
    !meta.id.trim() ||
    typeof meta.name !== "string" ||
    !meta.name.trim() ||
    !validOrigin(meta.originGeo) ||
    meta.frameCount !== frames.length ||
    (meta.seaState !== undefined && !validSeaState(meta.seaState)) ||
    (meta.autoName !== undefined && !validAutoName(meta.autoName)) ||
    (meta.courseId !== undefined && (typeof meta.courseId !== "string" || !meta.courseId.trim()))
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
    seaState,
    autoName,
    courseId,
  }: Partial<
    Pick<TelemetryDatasetMeta, "id" | "name" | "originGeo" | "seaState" | "autoName" | "courseId">
  > = {},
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
      ...(seaState !== undefined ? { seaState: { ...seaState } } : {}),
      ...(autoName !== undefined ? { autoName: { ...autoName } } : {}),
      ...(courseId !== undefined ? { courseId } : {}),
    },
    fieldProvenance: createDefaultFieldProvenance("measured"),
    frames: normalized,
  } satisfies TelemetryDataset;
  assertRecording(dataset);
  return dataset;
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
