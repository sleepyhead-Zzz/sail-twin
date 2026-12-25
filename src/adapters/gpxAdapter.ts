import {
  DEFAULT_SEA_STATE,
  DEG_TO_RAD,
  RAD_TO_DEG,
  TELEMETRY_FIELD_KEYS,
  type ExportFormat,
  type FieldMappingSpec,
  type GeoCoord,
  type RawTelemetryRecord,
  type SeaStateParams,
  type TelemetryDataset,
  type TelemetryFieldKey,
} from "@/contracts";
import { createGeoProjector, headingToForwardXZ } from "@/domain";
import { normalizeRawTelemetryRows, type TelemetryImportReport } from "./csvJsonAdapter";
import { exportJson } from "./recorder";

export interface GpxParserOptions {
  readonly seaState?: SeaStateParams;
  readonly name?: string;
}

export interface GpxExportOptions {
  /** Fallback WGS84 origin when `dataset.meta.originGeo` is null. */
  readonly fallbackOriginGeo?: GeoCoord;
  /** UTC epoch ms corresponding to `timestampSec === 0`. */
  readonly startEpochMs?: number;
}

const DEFAULT_GPX_ORIGIN: GeoCoord = { latDeg: 36.05, lonDeg: 120.4 };
const DEFAULT_GPX_START_EPOCH_MS = Date.UTC(2026, 5, 18, 9, 30, 0);

function decodeNumericEntity(match: string, digits: string, radix: 10 | 16): string {
  const cp = parseInt(digits, radix);
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return match;
  return String.fromCodePoint(cp);
}

