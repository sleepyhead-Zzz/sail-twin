import type { GeoCoord } from "./coordinates";
import type { MissionId } from "./training";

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
export type DatasetSourceKind =
  | "builtin"
  | "recorded"
  | "imported-csv"
  | "imported-json"
  | "imported-nmea"
  | "imported-gpx";

export interface DatasetSeaState {
  readonly waveHeightM: number;
  readonly wavePeriodSec: number;
  /** Meteorological COMING FROM bearing, clockwise from north in [0, 2π), like trueWindDirRad. */
  readonly waveDirRad: number;
}

export type DatasetAutoName =
  | { readonly kind: "recorded"; readonly stamp: string }
  | { readonly kind: "live"; readonly stamp: string }
  | { readonly kind: "mission"; readonly missionId: MissionId; readonly stamp: string };

export interface TelemetryDatasetMeta {
  readonly id: string;
  readonly name: string;
  readonly source: DatasetSourceKind;
  readonly durationSec: number;
  readonly frameCount: number;
  readonly originGeo: GeoCoord | null;
  /** Optional sea state captured with or associated to the dataset. */
  readonly seaState?: DatasetSeaState;
  /** Optional structured auto-generated name metadata so display titles follow locale changes. */
  readonly autoName?: DatasetAutoName;
  /** Optional id of the course this voyage was sailed on. */
  readonly courseId?: string;
}

export interface TelemetryDataset {
  readonly meta: TelemetryDatasetMeta;
  readonly fieldProvenance: FieldProvenance;
  readonly frames: readonly CanonicalTelemetryFrame[];
  /** Optional dataset-level sea state used by replay ocean rendering and HUD readouts. */
  readonly seaState?: DatasetSeaState;
}

export type CanonicalTelemetryDataset = TelemetryDataset;

/** Snapshot of one vessel's pose and rig state for multi-vessel / ghost-boat rendering. */
export interface VesselPoseSnapshot {
  readonly vesselId: string;
  readonly label: string;
  readonly color: string;
  readonly active: boolean;
  readonly timestampSec: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly headingRad: number;
  readonly pitchRad: number;
  readonly rollRad: number;
  readonly sogMps: number;
  readonly mainSailAngleRad: number;
  readonly jibSailAngleRad: number;
  readonly rudderAngleRad: number;
  readonly apparentWindAngleRad: number;
  readonly apparentWindSpeedMps: number;
}

declare const writableVesselPose: unique symbol;
export type MutableVesselPoseSnapshot = {
  -readonly [K in keyof VesselPoseSnapshot]: VesselPoseSnapshot[K];
} & {
  readonly [writableVesselPose]: true;
};

export function getDatasetSeaState(
  dataset: TelemetryDataset | null | undefined,
): DatasetSeaState | null {
  return dataset?.seaState ?? dataset?.meta.seaState ?? null;
}

export function createNeutralVesselPoseSnapshot(
  overrides?: Partial<VesselPoseSnapshot>,
): MutableVesselPoseSnapshot {
  return {
    vesselId: "",
    label: "",
    color: "#38bdf8",
    active: false,
    timestampSec: 0,
    x: 0,
    y: 0,
    z: 0,
    headingRad: 0,
    pitchRad: 0,
    rollRad: 0,
    sogMps: 0,
    mainSailAngleRad: 0,
    jibSailAngleRad: 0,
    rudderAngleRad: 0,
    apparentWindAngleRad: 0,
    apparentWindSpeedMps: 0,
    ...overrides,
  } as MutableVesselPoseSnapshot;
}

export function copyVesselPoseSnapshot(
  target: MutableVesselPoseSnapshot,
  source: VesselPoseSnapshot,
): void {
  target.vesselId = source.vesselId;
  target.label = source.label;
  target.color = source.color;
  target.active = source.active;
  target.timestampSec = source.timestampSec;
  target.x = source.x;
  target.y = source.y;
  target.z = source.z;
  target.headingRad = source.headingRad;
  target.pitchRad = source.pitchRad;
  target.rollRad = source.rollRad;
  target.sogMps = source.sogMps;
  target.mainSailAngleRad = source.mainSailAngleRad;
  target.jibSailAngleRad = source.jibSailAngleRad;
  target.rudderAngleRad = source.rudderAngleRad;
  target.apparentWindAngleRad = source.apparentWindAngleRad;
  target.apparentWindSpeedMps = source.apparentWindSpeedMps;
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
