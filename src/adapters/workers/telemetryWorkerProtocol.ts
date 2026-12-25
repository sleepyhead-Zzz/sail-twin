import {
  DEFAULT_SEA_STATE,
  type FieldMappingSpec,
  type RawTelemetryRecord,
  type SeaStateParams,
  type TelemetryFormat,
} from "@/contracts";
import {
  createCsvJsonParser,
  detectCsvDelimiter,
  extractRawTable,
  suggestFieldMapping,
  type CsvDelimiter,
  type ImportFormat,
  type TelemetryImportReport,
} from "../csv";
import { parseGpx } from "../gpxAdapter";
import { parseNmea } from "../nmea";

/** Hard file size guard (50 MiB) to keep browser parsing responsive and memory-bounded. */
export const MAX_TELEMETRY_FILE_BYTES = 50 * 1024 * 1024;

export interface TelemetryInspectRequest {
  readonly text: string;
  readonly format: TelemetryFormat;
  /** Optional known file byte size (e.g. `file.size`) checked before inspecting text. */
  readonly byteSize?: number;
}

export interface TelemetryInspectResult {
  readonly format: TelemetryFormat;
  readonly headers: readonly string[];
  readonly previewRows: readonly RawTelemetryRecord[];
  readonly rowCount: number;
  readonly unreadable: boolean;
  readonly tooLarge: boolean;
  readonly suggestedMapping: FieldMappingSpec | null;
  readonly detectedDelimiter: CsvDelimiter | null;
}

export interface ParseTelemetryRequest {
  readonly text: string;
  readonly format: TelemetryFormat;
  readonly name?: string;
  readonly seaState?: SeaStateParams;
  /** Required for `"csv"` and `"json"` when overriding auto-suggested mapping; optional otherwise. */
  readonly mapping?: FieldMappingSpec;
  /** Optional known file byte size (e.g. `file.size`) checked before parsing text. */
  readonly byteSize?: number;
}

export type TelemetryWorkerRequest =
  | {
      readonly requestId: number;
      readonly action: "inspect";
      readonly payload: TelemetryInspectRequest;
    }
  | {
      readonly requestId: number;
      readonly action: "parse";
      readonly payload: ParseTelemetryRequest;
    };

export type TelemetryWorkerResponse =
  | {
      readonly requestId: number;
      readonly action: "inspect";
      readonly ok: true;
      readonly result: TelemetryInspectResult;
    }
  | {
      readonly requestId: number;
      readonly action: "parse";
      readonly ok: true;
      readonly result: TelemetryImportReport;
    }
  | {
      readonly requestId: number;
      readonly action: "inspect" | "parse";
      readonly ok: false;
      readonly error: string;
    };

/** Expected input-parsing failure that should be reported as an `"unreadable"` import diagnostic. */
export class TelemetryParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelemetryParseError";
  }
}

const MAX_PREVIEW_ROWS = 20;

function estimateUtf8Bytes(text: string): number {
  // Fast path: UTF-8 encodes at most 3 bytes per UTF-16 code unit (4 for surrogate pairs = 2 units).
  if (text.length * 3 <= MAX_TELEMETRY_FILE_BYTES) {
    return text.length;
  }
  return new TextEncoder().encode(text).byteLength;
}

export function isTelemetryInputTooLarge(text: string, byteSize?: number): boolean {
  if (byteSize !== undefined && byteSize > MAX_TELEMETRY_FILE_BYTES) return true;
  if (text.length > MAX_TELEMETRY_FILE_BYTES) return true;
  if (text.length * 3 <= MAX_TELEMETRY_FILE_BYTES) return false;
  return estimateUtf8Bytes(text) > MAX_TELEMETRY_FILE_BYTES;
}