function unescapeXml(raw: string): string {
  return raw
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (match, hex: string) => decodeNumericEntity(match, hex, 16))
    .replace(/&#(\d+);/g, (match, dec: string) => decodeNumericEntity(match, dec, 10))
    .replaceAll("&amp;", "&");
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function extractFirstTagText(xml: string, localTagNames: readonly string[]): string | null {
  for (const tag of localTagNames) {
    const pattern = new RegExp(
      `<(?:[A-Za-z0-9_-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${tag}\\s*>`,
      "i",
    );
    const match = pattern.exec(xml);
    if (match?.[1] !== undefined) {
      const value = unescapeXml(match[1]).trim();
      if (value !== "") return value;
    }
  }
  return null;
}

function parseOptionalNumber(raw: string | null): number | null {
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function parseAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null = regex.exec(attrText);
  while (match !== null) {
    const key = match[1]!.toLowerCase();
    attrs[key] = unescapeXml(match[2] ?? match[3] ?? "");
    match = regex.exec(attrText);
  }
  return attrs;
}

/**
 * Pure TypeScript GPX 1.1 `<trkpt>` importer (zero DOMParser dependency — runs identically in
 * Node, Web Worker, and Browser).
 */
export function parseGpx(text: string, options: GpxParserOptions = {}): TelemetryImportReport {
  const cleaned = text.replace(/^\uFEFF/, "").replace(/<!--[\s\S]*?-->/g, "");
  if (cleaned.trim() === "") {
    return {
      dataset: null,
      issues: [{ severity: "error", code: "empty", rows: 0, firstRow: 0 }],
      rowCount: 0,
    };
  }

  const hasOpenGpx = /<(?:[A-Za-z0-9_-]+:)?gpx\b/i.test(cleaned);
  const hasCloseGpx = /<\/(?:[A-Za-z0-9_-]+:)?gpx\s*>/i.test(cleaned);
  if (!hasOpenGpx || !hasCloseGpx) {
    return {
      dataset: null,
      issues: [{ severity: "error", code: "unreadable", rows: 0, firstRow: 0 }],
      rowCount: 0,
    };
  }

  const embeddedName = extractFirstTagText(cleaned, ["name"]);
  const trkptRegex =
    /<(?:[A-Za-z0-9_-]+:)?trkpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?trkpt\s*>)/gi;

  const presentOptional = new Set<TelemetryFieldKey>();
  const rows: RawTelemetryRecord[] = [];

  let match: RegExpExecArray | null = trkptRegex.exec(cleaned);
  while (match !== null) {
    const attrs = parseAttributes(match[1] ?? "");
    const inner = match[2] ?? "";
    const lat = parseOptionalNumber(attrs.lat ?? null);
    const lon = parseOptionalNumber(attrs.lon ?? null);
    const time = extractFirstTagText(inner, ["time"]);

    const sogMps = parseOptionalNumber(extractFirstTagText(inner, ["sog", "speed"]));
    const cogDeg = parseOptionalNumber(extractFirstTagText(inner, ["cog", "course"]));
    const hdgDeg = parseOptionalNumber(extractFirstTagText(inner, ["hdg", "heading"]));
    const twsMps = parseOptionalNumber(extractFirstTagText(inner, ["tws", "trueWindSpeed"]));
    const twdDeg = parseOptionalNumber(extractFirstTagText(inner, ["twd", "trueWindDir"]));
    const awsMps = parseOptionalNumber(extractFirstTagText(inner, ["aws", "apparentWindSpeed"]));
    const awaDeg = parseOptionalNumber(extractFirstTagText(inner, ["awa", "apparentWindAngle"]));
    const rollDeg = parseOptionalNumber(extractFirstTagText(inner, ["roll", "heel"]));
    const pitchDeg = parseOptionalNumber(extractFirstTagText(inner, ["pitch"]));
    const rudderDeg = parseOptionalNumber(extractFirstTagText(inner, ["rudder", "rudderAngle"]));
    const mainSailDeg = parseOptionalNumber(
      extractFirstTagText(inner, ["mainsail", "mainSailAngle"]),
    );
    const jibSailDeg = parseOptionalNumber(extractFirstTagText(inner, ["jibsail", "jibSailAngle"]));
    const waveHeightM = parseOptionalNumber(extractFirstTagText(inner, ["waveHeight"]));
    const y = parseOptionalNumber(extractFirstTagText(inner, ["heave", "y"]));
    const vx = parseOptionalNumber(extractFirstTagText(inner, ["vx"]));
    const vy = parseOptionalNumber(extractFirstTagText(inner, ["vy"]));
    const vz = parseOptionalNumber(extractFirstTagText(inner, ["vz"]));

    const record: Record<string, string | number | null> = {
      timestampSec: time,
      lat,
      lon,
      sogMps,
      cogRad: cogDeg !== null ? cogDeg * DEG_TO_RAD : null,
      headingRad: hdgDeg !== null ? hdgDeg * DEG_TO_RAD : null,
      trueWindSpeedMps: twsMps,
      trueWindDirRad: twdDeg !== null ? twdDeg * DEG_TO_RAD : null,
      apparentWindSpeedMps: awsMps,
      apparentWindAngleRad: awaDeg !== null ? awaDeg * DEG_TO_RAD : null,
      rollRad: rollDeg !== null ? rollDeg * DEG_TO_RAD : null,
      pitchRad: pitchDeg !== null ? pitchDeg * DEG_TO_RAD : null,
      rudderAngleRad: rudderDeg !== null ? rudderDeg * DEG_TO_RAD : null,
      mainSailAngleRad: mainSailDeg !== null ? mainSailDeg * DEG_TO_RAD : null,
      jibSailAngleRad: jibSailDeg !== null ? jibSailDeg * DEG_TO_RAD : null,
      waveHeightM,
      y,
      vx,
      vy,
      vz,
    };

    for (const key of TELEMETRY_FIELD_KEYS) {
      if (key === "timestampSec" || key === "x" || key === "z") continue;
      if (record[key] !== null) presentOptional.add(key);
    }

    rows.push(record);
    match = trkptRegex.exec(cleaned);
  }

  if (rows.length === 0) {
    return {
      dataset: null,
      issues: [{ severity: "error", code: "empty", rows: 0, firstRow: 0 }],
      rowCount: 0,
    };
  }

  const columns: Partial<Record<TelemetryFieldKey, string>> = {
    timestampSec: "timestampSec",
  };
  for (const key of presentOptional) {
    columns[key] = key;
  }

  const mapping: FieldMappingSpec = {
    columns,
    latColumn: "lat",
    lonColumn: "lon",
    units: { angle: "rad", speed: "mps", time: "iso" },
  };

  return normalizeRawTelemetryRows(rows, mapping, {
    source: "imported-gpx",
    id: "imported-gpx",
    name: options.name ?? embeddedName ?? "Imported GPX voyage",
    seaState: options.seaState ?? DEFAULT_SEA_STATE,
  });
}

export function createGpxParser(options: GpxParserOptions = {}) {
  return {
    parseWithIssues(text: string): TelemetryImportReport {
      return parseGpx(text, options);
    },
  };
}

// Exporters (GPX 1.1 & RFC 4180 CSV & unified dispatcher)

