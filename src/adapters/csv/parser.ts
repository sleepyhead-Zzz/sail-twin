import type {
  DatasetSourceKind,
  FieldMappingSpec,
  RawTelemetryRecord,
  SeaStateParams,
  TelemetryDataset,
  TelemetryFieldKey,
  TelemetryParser,
} from "@/contracts";

export type ImportFormat = "csv" | "json";
export type CsvDelimiter = "," | ";" | "\t";

export type TelemetryImportIssueCode =
  | "unreadable"
  | "empty"
  | "file-too-large"
  | "bad-checksum"
  | "time-unmapped"
  | "position-unmapped"
  | "position-missing"
  | "no-valid-rows"
  | "not-finite"
  | "time-invalid"
  | "time-regressed"
  | "cells-derived"
  | "angle-magnitude"
  | "speed-magnitude"
  | "time-magnitude";

/** Language-neutral diagnostics, so each consumer can word them for its own audience. */
export interface TelemetryImportIssue {
  readonly severity: "error" | "warning";
  readonly code: TelemetryImportIssueCode;
  readonly field?: TelemetryFieldKey;
  /** Number of data rows affected; zero when the issue concerns the whole file. */
  readonly rows: number;
  /** One-based data row of the first occurrence; zero when it concerns the whole file. */
  readonly firstRow: number;
}

export interface RawTable {
  readonly headers: readonly string[];
  readonly rows: readonly RawTelemetryRecord[];
  /** The text is not well-formed CSV or JSON, so no rows could be read. */
  readonly unreadable: boolean;
}

export interface TelemetryImportReport {
  readonly dataset: TelemetryDataset | null;
  readonly issues: readonly TelemetryImportIssue[];
  readonly rowCount: number;
}

export interface CsvJsonParserOptions {
  /** The sea the voyage will be rendered on, sampled for missing heave and attitude. */
  readonly seaState?: SeaStateParams;
  readonly name?: string;
}

export interface CsvJsonParser extends TelemetryParser {
  parseWithIssues(
    text: string,
    format: ImportFormat,
    mapping: FieldMappingSpec,
  ): TelemetryImportReport;
}

export interface NormalizeTelemetryOptions {
  readonly source: DatasetSourceKind;
  readonly id?: string;
  readonly name?: string;
  readonly seaState?: SeaStateParams;
  readonly extraIssues?: readonly TelemetryImportIssue[];
}

const CSV_DELIMITERS: readonly CsvDelimiter[] = [",", ";", "\t"];
const UNREADABLE: RawTable = { headers: [], rows: [], unreadable: true };

/**
 * Strips leading blank lines and `#` comment/metadata lines (preserving CRLF/LF/CR)
 * before the CSV header row.
 */
function stripLeadingCsvComments(text: string): string {
  let offset = 0;
  while (offset < text.length) {
    let lineEnd = offset;
    while (lineEnd < text.length && text[lineEnd] !== "\n" && text[lineEnd] !== "\r") {
      lineEnd++;
    }
    const line = text.slice(offset, lineEnd);
    const trimmed = line.trim();
    if (trimmed !== "" && !trimmed.startsWith("#")) {
      return text.slice(offset);
    }
    offset = lineEnd;
    if (text[offset] === "\r" && text[offset + 1] === "\n") offset += 2;
    else if (offset < text.length) offset += 1;
  }
  return "";
}

/** Extracts up to `maxLines` logical CSV lines (respecting RFC 4180 quotes) for delimiter sniffing. */
function sampleLogicalLines(text: string, maxLines: number): string[] {
  const lines: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length && lines.length < maxLines; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++;
        else quoted = false;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === "\n" || ch === "\r") {
      const line = text.slice(start, i);
      if (line.trim() !== "") lines.push(line);
      if (ch === "\r" && text[i + 1] === "\n") i++;
      start = i + 1;
    }
  }
  if (lines.length < maxLines && start < text.length) {
    const tail = text.slice(start);
    if (tail.trim() !== "") lines.push(tail);
  }
  return lines;
}

function countUnquotedDelimiter(line: string, delimiter: CsvDelimiter): number {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') i++;
        else quoted = false;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      count++;
    }
  }
  return count;
}

