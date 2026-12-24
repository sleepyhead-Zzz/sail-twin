import type { GeoCoord } from "./coordinates";

export const TELEMETRY_FIELD_KEYS = [
  "timestampSec",
  "x",
  "y",
  "z",
  "headingRad",
  "pitchRad",
  "rollRad",
  "sogMps",
  "cogRad",
  "vx",
  "vy",
  "vz",
  "trueWindSpeedMps",
  "trueWindDirRad",
  "apparentWindSpeedMps",
  "apparentWindAngleRad",
  "rudderAngleRad",
  "mainSailAngleRad",
  "jibSailAngleRad",
  "waveHeightM",
] as const;

export type TelemetryFieldKey = (typeof TELEMETRY_FIELD_KEYS)[number];
export type FieldSource = "measured" | "derived";
export type FieldProvenance = Readonly<Record<TelemetryFieldKey, FieldSource>>;
export type CanonicalTelemetryFrame = Readonly<Record<TelemetryFieldKey, number>>;

// TypeScript otherwise accepts readonly views as mutable copy destinations.
declare const writableFrame: unique symbol;
export type MutableTelemetryFrame = Record<TelemetryFieldKey, number> & {
  readonly [writableFrame]: true;
};
export type RawTelemetryRecord = Readonly<Record<string, string | number | null | undefined>>;
export type DatasetSourceKind = "builtin" | "recorded" | "imported-csv" | "imported-json";

export interface TelemetryDatasetMeta {
  readonly id: string;
  readonly name: string;
  readonly source: DatasetSourceKind;
  readonly durationSec: number;
  readonly frameCount: number;
  readonly originGeo: GeoCoord | null;
}

export interface TelemetryDataset {
  readonly meta: TelemetryDatasetMeta;
  readonly fieldProvenance: FieldProvenance;
  readonly frames: readonly CanonicalTelemetryFrame[];
}

export function createNeutralTelemetryFrame(
  overrides?: Partial<CanonicalTelemetryFrame>,
): MutableTelemetryFrame {
  const frame: Record<TelemetryFieldKey, number> = {
    timestampSec: 0,
    x: 0,
    y: 0,
    z: 0,
    headingRad: 0,
    pitchRad: 0,
    rollRad: 0,
    sogMps: 0,
    cogRad: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    trueWindSpeedMps: 0,
    trueWindDirRad: 0,
    apparentWindSpeedMps: 0,
    apparentWindAngleRad: 0,
    rudderAngleRad: 0,
    mainSailAngleRad: 0,
    jibSailAngleRad: 0,
    waveHeightM: 0,
    ...overrides,
  };
  return frame as MutableTelemetryFrame;
}

export function copyTelemetryFrame(
  target: MutableTelemetryFrame,
  source: CanonicalTelemetryFrame,
): void {
  for (let i = 0; i < TELEMETRY_FIELD_KEYS.length; i++) {
    const key = TELEMETRY_FIELD_KEYS[i]!;
    target[key] = source[key];
  }
}

export function createDefaultFieldProvenance(source: FieldSource = "derived"): FieldProvenance {
  const provenance = {} as Record<TelemetryFieldKey, FieldSource>;
  for (const key of TELEMETRY_FIELD_KEYS) provenance[key] = source;
  return provenance;
}

export function isFiniteTelemetryFrame(frame: CanonicalTelemetryFrame): boolean {
  return TELEMETRY_FIELD_KEYS.every((key) => Number.isFinite(frame[key]));
}