function formatIsoTimestamp(baseEpochMs: number, offsetSec: number): string {
  const baseWholeMs = Math.floor(baseEpochMs);
  const baseRemMicros = Math.round((baseEpochMs - baseWholeMs) * 1000);
  const offsetMicros = Math.round(offsetSec * 1_000_000);
  const totalRemMicros = baseRemMicros + offsetMicros;
  const carryMs = Math.floor(totalRemMicros / 1000);
  const micros = totalRemMicros - carryMs * 1000;
  const iso = new Date(baseWholeMs + carryMs).toISOString();
  if (micros === 0) return iso;
  return `${iso.slice(0, -1)}${String(micros).padStart(3, "0")}Z`;
}

/** Exports a `TelemetryDataset` as a standards-compliant GPX 1.1 XML document with sailing extensions. */
export function exportGpx(dataset: TelemetryDataset, options: GpxExportOptions = {}): string {
  const originGeo = dataset.meta.originGeo ?? options.fallbackOriginGeo ?? DEFAULT_GPX_ORIGIN;
  const origin = {
    originGeo,
    cosLat0: Math.cos(originGeo.latDeg * DEG_TO_RAD),
  };
  const baseEpochMs = options.startEpochMs ?? DEFAULT_GPX_START_EPOCH_MS;
  const projector = createGeoProjector();
  const safeName = escapeXml(dataset.meta.name);

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="vela-sim" xmlns="http://www.topografix.com/GPX/1/1" xmlns:vela="https://vela-sim.local/gpx/1">',
    "  <metadata>",
    `    <name>${safeName}</name>`,
    `    <time>${formatIsoTimestamp(baseEpochMs, 0)}</time>`,
    "  </metadata>",
    "  <trk>",
    `    <name>${safeName}</name>`,
    "    <trkseg>",
  ];

  for (const frame of dataset.frames) {
    const geo = projector.localToGeo({ x: frame.x, y: 0, z: frame.z }, origin);
    lines.push(
      `      <trkpt lat="${geo.latDeg.toFixed(9)}" lon="${geo.lonDeg.toFixed(9)}">`,
      `        <time>${formatIsoTimestamp(baseEpochMs, frame.timestampSec)}</time>`,
      "        <extensions>",
      `          <vela:sog>${frame.sogMps.toFixed(6)}</vela:sog>`,
      `          <vela:cog>${(frame.cogRad * RAD_TO_DEG).toFixed(6)}</vela:cog>`,
      `          <vela:hdg>${(frame.headingRad * RAD_TO_DEG).toFixed(6)}</vela:hdg>`,
      `          <vela:roll>${(frame.rollRad * RAD_TO_DEG).toFixed(6)}</vela:roll>`,
      `          <vela:pitch>${(frame.pitchRad * RAD_TO_DEG).toFixed(6)}</vela:pitch>`,
      `          <vela:tws>${frame.trueWindSpeedMps.toFixed(6)}</vela:tws>`,
      `          <vela:twd>${(frame.trueWindDirRad * RAD_TO_DEG).toFixed(6)}</vela:twd>`,
      `          <vela:aws>${frame.apparentWindSpeedMps.toFixed(6)}</vela:aws>`,
      `          <vela:awa>${(frame.apparentWindAngleRad * RAD_TO_DEG).toFixed(6)}</vela:awa>`,
      `          <vela:rudder>${(frame.rudderAngleRad * RAD_TO_DEG).toFixed(6)}</vela:rudder>`,
      `          <vela:mainsail>${(frame.mainSailAngleRad * RAD_TO_DEG).toFixed(6)}</vela:mainsail>`,
      `          <vela:jibsail>${(frame.jibSailAngleRad * RAD_TO_DEG).toFixed(6)}</vela:jibsail>`,
      `          <vela:waveHeight>${frame.waveHeightM.toFixed(6)}</vela:waveHeight>`,
      `          <vela:heave>${frame.y.toFixed(6)}</vela:heave>`,
      `          <vela:vx>${frame.vx.toFixed(6)}</vela:vx>`,
      `          <vela:vy>${frame.vy.toFixed(6)}</vela:vy>`,
      `          <vela:vz>${frame.vz.toFixed(6)}</vela:vz>`,
      "        </extensions>",
      "      </trkpt>",
    );
  }

  lines.push("    </trkseg>", "  </trk>", "</gpx>");
  return `${lines.join("\n")}\n`;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

