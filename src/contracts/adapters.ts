import type { CanonicalTelemetryFrame, TelemetryDataset, TelemetryFieldKey } from "./telemetry";

export type InputAngleUnit = "rad" | "deg";
export type InputSpeedUnit = "mps" | "knots" | "kmh";
export type InputTimestampUnit = "sec" | "ms" | "iso";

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
