import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_PARAMS,
  DEG_TO_RAD,
  EARTH_RADIUS_M,
  KNOTS_TO_MPS,
  MAX_RUDDER_RAD,
  TELEMETRY_FIELD_KEYS,
  isFiniteTelemetryFrame,
  type CanonicalTelemetryFrame,
  type DatasetSourceKind,
  type FieldMappingSpec,
  type FieldSource,
  type FieldUnitOverride,
  type GeoCoord,
  type InputAngleUnit,
  type InputSpeedUnit,
  type InputTimestampUnit,
  type RawTelemetryRecord,
  type SeaStateParams,
  type TelemetryDataset,
  type TelemetryFieldKey,
  type TelemetryParser,
} from "@/contracts";
import {
  createGeoProjector,
  createWaveFieldSampler,
  createWindModel,
  headingToForwardXZ,
  headingToStarboardXZ,
  normalizeAngle2Pi,
  normalizeAnglePi,
  shortestAngleDelta,
} from "@/domain";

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

// Raw tables

const CSV_DELIMITERS: readonly CsvDelimiter[] = [",", ";", "\t"];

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

const UNREADABLE: RawTable = { headers: [], rows: [], unreadable: true };

export function extractRawTable(text: string, format: ImportFormat): RawTable {
  const body = text.replace(/^\uFEFF/, "");
  if (body.trim() === "") return { headers: [], rows: [], unreadable: false };
  return format === "csv" ? readCsv(body) : readJson(body);
}

// Mapping suggestions

/** Header names without case, separators or units, most specific first. */
const FIELD_ALIASES: Record<TelemetryFieldKey, readonly string[]> = {
  timestampSec: ["timestamp", "datetime", "time", "utctime", "timeutc", "utc", "gpstime", "t"],
  x: ["x", "posx", "positionx", "easting", "east"],
  y: ["y", "posy", "positiony", "heave"],
  z: ["z", "posz", "positionz"],
  headingRad: ["heading", "trueheading", "headingtrue", "hdg", "hdt", "yaw"],
  pitchRad: ["pitch", "pitchangle"],
  rollRad: ["roll", "rollangle", "heel", "heelangle"],
  sogMps: ["sog", "speedoverground", "groundspeed", "gpsspeed", "speed"],
  cogRad: ["cog", "courseoverground", "course", "track"],
  vx: ["vx", "velocityx", "velx"],
  vy: ["vy", "velocityy", "vely"],
  vz: ["vz", "velocityz", "velz"],
  trueWindSpeedMps: ["truewindspeed", "tws", "windspeed"],
  trueWindDirRad: ["truewinddir", "truewinddirection", "twd", "winddirection", "winddir"],
  apparentWindSpeedMps: ["apparentwindspeed", "aws"],
  apparentWindAngleRad: ["apparentwindangle", "awa"],
  rudderAngleRad: ["rudderangle", "rudder"],
  mainSailAngleRad: ["mainsailangle", "mainsail", "boomangle", "boom"],
  jibSailAngleRad: ["jibsailangle", "jibsail", "jibangle", "jib"],
  waveHeightM: ["waveheight", "waveelevation"],
};
const LAT_ALIASES = ["latitude", "lat", "gpslat"];
const LON_ALIASES = ["longitude", "lon", "lng", "long", "gpslon", "gpslng"];

const UNIT_TOKENS = new Set(
  "deg degree degrees rad radian radians kn kt kts knot knots mps kmh kph km h m s sec secs seconds ms millis iso".split(
    " ",
  ),
);

function tokenize(header: string): string[] {
  return header
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replaceAll("°", " deg ")
    .toLowerCase()
    .split(/[^\p{L}\d]+/u)
    .filter((token) => token !== "");
}

function bareName(header: string): string {
  return tokenize(header)
    .filter((token) => !UNIT_TOKENS.has(token))
    .join("");
}

function hintedAngleUnit(header: string): InputAngleUnit | undefined {
  const tokens = tokenize(header).join(" ");
  if (/\bdeg(rees?)?\b/.test(tokens)) return "deg";
  if (/\brad(ians?)?\b/.test(tokens)) return "rad";
  return undefined;
}