/** Detects telemetry format from filename extension, falling back to content sniffing. */
export function detectTelemetryFormat(filename: string, sampleText?: string): TelemetryFormat {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith(".gpx")) return "gpx";
  if (lower.endsWith(".nmea") || lower.endsWith(".nma")) return "nmea";
  if (lower.endsWith(".json") || lower.endsWith(".jsonl") || lower.endsWith(".ndjson")) {
    return "json";
  }
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) return "csv";

  if (sampleText !== undefined) {
    const trimmed = sampleText.replace(/^\uFEFF/, "").trimStart();
    if (trimmed.startsWith("<?xml") || /<(?:[a-zA-Z0-9_-]+:)?gpx\b/i.test(trimmed.slice(0, 512))) {
      return "gpx";
    }
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      return "json";
    }
    if (/^[$!][A-Z0-9]{5},/m.test(trimmed.slice(0, 512))) {
      return "nmea";
    }
  }

  if (lower.endsWith(".log") || lower.endsWith(".txt")) return "nmea";
  return "csv";
}

function tooLargeReport(): TelemetryImportReport {
  return {
    dataset: null,
    issues: [{ severity: "error", code: "file-too-large", rows: 0, firstRow: 0 }],
    rowCount: 0,
  };
}

/** Synchronous inspection used inside the Web Worker and as fallback when Worker is unavailable. */
export function inspectTelemetrySync(request: TelemetryInspectRequest): TelemetryInspectResult {
  const { text, format, byteSize } = request;
  if (isTelemetryInputTooLarge(text, byteSize)) {
    return {
      format,
      headers: [],
      previewRows: [],
      rowCount: 0,
      unreadable: false,
      tooLarge: true,
      suggestedMapping: null,
      detectedDelimiter: null,
    };
  }

  if (format === "csv" || format === "json") {
    const table = extractRawTable(text, format);
    const previewRows = table.rows.slice(0, MAX_PREVIEW_ROWS);
    const suggestedMapping =
      !table.unreadable && table.headers.length > 0
        ? suggestFieldMapping(table.headers, previewRows)
        : null;
    return {
      format,
      headers: table.headers,
      previewRows,
      rowCount: table.rows.length,
      unreadable: table.unreadable,
      tooLarge: false,
      suggestedMapping,
      detectedDelimiter: format === "csv" ? detectCsvDelimiter(text) : null,
    };
  }

  return {
    format,
    headers: [],
    previewRows: [],
    rowCount: 0,
    unreadable: false,
    tooLarge: false,
    suggestedMapping: null,
    detectedDelimiter: null,
  };
}

/** Synchronous parser used inside the Web Worker and as fallback when Worker is unavailable. */
export function parseTelemetrySync(request: ParseTelemetryRequest): TelemetryImportReport {
  const { text, format, byteSize } = request;
  if (isTelemetryInputTooLarge(text, byteSize)) {
    return tooLargeReport();
  }

  const seaState = request.seaState ?? DEFAULT_SEA_STATE;
  const name = request.name;

  try {
    if (format === "nmea") {
      return parseNmea(text, {
        seaState,
        ...(name !== undefined && { name }),
      });
    }
    if (format === "gpx") {
      return parseGpx(text, {
        seaState,
        ...(name !== undefined && { name }),
      });
    }
    const importFormat: ImportFormat = format;
    const parser = createCsvJsonParser({
      seaState,
      ...(name !== undefined && { name }),
    });
    let mapping = request.mapping;
    if (mapping === undefined) {
      const table = extractRawTable(text, importFormat);
      if (table.unreadable || table.headers.length === 0 || table.rows.length === 0) {
        return {
          dataset: null,
          issues: [
            {
              severity: "error",
              code: table.unreadable ? "unreadable" : "empty",
              rows: 0,
              firstRow: 0,
            },
          ],
          rowCount: table.rows.length,
        };
      }
      mapping = suggestFieldMapping(table.headers, table.rows.slice(0, MAX_PREVIEW_ROWS));
    }
    return parser.parseWithIssues(text, importFormat, mapping);
  } catch (error) {
    if (error instanceof TelemetryParseError || error instanceof SyntaxError) {
      return {
        dataset: null,
        issues: [{ severity: "error", code: "unreadable", rows: 0, firstRow: 0 }],
        rowCount: 0,
      };
    }
    throw error;
  }
}