/** Auto-detects the CSV delimiter among `,`, `;`, and `\t`, skipping leading `#` comment lines. */
export function detectCsvDelimiter(text: string): CsvDelimiter {
  const body = stripLeadingCsvComments(text.replace(/^\uFEFF/, ""));
  if (body.trim() === "") return ",";
  const lines = sampleLogicalLines(body, 10);
  const headerLine = lines[0];
  if (!headerLine) return ",";
  const dataLines = lines.slice(1);

  let bestDelimiter: CsvDelimiter = ",";
  let bestScore = -1;

  for (const delimiter of CSV_DELIMITERS) {
    const headerCount = countUnquotedDelimiter(headerLine, delimiter);
    if (headerCount === 0) continue;

    let score: number;
    if (dataLines.length === 0) {
      score = headerCount;
    } else {
      let consistentRows = 0;
      let mismatchPenalty = 0;
      for (const row of dataLines) {
        const count = countUnquotedDelimiter(row, delimiter);
        if (count === headerCount) consistentRows++;
        else mismatchPenalty += Math.abs(count - headerCount);
      }
      const consistency = consistentRows / dataLines.length;
      score = consistency * 1000 + headerCount * 10 - mismatchPenalty;
    }

    if (score > bestScore) {
      bestScore = score;
      bestDelimiter = delimiter;
    }
  }

  return bestDelimiter;
}

/** RFC 4180 records with configurable delimiter, or null when a quoted cell never closes. */
function splitCsv(text: string, delimiter: CsvDelimiter): string[][] | null {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let quoted = false;

  function endRecord() {
    record.push(cell);
    cell = "";
    if (record.length > 1 || record[0]!.trim() !== "") records.push(record);
    record = [];
  }

  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (char === delimiter) {
      record.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      endRecord();
    } else cell += char;
  }
  if (quoted) return null;
  endRecord();
  return records;
}

function readCsv(text: string): RawTable {
  const stripped = stripLeadingCsvComments(text);
  if (stripped.trim() === "") return { headers: [], rows: [], unreadable: false };
  const delimiter = detectCsvDelimiter(stripped);
  const records = splitCsv(stripped, delimiter);
  if (records === null) return UNREADABLE;
  const [head = [], ...body] = records;
  const headers = new Set<string>();
  const columns = head.flatMap((cell, index) => {
    const base = cell.trim();
    if (base === "") return [];
    let name = base;
    for (let repeat = 2; headers.has(name); repeat++) name = `${base} (${repeat})`;
    headers.add(name);
    return [{ name, index }];
  });
  return {
    headers: [...headers],
    rows: body.map((cells) =>
      Object.fromEntries(columns.map(({ name, index }) => [name, cells[index]])),
    ),
    unreadable: false,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonOrLines(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
    if (lines.length < 2) throw error;
    return lines.map((line): unknown => JSON.parse(line));
  }
}

function readJson(text: string): RawTable {
  let root: unknown;
  try {
    root = parseJsonOrLines(text);
  } catch {
    return UNREADABLE;
  }
  const wrapped = isObject(root)
    ? [root.frames, root.records, root.data].find((value) => Array.isArray(value))
    : undefined;
  const records: unknown = wrapped ?? (isObject(root) ? [root] : root);
  if (!Array.isArray(records) || !records.every(isObject)) return UNREADABLE;

  const headers = new Set<string>();
  const rows = records.map((record) =>
    Object.fromEntries(
      Object.entries(record).map(([key, value]) => {
        headers.add(key);
        return [key, typeof value === "string" || typeof value === "number" ? value : null];
      }),
    ),
  );
  return { headers: [...headers], rows, unreadable: false };
}

export function extractRawTable(text: string, format: ImportFormat): RawTable {
  const body = text.replace(/^\uFEFF/, "");
  if (body.trim() === "") return { headers: [], rows: [], unreadable: false };
  return format === "csv" ? readCsv(body) : readJson(body);
}

/** Collects one issue per code and field, counting the rows it affects. */
export function createIssueLog() {
  const issues = new Map<string, TelemetryImportIssue>();
  return {
    add(
      severity: TelemetryImportIssue["severity"],
      code: TelemetryImportIssueCode,
      row = 0,
      field?: TelemetryFieldKey,
    ) {
      const key = `${code}:${field}`;
      const previous = issues.get(key);
      issues.set(
        key,
        previous
          ? { ...previous, rows: previous.rows + 1 }
          : { severity, code, rows: row > 0 ? 1 : 0, firstRow: row, ...(field && { field }) },
      );
    },
    merge(extra: readonly TelemetryImportIssue[]) {
      for (const issue of extra) {
        const key = `${issue.code}:${issue.field}`;
        const previous = issues.get(key);
        issues.set(
          key,
          previous
            ? {
                ...previous,
                rows: previous.rows + issue.rows,
                firstRow:
                  previous.firstRow > 0 && issue.firstRow > 0
                    ? Math.min(previous.firstRow, issue.firstRow)
                    : previous.firstRow || issue.firstRow,
              }
            : issue,
        );
      }
    },
    list: () => [...issues.values()].sort((a, b) => a.severity.localeCompare(b.severity)),
  };
}

export type IssueLog = ReturnType<typeof createIssueLog>;
