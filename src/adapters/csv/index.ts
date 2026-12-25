import {
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_PARAMS,
  DEG_TO_RAD,
  TELEMETRY_FIELD_KEYS,
  isFiniteTelemetryFrame,
  type CanonicalTelemetryFrame,
  type FieldMappingSpec,
  type FieldSource,
  type GeoCoord,
  type RawTelemetryRecord,
  type SeaStateParams,
  type TelemetryFieldKey,
} from "@/contracts";
import {
  createGeoProjector,
  createWaveFieldSampler,
  createWindModel,
  shortestAngleDelta,
} from "@/domain";
import {
  deriveCogRad,
  deriveHeadingRad,
  deriveHorizontalVelocity,
  derivePitchRad,
  deriveRollRad,
  deriveRudderAngleRad,
  sampleWaveAtHeading,
} from "../frameSynthesizer";
import {
  ANGLE_SCALE,
  FIELD_DOMAINS,
  FULL_TURN,
  MAX_EPOCH_SEC,
  MAX_POSITION_M,
  SPEED_SCALE,
  readTimestamp,
  resolveAngleUnit,
  resolveSpeedUnit,
  resolveTimeUnit,
  toNumber,
  wrapAngle,
} from "./mapping";
import {
  createIssueLog,
  extractRawTable,
  type CsvJsonParser,
  type CsvJsonParserOptions,
  type ImportFormat,
  type IssueLog,
  type NormalizeTelemetryOptions,
  type TelemetryImportIssue,
  type TelemetryImportReport,
} from "./parser";

export {
  detectCsvDelimiter,
  extractRawTable,
  type CsvDelimiter,
  type CsvJsonParser,
  type CsvJsonParserOptions,
  type ImportFormat,
  type NormalizeTelemetryOptions,
  type RawTable,
  type TelemetryImportIssue,
  type TelemetryImportIssueCode,
  type TelemetryImportReport,
} from "./parser";
export { suggestFieldMapping } from "./mapping";
export { createSampleDirtyCsv } from "./demoCsv";

const MAX_PLAUSIBLE_SOG_MPS = 35;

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

  // §4.3 Velocity & COG
  const measuredSog = rows.map((row) => readCell("sogMps", row));
  const measuredCog = rows.map((row) => readCell("cogRad", row));
  const measuredHeading = rows.map((row) => readCell("headingRad", row));
  const differencedVx = differentiate(timestampSec, x);
  const differencedVz = differentiate(timestampSec, z);
  const derivedVelocity = (i: number) =>
    deriveHorizontalVelocity({
      diffVx: differencedVx[i]!,
      diffVz: differencedVz[i]!,
      measuredSogMps: measuredSog[i] ?? null,
      measuredCogRad: measuredCog[i] ?? null,
      measuredHeadingRad: measuredHeading[i] ?? null,
    });
  const vx = resolve("vx", (i) => derivedVelocity(i).x);
  const vz = resolve("vz", (i) => derivedVelocity(i).z);
  const sogMps = measuredSog.map((speed, i) => speed ?? Math.hypot(vx[i]!, vz[i]!));
  const cogRad = measuredCog.map((measured, i) =>
    deriveCogRad(measured, vx[i]!, vz[i]!, differencedVx[i]!, differencedVz[i]!),
  );
  if (measuredCog.includes(null)) provenance.cogRad = "derived";

  // §4.4 Heading
  let lastHeading = 0;
  const headingRad = measuredHeading.map((measured, i) => {
    lastHeading = deriveHeadingRad(measured, sogMps[i]!, cogRad[i]!, lastHeading);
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
  const waves = rows.map((_, i) =>
    sampleWaveAtHeading(sampler, x[i]!, z[i]!, timestampSec[i]!, headingRad[i]!, seaState),
  );
  const y = resolve("y", (i) => waves[i]!.elevationM);
  const heaveRate = differentiate(timestampSec, y);

  const series: Record<TelemetryFieldKey, readonly number[]> = {
    timestampSec,
    x,
    y,
    z,
    headingRad,
    pitchRad: resolve("pitchRad", (i) => derivePitchRad(waves[i]!.bowSlope)),
    rollRad: resolve("rollRad", (i) =>
      deriveRollRad(apparentWindAngleRad[i]!, apparentWindSpeedMps[i]!, waves[i]!.crossSlope),
    ),
    sogMps,
    cogRad,
    vx,
    vy: resolve("vy", (i) => heaveRate[i]!),
    vz,
    trueWindSpeedMps,
    trueWindDirRad,
    apparentWindSpeedMps,
    apparentWindAngleRad,
    rudderAngleRad: resolve("rudderAngleRad", (i) => deriveRudderAngleRad(yawRate[i]!, sogMps[i]!)),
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
