import type {
  CanonicalTelemetryFrame,
  TelemetryDataset,
  TelemetryDatasetMeta,
  TelemetryFieldKey,
} from "./telemetry";

export type TelemetryFormat = "csv" | "json" | "nmea" | "gpx";
export type ExportFormat = "json" | "csv" | "gpx";

export type InputAngleUnit = "rad" | "deg";
export type InputSpeedUnit = "mps" | "knots" | "kmh";
export type InputTimestampUnit = "sec" | "ms" | "iso";
export type FieldUnitOverride = InputAngleUnit | InputSpeedUnit | InputTimestampUnit;

export interface GeoMappingColumns {
  readonly latColumn?: string;
  readonly lonColumn?: string;
}

export interface FieldMappingSpec extends GeoMappingColumns {
  readonly columns: Partial<Record<TelemetryFieldKey, string>>;
  readonly units: {
    readonly angle?: InputAngleUnit;
    readonly speed?: InputSpeedUnit;
    readonly time?: InputTimestampUnit;
  };
  /** Optional per-field unit overrides taking precedence over global `units`. */
  readonly columnUnits?: Partial<Record<TelemetryFieldKey, FieldUnitOverride>>;
}

export interface TelemetryImportResult {
  readonly dataset: TelemetryDataset | null;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

export interface TelemetryParser {
  parse(text: string, format: "csv" | "json", mapping: FieldMappingSpec): TelemetryImportResult;
}

export interface TrackGenerator {
  generate(seed?: number): TelemetryDataset;
}

export interface TelemetryExporter {
  exportJson(dataset: TelemetryDataset): string;
}

export interface TelemetryRecorder {
  start(): void;
  append(frame: CanonicalTelemetryFrame): void;
  stop(): TelemetryDataset;
}

export interface VoyageSummaryMeta extends TelemetryDatasetMeta {
  /** Epoch ms when the voyage was first persisted locally. */
  readonly savedAtMs: number;
  /** Epoch ms when the voyage metadata or frames were last updated. */
  readonly updatedAtMs: number;
}

export interface StoredVoyageRecord {
  readonly summary: VoyageSummaryMeta;
  readonly dataset: TelemetryDataset;
}

/** Local-first async persistence port (IndexedDB in browser, memory fallback in tests/private mode). */
export interface VoyageRepository {
  list(): Promise<readonly VoyageSummaryMeta[]>;
  get(id: string): Promise<TelemetryDataset | null>;
  save(dataset: TelemetryDataset): Promise<VoyageSummaryMeta>;
  rename(id: string, name: string): Promise<VoyageSummaryMeta | null>;
  delete(id: string): Promise<boolean>;
  clear(): Promise<void>;
}