function hintedSpeedUnit(header: string): InputSpeedUnit | undefined {
  const tokens = tokenize(header).join(" ");
  if (/\b(kn|kts?|knots?)\b/.test(tokens)) return "knots";
  if (/\b(kmh|kph|km h)\b/.test(tokens)) return "kmh";
  if (/\b(mps|ms|m s)\b/.test(tokens)) return "mps";
  return undefined;
}

function firstDefined<In, Out>(
  items: readonly In[],
  pick: (item: In) => Out | undefined,
): Out | undefined {
  for (const item of items) {
    const found = pick(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

function guessTimeUnit(header: string, rows: readonly RawTelemetryRecord[]): InputTimestampUnit {
  const cell = firstDefined(rows, (row) =>
    row[header] === null || row[header] === "" ? undefined : row[header],
  );
  if (cell === undefined) return "sec";
  const value = toNumber(cell);
  if (Number.isNaN(value)) return "iso";
  return value > MAX_EPOCH_SEC || /\b(ms|millis)\b/.test(tokenize(header).join(" ")) ? "ms" : "sec";
}

export function suggestFieldMapping(
  headers: readonly string[],
  sampleRows: readonly RawTelemetryRecord[],
): FieldMappingSpec {
  const byName = new Map<string, string>();
  for (const header of headers) {
    const name = bareName(header);
    if (!byName.has(name)) byName.set(name, header);
  }
  const find = (aliases: readonly string[]) => firstDefined(aliases, (name) => byName.get(name));

  const columns: Partial<Record<TelemetryFieldKey, string>> = {};
  const angleEntries: { readonly key: TelemetryFieldKey; readonly header: string }[] = [];
  const speedEntries: { readonly key: TelemetryFieldKey; readonly header: string }[] = [];
  for (const key of TELEMETRY_FIELD_KEYS) {
    const header = find(FIELD_ALIASES[key]);
    if (header === undefined) continue;
    columns[key] = header;
    if (FIELD_DOMAINS[key].quantity === "angle") angleEntries.push({ key, header });
    if (FIELD_DOMAINS[key].quantity === "speed") speedEntries.push({ key, header });
  }
  const latColumn = find(LAT_ALIASES);
  const lonColumn = find(LON_ALIASES);

  const angleHeaders = angleEntries.map(({ header }) => header);
  const speedHeaders = speedEntries.map(({ header }) => header);
  const exceedsTurn = sampleRows.some((row) =>
    angleHeaders.some((header) => Math.abs(toNumber(row[header])) > TAU),
  );
  const globalAngle: InputAngleUnit =
    firstDefined(angleHeaders, hintedAngleUnit) ?? (exceedsTurn ? "deg" : "rad");
  // Unlabelled velocity components come from software, unlabelled SOG and TWS from instruments.
  const globalSpeed: InputSpeedUnit =
    firstDefined(speedHeaders, hintedSpeedUnit) ?? (columns.vx ? "mps" : "knots");
  const globalTime: InputTimestampUnit = columns.timestampSec
    ? guessTimeUnit(columns.timestampSec, sampleRows)
    : "sec";

  // Emit per-column overrides only when a column's header explicitly hints a different unit.
  const columnUnits: Partial<Record<TelemetryFieldKey, FieldUnitOverride>> = {};
  for (const { key, header } of angleEntries) {
    const hinted = hintedAngleUnit(header);
    if (hinted !== undefined && hinted !== globalAngle) columnUnits[key] = hinted;
  }
  for (const { key, header } of speedEntries) {
    const hinted = hintedSpeedUnit(header);
    if (hinted !== undefined && hinted !== globalSpeed) columnUnits[key] = hinted;
  }

  return {
    columns,
    ...(latColumn !== undefined && { latColumn }),
    ...(lonColumn !== undefined && { lonColumn }),
    units: {
      angle: globalAngle,
      speed: globalSpeed,
      time: globalTime,
    },
    ...(Object.keys(columnUnits).length > 0 && { columnUnits }),
  };
}

// Cells

const TAU = 2 * Math.PI;
const HALF_TURN = Math.PI / 2;
const MAX_EPOCH_SEC = 1e11;
const MAX_PLAUSIBLE_SOG_MPS = 35;
/** No local position or speed on Earth lies beyond these. */
const MAX_POSITION_M = Math.PI * EARTH_RADIUS_M;
const MAX_SPEED_MPS = 1000;
/** Minimum differenced track speed (m/s) considered a genuine position displacement. */
const MIN_TRACK_DISPLACEMENT_MPS = 1e-4;

interface FieldDomain {
  readonly quantity: "time" | "length" | "speed" | "angle";
  readonly min: number;
  readonly max: number;
}

const symmetric = (quantity: FieldDomain["quantity"], max: number): FieldDomain => ({
  quantity,
  min: -max,
  max,
});
const LENGTH = symmetric("length", MAX_POSITION_M);
const VELOCITY = symmetric("speed", MAX_SPEED_MPS);
const SPEED: FieldDomain = { quantity: "speed", min: 0, max: MAX_SPEED_MPS };
const BEARING: FieldDomain = { quantity: "angle", min: 0, max: TAU };

const FIELD_DOMAINS: Record<TelemetryFieldKey, FieldDomain> = {
  timestampSec: symmetric("time", Number.MAX_VALUE),
  x: LENGTH,
  y: LENGTH,
  z: LENGTH,
  headingRad: BEARING,
  pitchRad: symmetric("angle", HALF_TURN),
  rollRad: symmetric("angle", HALF_TURN),
  sogMps: SPEED,
  cogRad: BEARING,
  vx: VELOCITY,
  vy: VELOCITY,
  vz: VELOCITY,
  trueWindSpeedMps: SPEED,
  trueWindDirRad: BEARING,
  apparentWindSpeedMps: SPEED,
  apparentWindAngleRad: symmetric("angle", Math.PI),
  rudderAngleRad: symmetric("angle", MAX_RUDDER_RAD),
  mainSailAngleRad: symmetric("angle", HALF_TURN),
  jibSailAngleRad: symmetric("angle", HALF_TURN),
  waveHeightM: LENGTH,
};

const ANGLE_SCALE: Record<InputAngleUnit, number> = { rad: 1, deg: DEG_TO_RAD };
const FULL_TURN: Record<InputAngleUnit, number> = { rad: TAU, deg: 360 };
const SPEED_SCALE: Record<InputSpeedUnit, number> = { mps: 1, knots: KNOTS_TO_MPS, kmh: 1 / 3.6 };

function resolveAngleUnit(mapping: FieldMappingSpec, key: TelemetryFieldKey): InputAngleUnit {
  const override = mapping.columnUnits?.[key];
  if (override === "rad" || override === "deg") return override;
  return mapping.units.angle ?? "rad";
}

function resolveSpeedUnit(mapping: FieldMappingSpec, key: TelemetryFieldKey): InputSpeedUnit {
  const override = mapping.columnUnits?.[key];
  if (override === "mps" || override === "knots" || override === "kmh") return override;
  return mapping.units.speed ?? "mps";
}

function resolveTimeUnit(mapping: FieldMappingSpec): InputTimestampUnit {
  const override = mapping.columnUnits?.timestampSec;
  if (override === "sec" || override === "ms" || override === "iso") return override;
  return mapping.units.time ?? "sec";
}

type Cell = RawTelemetryRecord[string];

/** NaN for anything that is not a plain number. */
function toNumber(cell: Cell): number {
  if (typeof cell === "number") return cell;
  return typeof cell === "string" && cell.trim() !== "" ? Number(cell) : Number.NaN;
}

/** Wraps an angle into its canonical turn, leaving values already inside bit-identical. */
function wrapAngle(rad: number, domain: FieldDomain): number {
  if (domain === BEARING) return rad >= 0 && rad < TAU ? rad : normalizeAngle2Pi(rad);
  return Math.abs(rad) <= Math.PI ? rad : normalizeAnglePi(rad);
}

const ISO_8601 =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?) ?(Z|[+-]\d{2}:?\d{2})?$/i;

/** Milliseconds for ISO stamps, otherwise the number in its own unit; NaN when unreadable. */
function readTimestamp(cell: Cell, unit: InputTimestampUnit): number {
  if (unit !== "iso") return toNumber(cell);
  const match = ISO_8601.exec(String(cell).trim());
  if (!match) return Number.NaN;
  // Reading a stamp without an offset as local time would follow the host's clock changes.
  const [, date, time, offset = "Z"] = match;
  return Date.parse(`${date}T${time}${offset.replace(/^(.\d{2})(\d{2})$/, "$1:$2")}`);
}

/** Collects one issue per code and field, counting the rows it affects. */
function createIssueLog() {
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

type IssueLog = ReturnType<typeof createIssueLog>;

// Normalization

interface AcceptedRow {
  readonly cells: RawTelemetryRecord;
  readonly rowNumber: number;
  /** In the source unit, not yet rebased. */
  readonly time: number;
  readonly local: { readonly x: number; readonly z: number } | null;
  readonly fix: GeoCoord | null;
}

function acceptRows(
  rows: readonly RawTelemetryRecord[],
  mapping: FieldMappingSpec,
  timeColumn: string,
  log: IssueLog,
): AcceptedRow[] {
  const { columns, latColumn, lonColumn } = mapping;
  const timeUnit = resolveTimeUnit(mapping);
  const accepted: AcceptedRow[] = [];
  const coordinate = (cells: RawTelemetryRecord, column: string | undefined, limit: number) => {
    const value = column === undefined ? Number.NaN : toNumber(cells[column]);
    return Math.abs(value) <= limit ? value : null;
  };

  rows.forEach((cells, index) => {
    const rowNumber = index + 1;
    const time = readTimestamp(cells[timeColumn], timeUnit);
    if (!Number.isFinite(time)) return log.add("warning", "time-invalid", rowNumber);

    const x = coordinate(cells, columns.x, MAX_POSITION_M);
    const z = coordinate(cells, columns.z, MAX_POSITION_M);
    const latDeg = coordinate(cells, latColumn, 90);
    const lonDeg = coordinate(cells, lonColumn, 180);
    const local = x === null || z === null ? null : { x, z };
    const fix = latDeg === null || lonDeg === null ? null : { latDeg, lonDeg };
    if (!local && !fix) return log.add("error", "position-missing", rowNumber);

    const previous = accepted.at(-1);
    if (previous && time < previous.time) return log.add("warning", "time-regressed", rowNumber);
    if (timeUnit === "sec" && Math.abs(time) > MAX_EPOCH_SEC)
      log.add("warning", "time-magnitude", rowNumber, "timestampSec");
    accepted.push({ cells, rowNumber, time, local, fix });
  });
  return accepted;
}

function resolvePositions(rows: readonly AcceptedRow[]) {
  const projector = createGeoProjector();
  // A row carrying both systems ties them together, so mixed logs stay on one chart.
  const anchor = rows.find(({ local, fix }) => local && fix) ?? rows.find(({ fix }) => fix);
  const anchorGeo = anchor?.fix ?? null;
  const offset = anchor?.local ?? { x: 0, z: 0 };

  function project(fix: GeoCoord, originGeo: GeoCoord) {
    const cosLat0 = Math.cos(originGeo.latDeg * DEG_TO_RAD);
    const { x, z } = projector.geoToLocal(fix, { originGeo, cosLat0 });
    return { x: x + offset.x, z: z + offset.z };
  }
  // Every accepted row has one of the two, and any fix at all provides the anchor.
  const positions = rows.map(({ local, fix }) => local ?? project(fix!, anchorGeo!));
  const originGeo =
    anchorGeo && anchor?.local
      ? projector.localToGeo(
          { x: -offset.x, y: 0, z: -offset.z },
          { originGeo: anchorGeo, cosLat0: Math.cos(anchorGeo.latDeg * DEG_TO_RAD) },
        )
      : anchorGeo;
  return { positions, originGeo };
}

/** Central differences, one-sided at the ends; tied timestamps reach for the next distinct one. */
function differentiate(times: readonly number[], values: readonly number[]): number[] {
  const last = times.length - 1;
  const before: number[] = [];
  for (let i = 0; i <= last; i++) {
    const tied = i > 0 && times[i] === times[i - 1];
    before.push(tied ? before[i - 1]! : Math.max(0, i - 1));
  }
  const rates: number[] = [];
  let after = last;
  for (let i = last; i >= 0; i--) {
    if (i < last && times[i] !== times[i + 1]) after = i + 1;
    const from = before[i]!;
    const elapsed = times[after]! - times[from]!;
    rates[i] = elapsed > 0 ? (values[after]! - values[from]!) / elapsed : 0;
  }
  return rates;
}

function unwrapAngles(angles: readonly number[]): number[] {
  let total = 0;
  return angles.map(
    (angle, i) => (total += i === 0 ? angle : shortestAngleDelta(angles[i - 1]!, angle)),
  );
}

const MIN_HEADING_FROM_COG_MPS = 0.2;
const MIN_STEERAGE_MPS = 0.5;
/** Steering geometry of the built-in track: a yaw rate at speed implies this much helm. */
const RUDDER_PER_YAW_M = 0.65 * BOAT_RIG_DIMENSIONS.loaM;
const MAX_DERIVED_HEEL_RAD = 35 * DEG_TO_RAD;
const HEEL_PER_WIND_PRESSURE_RAD = 0.39;
const REFERENCE_WIND_MPS = 8;
const HEEL_PER_WAVE_SLOPE = 0.4;

const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));

function buildFrames(
  rows: readonly AcceptedRow[],
  positions: readonly { readonly x: number; readonly z: number }[],
  mapping: FieldMappingSpec,
  seaState: SeaStateParams,
  log: IssueLog,
) {
  const { columns } = mapping;
  const timeUnit = resolveTimeUnit(mapping);
  const provenance = Object.fromEntries(
    TELEMETRY_FIELD_KEYS.map((key) => [key, "measured"]),
  ) as Record<TelemetryFieldKey, FieldSource>;

  /** The measured value in SI, or null for a cell that is blank, unreadable or out of domain. */
  function readCell(key: TelemetryFieldKey, { cells, rowNumber }: AcceptedRow): number | null {
    const column = columns[key];
    if (!column) return null;
    const domain = FIELD_DOMAINS[key];
    const raw = toNumber(cells[column]);
    let value = raw;
    if (domain.quantity === "speed") {
      value = raw * SPEED_SCALE[resolveSpeedUnit(mapping, key)];
    }
    if (domain.quantity === "angle") {
      const angleUnit = resolveAngleUnit(mapping, key);
      if (Math.abs(raw) > FULL_TURN[angleUnit])
        log.add("warning", "angle-magnitude", rowNumber, key);
      value = wrapAngle(raw * ANGLE_SCALE[angleUnit], domain);
    }
    if (value >= domain.min && value <= domain.max) return value;
    log.add("warning", "cells-derived", rowNumber, key);
    return null;
  }

  /** Measured cells with every gap filled by the §4 fallback, which marks the column derived. */
  function resolve(key: TelemetryFieldKey, derive: (index: number) => number): number[] {
    const values: number[] = [];
    rows.forEach((row, i) => {
      const measured = readCell(key, row);
      if (measured === null) provenance[key] = "derived";
      values.push(measured ?? derive(i));
    });
    return values;
  }

  const start = rows[0]!.time;
  const ticksPerSec = timeUnit === "sec" ? 1 : 1000;
  const timestampSec = rows.map(({ time }) => (time - start) / ticksPerSec);
  const x = positions.map((position) => position.x);
  const z = positions.map((position) => position.z);

  // §4.3 Velocity & COG:
  // When positions carry genuine displacement, derive unmeasured COG and velocity direction from
  // actual track displacement (or measured COG) rather than overwriting COG with headingRad.
  // Fall back to projecting SOG along headingRad only when positions are stationary.
  const measuredSog = rows.map((row) => readCell("sogMps", row));
  const measuredCog = rows.map((row) => readCell("cogRad", row));
  const measuredHeading = rows.map((row) => readCell("headingRad", row));
  const differencedVx = differentiate(timestampSec, x);
  const differencedVz = differentiate(timestampSec, z);
  const derivedVelocity = (i: number): { readonly x: number; readonly z: number } => {
    const dvx = differencedVx[i]!;
    const dvz = differencedVz[i]!;
    const dispSpeed = Math.hypot(dvx, dvz);
    const speed = measuredSog[i]!;
    if (speed !== null) {
      const cog = measuredCog[i]!;
      if (cog !== null) {
        const dir = headingToForwardXZ(cog);
        return { x: speed * dir.x, z: speed * dir.z };
      }
      if (dispSpeed > MIN_TRACK_DISPLACEMENT_MPS) {
        const trackCog = normalizeAngle2Pi(Math.atan2(dvx, 0 - dvz));
        const dir = headingToForwardXZ(trackCog);
        return { x: speed * dir.x, z: speed * dir.z };
      }
      const heading = measuredHeading[i]!;
      if (heading !== null) {
        const dir = headingToForwardXZ(heading);
        return { x: speed * dir.x, z: speed * dir.z };
      }
    }
    return { x: dvx, z: dvz };
  };
  const vx = resolve("vx", (i) => derivedVelocity(i).x);
  const vz = resolve("vz", (i) => derivedVelocity(i).z);
  const sogMps = measuredSog.map((speed, i) => speed ?? Math.hypot(vx[i]!, vz[i]!));
  const cogRad = measuredCog.map((measured, i) => {
    if (measured !== null) return measured;
    if (Math.hypot(vx[i]!, vz[i]!) > MIN_TRACK_DISPLACEMENT_MPS) {
      // Subtracting from zero keeps a boat at rest off atan2's -0 branch, which would read as south.
      return normalizeAngle2Pi(Math.atan2(vx[i]!, 0 - vz[i]!));
    }
    const dvx = differencedVx[i]!;
    const dvz = differencedVz[i]!;
    if (Math.hypot(dvx, dvz) > MIN_TRACK_DISPLACEMENT_MPS) {
      return normalizeAngle2Pi(Math.atan2(dvx, 0 - dvz));
    }
    return 0;
  });
  if (measuredCog.includes(null)) provenance.cogRad = "derived";

  // §4.4 Heading
  let lastHeading = 0;
  const headingRad = measuredHeading.map((measured, i) => {
    lastHeading = measured ?? (sogMps[i]! > MIN_HEADING_FROM_COG_MPS ? cogRad[i]! : lastHeading);
    return lastHeading;
  });
  if (measuredSog.includes(null)) provenance.sogMps = "derived";
  if (measuredHeading.includes(null)) provenance.headingRad = "derived";

  // §4.5 and §4.6 Wind
  const wind = createWindModel();
  const trueWindSpeedMps = resolve("trueWindSpeedMps", () => DEFAULT_WIND_PARAMS.trueWindSpeedMps);
  const trueWindDirRad = resolve("trueWindDirRad", () => DEFAULT_WIND_PARAMS.trueWindDirRad);
  const apparent = rows.map((_, i) =>
    wind.computeApparentWind(
      { trueWindSpeedMps: trueWindSpeedMps[i]!, trueWindDirRad: trueWindDirRad[i]! },
      { x: vx[i]!, y: 0, z: vz[i]! },
      headingRad[i]!,
    ),
  );
  const apparentWindSpeedMps = resolve(
    "apparentWindSpeedMps",
    (i) => apparent[i]!.apparentWindSpeedMps,
  );
  const apparentWindAngleRad = resolve(
    "apparentWindAngleRad",
    (i) => apparent[i]!.apparentWindAngleRad,
  );

  // §4.7 and §4.8 Sails and rudder
  const trim = apparentWindAngleRad.map((angle) => wind.computeAutoSailTrim(angle));
  const yawRate = differentiate(timestampSec, unwrapAngles(headingRad));

  // §4.9 and §4.10 Heave and attitude on the rendered sea
  const sampler = createWaveFieldSampler();
  const waves = rows.map((_, i) => {
    const { elevationM, slopeX, slopeZ } = sampler.sample(x[i]!, z[i]!, timestampSec[i]!, seaState);
    const forward = headingToForwardXZ(headingRad[i]!);
    const starboard = headingToStarboardXZ(headingRad[i]!);
    return {
      elevationM,
      bowSlope: slopeX * forward.x + slopeZ * forward.z,
      crossSlope: slopeX * starboard.x + slopeZ * starboard.z,
    };
  });
  const y = resolve("y", (i) => waves[i]!.elevationM);
  const heaveRate = differentiate(timestampSec, y);

  const series: Record<TelemetryFieldKey, readonly number[]> = {
    timestampSec,
    x,
    y,
    z,
    headingRad,
    pitchRad: resolve("pitchRad", (i) => Math.atan(waves[i]!.bowSlope)),
    rollRad: resolve("rollRad", (i) => {
      // Waves fade with sail loading, as on the built-in track, so heel stays to leeward.
      const side = Math.sin(apparentWindAngleRad[i]!);
      const pressure = (apparentWindSpeedMps[i]! / REFERENCE_WIND_MPS) ** 2;
      return clamp(
        -side * HEEL_PER_WIND_PRESSURE_RAD * pressure -
          Math.abs(side) * HEEL_PER_WAVE_SLOPE * waves[i]!.crossSlope,
        MAX_DERIVED_HEEL_RAD,
      );
    }),
    sogMps,
    cogRad,
    vx,
    vy: resolve("vy", (i) => heaveRate[i]!),
    vz,
    trueWindSpeedMps,
    trueWindDirRad,
    apparentWindSpeedMps,
    apparentWindAngleRad,
    rudderAngleRad: resolve("rudderAngleRad", (i) =>
      clamp(
        (RUDDER_PER_YAW_M * yawRate[i]!) / Math.max(sogMps[i]!, MIN_STEERAGE_MPS),
        MAX_RUDDER_RAD,
      ),
    ),
    mainSailAngleRad: resolve("mainSailAngleRad", (i) => trim[i]!.mainSailAngleRad),
    jibSailAngleRad: resolve("jibSailAngleRad", (i) => trim[i]!.jibSailAngleRad),
    waveHeightM: resolve("waveHeightM", (i) => waves[i]!.elevationM),
  };

  // Wrong speed units show up here directly, wrong time units through differenced positions.
  sogMps.forEach((speed, i) => {
    if (speed > MAX_PLAUSIBLE_SOG_MPS)
      log.add("warning", "speed-magnitude", rows[i]!.rowNumber, "sogMps");
  });

  const frames = rows.map(
    (_, i) =>
      Object.fromEntries(
        TELEMETRY_FIELD_KEYS.map((key) => [key, series[key][i]!]),
      ) as CanonicalTelemetryFrame,
  );
  return { frames, provenance };
}

function describeIssue({ code, field, rows, firstRow }: TelemetryImportIssue): string {
  const subject = field ? `${code} (${field})` : code;
  return rows > 0 ? `${subject}: ${rows} row(s), first at data row ${firstRow}` : subject;
}

/**
 * Shared §4 canonicalization pipeline reused by CSV/JSON, NMEA 0183, and GPX 1.1 importers
 * so every ingestion protocol produces identical SI frames, provenance, and diagnostics.
 */
export function normalizeRawTelemetryRows(
  rows: readonly RawTelemetryRecord[],
  mapping: FieldMappingSpec,
  {
    source,
    id = source,
    name = "Imported voyage",
    seaState = DEFAULT_SEA_STATE,
    extraIssues = [],
  }: NormalizeTelemetryOptions,
): TelemetryImportReport {
  const log = createIssueLog();
  log.merge(extraIssues);
  if (rows.length === 0) {
    log.add("error", "empty");
    return { dataset: null, issues: log.list(), rowCount: 0 };
  }
  const { columns, latColumn, lonColumn } = mapping;
  const timeColumn = columns.timestampSec;
  const locatable = (columns.x && columns.z) || (latColumn && lonColumn);
  if (!timeColumn) log.add("error", "time-unmapped");
  if (!locatable) log.add("error", "position-unmapped");
  if (!timeColumn || !locatable) {
    return { dataset: null, issues: log.list(), rowCount: rows.length };
  }

  const accepted = acceptRows(rows, mapping, timeColumn, log);
  if (accepted.length === 0) {
    log.add("error", "no-valid-rows");
    return { dataset: null, issues: log.list(), rowCount: rows.length };
  }
  const { positions, originGeo } = resolvePositions(accepted);
  const { frames, provenance } = buildFrames(accepted, positions, mapping, seaState, log);
  if (!frames.every(isFiniteTelemetryFrame)) {
    log.add("error", "not-finite");
    return { dataset: null, issues: log.list(), rowCount: rows.length };
  }
  return {
    dataset: {
      meta: {
        id,
        name,
        source,
        durationSec: frames.at(-1)!.timestampSec,
        frameCount: frames.length,
        originGeo,
      },
      fieldProvenance: provenance,
      frames,
    },
    issues: log.list(),
    rowCount: rows.length,
  };
}

export function createCsvJsonParser({
  seaState = DEFAULT_SEA_STATE,
  name = "Imported voyage",
}: CsvJsonParserOptions = {}): CsvJsonParser {
  function parseWithIssues(
    text: string,
    format: ImportFormat,
    mapping: FieldMappingSpec,
  ): TelemetryImportReport {
    const table = extractRawTable(text, format);
    if (table.unreadable || table.headers.length === 0 || table.rows.length === 0) {
      const log = createIssueLog();
      log.add("error", table.unreadable ? "unreadable" : "empty");
      return { dataset: null, issues: log.list(), rowCount: table.rows.length };
    }
    return normalizeRawTelemetryRows(table.rows, mapping, {
      source: `imported-${format}`,
      id: `imported-${format}`,
      name,
      seaState,
    });
  }

  return {
    parseWithIssues,
    parse(text, format, mapping) {
      const { dataset, issues } = parseWithIssues(text, format, mapping);
      const describe = (severity: TelemetryImportIssue["severity"]) =>
        issues.filter((issue) => issue.severity === severity).map(describeIssue);
      return { dataset, warnings: describe("warning"), errors: describe("error") };
    },
  };
}

// Demonstration file

const SAMPLE_START = { latDeg: 36.0525, lonDeg: 120.4085 };
const SAMPLE_EPOCH_MS = Date.UTC(2026, 5, 18, 9, 30);
const SAMPLE_STEP_SEC = 0.5;
const SAMPLE_ROWS = 91;

/**
 * A 45 s voyage as an unprepared logger would export it: geographic fixes, ISO stamps, knots and
 * degrees, no attitude, sail, rudder or wave columns, one clock glitch and one lost fix.
 */
export function createSampleDirtyCsv(): string {
  const projector = createGeoProjector();
  const origin = {
    originGeo: SAMPLE_START,
    cosLat0: Math.cos(SAMPLE_START.latDeg * DEG_TO_RAD),
  };
  const lines = [
    "UTC Time,Latitude,Longitude,SOG (kn),COG (deg),HDG (deg),TWS (kn),TWD (deg),Remarks",
  ];
  const stamp = (sec: number) => new Date(SAMPLE_EPOCH_MS + sec * 1000).toISOString();
  let x = 0;
  let z = 0;
  for (let i = 0; i < SAMPLE_ROWS; i++) {
    const t = i * SAMPLE_STEP_SEC;
    // Reach, bear away around t = 22 s, and settle on a broad reach.
    const turn = (1 + Math.tanh((t - 22) / 5)) / 2;
    const courseDeg = 100 + 75 * turn;
    const speedKn = 5.8 + 1.4 * turn + 0.25 * Math.sin(0.6 * t);
    const { latDeg, lonDeg } = projector.localToGeo({ x, y: 0, z }, origin);
    const lat = latDeg.toFixed(7);
    const lon = lonDeg.toFixed(7);
    const readings = [
      speedKn.toFixed(2),
      courseDeg.toFixed(1),
      (courseDeg - 2).toFixed(1),
      (12.5 + 0.8 * Math.sin(0.3 * t)).toFixed(1),
      (45 + 3 * Math.sin(0.2 * t)).toFixed(1),
    ].join(",");
    lines.push(
      `${stamp(t)},${lat},${lon},${readings},${i === 40 ? '"Bear away, ease sheets"' : ""}`,
    );
    if (i === 30) lines.push(`${stamp(t - 6)},${lat},${lon},${readings},Clock glitch`);
    if (i === 60) lines.push(`${stamp(t + 0.25)},,,${readings},GPS fix lost`);
    const forward = headingToForwardXZ(courseDeg * DEG_TO_RAD);
    x += speedKn * KNOTS_TO_MPS * SAMPLE_STEP_SEC * forward.x;
    z += speedKn * KNOTS_TO_MPS * SAMPLE_STEP_SEC * forward.z;
  }
  return `${lines.join("\r\n")}\r\n`;
}