/**
 * Exports a `TelemetryDataset` as RFC 4180 CSV with canonical SI columns (plus WGS84 `latitude`
 * and `longitude` whenever `originGeo` is present) so re-import via `csvJsonAdapter` is lossless.
 */
export function exportCsv(dataset: TelemetryDataset): string {
  const originGeo = dataset.meta.originGeo;
  const projector = originGeo ? createGeoProjector() : null;
  const origin = originGeo ? { originGeo, cosLat0: Math.cos(originGeo.latDeg * DEG_TO_RAD) } : null;

  const headers: string[] = [...TELEMETRY_FIELD_KEYS];
  if (originGeo) headers.push("latitude", "longitude");

  const lines: string[] = [headers.map(escapeCsvCell).join(",")];
  for (const frame of dataset.frames) {
    const cells: string[] = TELEMETRY_FIELD_KEYS.map((key) => {
      const value = frame[key];
      return Object.is(value, -0) ? "-0" : String(value);
    });
    if (projector && origin) {
      const geo = projector.localToGeo({ x: frame.x, y: 0, z: frame.z }, origin);
      cells.push(geo.latDeg.toFixed(9), geo.lonDeg.toFixed(9));
    }
    lines.push(cells.join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

/** Dispatches dataset serialization across `"json"`, `"csv"`, and `"gpx"`. */
export function exportDataset(dataset: TelemetryDataset, format: ExportFormat): string {
  switch (format) {
    case "json":
      return exportJson(dataset);
    case "csv":
      return exportCsv(dataset);
    case "gpx":
      return exportGpx(dataset);
  }
}

// Demonstration GPX 1.1 fixture

/** Generates a realistic 45-second GPX 1.1 sailing track with wind & heading extensions for demos. */
export function createSampleGpx(): string {
  const startGeo: GeoCoord = { latDeg: 36.058, lonDeg: 120.405 };
  const origin = { originGeo: startGeo, cosLat0: Math.cos(startGeo.latDeg * DEG_TO_RAD) };
  const projector = createGeoProjector();
  const baseEpochMs = Date.UTC(2026, 5, 18, 11, 0, 0);

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="vela-sim-demo" xmlns="http://www.topografix.com/GPX/1/1" xmlns:vela="https://vela-sim.local/gpx/1">',
    "  <metadata>",
    "    <name>Qingdao Bay Coastal Reach (GPX Sample)</name>",
    `    <time>${new Date(baseEpochMs).toISOString()}</time>`,
    "  </metadata>",
    "  <trk>",
    "    <name>Qingdao Bay Coastal Reach (GPX Sample)</name>",
    "    <trkseg>",
  ];

  let x = 0;
  let z = 0;
  const stepSec = 0.5;
  for (let i = 0; i <= 90; i++) {
    const t = i * stepSec;
    const gybeBlend = (1 + Math.tanh((t - 24) / 4.5)) / 2;
    const cogDeg = 140 + 85 * gybeBlend;
    const hdgDeg = cogDeg - (gybeBlend < 0.5 ? 3 : -3);
    const sogMps = 3.8 + 0.6 * Math.sin(0.25 * t) - 0.5 * Math.exp(-(((t - 24) / 4) ** 2));
    const twsMps = 7.2 + 0.4 * Math.sin(0.2 * t);
    const twdDeg = 35 + 2.5 * Math.sin(0.15 * t);

    const geo = projector.localToGeo({ x, y: 0, z }, origin);
    lines.push(
      `      <trkpt lat="${geo.latDeg.toFixed(9)}" lon="${geo.lonDeg.toFixed(9)}">`,
      `        <time>${new Date(baseEpochMs + Math.round(t * 1000)).toISOString()}</time>`,
      "        <extensions>",
      `          <vela:sog>${sogMps.toFixed(4)}</vela:sog>`,
      `          <vela:cog>${cogDeg.toFixed(3)}</vela:cog>`,
      `          <vela:hdg>${hdgDeg.toFixed(3)}</vela:hdg>`,
      `          <vela:tws>${twsMps.toFixed(4)}</vela:tws>`,
      `          <vela:twd>${twdDeg.toFixed(3)}</vela:twd>`,
      "        </extensions>",
      "      </trkpt>",
    );

    const dir = headingToForwardXZ(cogDeg * DEG_TO_RAD);
    x += sogMps * dir.x * stepSec;
    z += sogMps * dir.z * stepSec;
  }

  lines.push("    </trkseg>", "  </trk>", "</gpx>");
  return `${lines.join("\n")}\n`;
}
