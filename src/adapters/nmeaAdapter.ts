import {
  DEFAULT_SEA_STATE,
  DEG_TO_RAD,
  KNOTS_TO_MPS,
  MPS_TO_KNOTS,
  RAD_TO_DEG,
  type FieldMappingSpec,
  type RawTelemetryRecord,
  type SeaStateParams,
  type TelemetryFieldKey,
} from "@/contracts";
import {
  createGeoProjector,
  createWindModel,
  headingToForwardXZ,
  normalizeAngle2Pi,
  normalizeAnglePi,
} from "@/domain";
import {
  normalizeRawTelemetryRows,
  type TelemetryImportIssue,
  type TelemetryImportReport,
} from "./csvJsonAdapter";

export interface NmeaParserOptions {
  readonly seaState?: SeaStateParams;
  readonly name?: string;
  /** Default magnetic variation in degrees (East positive, West negative) used for HDM when RMC omits magvar. */
  readonly magneticVariationDeg?: number;
  /** Require valid `*HH` checksum on every sentence (default `true`). */
  readonly requireChecksum?: boolean;
}

export type ParsedNmeaSentence =
  | {
      readonly kind: "rmc";
      readonly timestampSec: number | null;
      readonly valid: boolean;
      readonly latDeg: number | null;
      readonly lonDeg: number | null;
      readonly sogMps: number | null;
      readonly cogRad: number | null;
      readonly magVarDeg: number | null;
    }
  | {
      readonly kind: "vtg";
      readonly cogRad: number | null;
      readonly sogMps: number | null;
    }
  | {
      readonly kind: "hdt";
      readonly headingRad: number;
    }
  | {
      readonly kind: "hdm";
      readonly headingMagRad: number;
    }
  | {
      readonly kind: "mwv";
      readonly reference: "R" | "T";
      readonly angleRad: number;
      readonly speedMps: number;
      readonly valid: boolean;
    }
  | {
      readonly kind: "mwd";
      readonly trueWindDirRad: number | null;
      readonly trueWindSpeedMps: number | null;
    }
  | {
      readonly kind: "xdr";
      readonly rollRad: number | null;
      readonly pitchRad: number | null;
      readonly rudderAngleRad: number | null;
    }
  | {
      readonly kind: "rsa";
      readonly rudderAngleRad: number;
    }
  | {
      readonly kind: "unsupported";
      readonly sentenceType: string;
    }
  | {
      readonly kind: "invalid";
      readonly reason: "bad-checksum" | "malformed";
    };

/** Computes the 2-character uppercase hex XOR checksum for the body between `$` and `*`. */
export function computeNmeaChecksum(body: string): string {
  let xor = 0;
  for (let i = 0; i < body.length; i++) {
    xor ^= body.charCodeAt(i) & 0xff;
  }
  return xor.toString(16).toUpperCase().padStart(2, "0");
}

/** Validates an NMEA 0183 sentence's `$` / `!` framing and `*HH` XOR checksum. */
export function validateNmeaChecksum(sentence: string): boolean {
  const trimmed = sentence.trim();
  if (trimmed.length < 5 || (trimmed[0] !== "$" && trimmed[0] !== "!")) return false;
  const starIdx = trimmed.lastIndexOf("*");
  if (starIdx <= 1 || starIdx + 3 !== trimmed.length) return false;
  const declared = trimmed.slice(starIdx + 1);
  if (!/^[0-9A-Fa-f]{2}$/.test(declared)) return false;
  const expected = computeNmeaChecksum(trimmed.slice(1, starIdx));
  return expected === declared.toUpperCase();
}

/** Formats a complete NMEA 0183 sentence `$<body>*<HH>` with valid XOR checksum. */
export function formatNmeaSentence(body: string): string {
  const clean = body.startsWith("$") || body.startsWith("!") ? body.slice(1) : body;
  return `$${clean}*${computeNmeaChecksum(clean)}`;
}

function parseFinite(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function parseNmeaCoord(
  raw: string | undefined,
  hemisphere: string | undefined,
  maxDeg: number,
  posHemi: string,
  negHemi: string,
): number | null {
  if (!raw || !hemisphere) return null;
  const trimmed = raw.trim();
  const hemi = hemisphere.trim().toUpperCase();
  if (hemi !== posHemi && hemi !== negHemi) return null;
  const dotIdx = trimmed.indexOf(".");
  const intPart = dotIdx === -1 ? trimmed : trimmed.slice(0, dotIdx);
  if (!/^\d{3,5}$/.test(intPart)) return null;
  const degLen = intPart.length - 2;
  const deg = Number(intPart.slice(0, degLen));
  const min = Number(trimmed.slice(degLen));
  if (!Number.isFinite(deg) || !Number.isFinite(min) || min < 0 || min >= 60) return null;
  const decimal = deg + min / 60;
  if (decimal > maxDeg) return null;
  return hemi === negHemi ? -decimal : decimal;
}

function parseRmcTimestampSec(
  timeStr: string | undefined,
  dateStr: string | undefined,
): number | null {
  if (!timeStr) return null;
  const t = timeStr.trim();
  const timeMatch = /^(\d{2})(\d{2})(\d{2}(?:\.\d+)?)$/.exec(t);
  if (!timeMatch) return null;
  const hh = Number(timeMatch[1]);
  const mm = Number(timeMatch[2]);
  const ss = Number(timeMatch[3]);
  if (hh > 23 || mm > 59 || ss >= 60) return null;
  const secOfDay = hh * 3600 + mm * 60 + ss;

  const d = (dateStr ?? "").trim();
  if (d === "") return secOfDay;
  const dateMatch = /^(\d{2})(\d{2})(\d{2})$/.exec(d);
  if (!dateMatch) return null;
  const dd = Number(dateMatch[1]);
  const mo = Number(dateMatch[2]);
  const yy = Number(dateMatch[3]);
  if (dd < 1 || dd > 31 || mo < 1 || mo > 12) return null;
  const year = yy < 80 ? 2000 + yy : 1900 + yy;
  const dayStartSec = Date.UTC(year, mo - 1, dd) / 1000;
  return dayStartSec + secOfDay;
}

function convertNmeaWindSpeed(speed: number, unit: string | undefined): number | null {
  const u = (unit ?? "").trim().toUpperCase();
  if (u === "N") return speed * KNOTS_TO_MPS;
  if (u === "M") return speed;
  if (u === "K") return speed / 3.6;
  return null;
}

/** Parses one NMEA 0183 line into a structured sentence object (shared by batch and live WS adapters). */
export function parseNmeaSentence(line: string, requireChecksum = true): ParsedNmeaSentence {
  const trimmed = line.trim();
  const startIdx = Math.max(trimmed.indexOf("$"), trimmed.indexOf("!"));
  if (startIdx < 0) return { kind: "invalid", reason: "malformed" };
  const sentence = trimmed.slice(startIdx);
  const starIdx = sentence.lastIndexOf("*");

  if (starIdx >= 0) {
    if (!validateNmeaChecksum(sentence)) return { kind: "invalid", reason: "bad-checksum" };
  } else if (requireChecksum) {
    return { kind: "invalid", reason: "bad-checksum" };
  }

  const body = starIdx >= 0 ? sentence.slice(1, starIdx) : sentence.slice(1);
  const fields = body.split(",");
  const tag = (fields[0] ?? "").trim().toUpperCase();
  if (tag.length < 3 || !/^[A-Z0-9]+$/.test(tag)) {
    return { kind: "invalid", reason: "malformed" };
  }
  const type = tag.slice(-3);

  switch (type) {
    case "RMC": {
      const status = (fields[2] ?? "").trim().toUpperCase();
      const valid = status === "A";
      const timestampSec = parseRmcTimestampSec(fields[1], fields[9]);
      const latDeg = parseNmeaCoord(fields[3], fields[4], 90, "N", "S");
      const lonDeg = parseNmeaCoord(fields[5], fields[6], 180, "E", "W");
      const sogKn = parseFinite(fields[7]);
      const cogDeg = parseFinite(fields[8]);
      const magVarRaw = parseFinite(fields[10]);
      const magHemi = (fields[11] ?? "").trim().toUpperCase();
      const magVarDeg =
        magVarRaw !== null && (magHemi === "E" || magHemi === "W")
          ? magHemi === "W"
            ? -magVarRaw
            : magVarRaw
          : null;
      return {
        kind: "rmc",
        timestampSec,
        valid,
        latDeg,
        lonDeg,
        sogMps: sogKn !== null && sogKn >= 0 ? sogKn * KNOTS_TO_MPS : null,
        cogRad: cogDeg !== null ? normalizeAngle2Pi(cogDeg * DEG_TO_RAD) : null,
        magVarDeg,
      };
    }

    case "VTG": {
      const cogTrueDeg =
        (fields[2] ?? "").trim().toUpperCase() === "T" ? parseFinite(fields[1]) : null;
      const sogKn = (fields[6] ?? "").trim().toUpperCase() === "N" ? parseFinite(fields[5]) : null;
      const sogKmh = (fields[8] ?? "").trim().toUpperCase() === "K" ? parseFinite(fields[7]) : null;
      const sogMps =
        sogKn !== null && sogKn >= 0
          ? sogKn * KNOTS_TO_MPS
          : sogKmh !== null && sogKmh >= 0
            ? sogKmh / 3.6
            : null;
      return {
        kind: "vtg",
        cogRad: cogTrueDeg !== null ? normalizeAngle2Pi(cogTrueDeg * DEG_TO_RAD) : null,
        sogMps,
      };
    }

    case "HDT": {
      const hdgDeg = parseFinite(fields[1]);
      if (hdgDeg === null) return { kind: "invalid", reason: "malformed" };
      return { kind: "hdt", headingRad: normalizeAngle2Pi(hdgDeg * DEG_TO_RAD) };
    }

    case "HDM": {
      const hdgDeg = parseFinite(fields[1]);
      if (hdgDeg === null) return { kind: "invalid", reason: "malformed" };
      return { kind: "hdm", headingMagRad: normalizeAngle2Pi(hdgDeg * DEG_TO_RAD) };
    }

    case "MWV": {
      const angleDeg = parseFinite(fields[1]);
      const ref = (fields[2] ?? "").trim().toUpperCase();
      const speedRaw = parseFinite(fields[3]);
      const speedMps =
        speedRaw !== null && speedRaw >= 0 ? convertNmeaWindSpeed(speedRaw, fields[4]) : null;
      const valid = (fields[5] ?? "").trim().toUpperCase() === "A";
      if (angleDeg === null || (ref !== "R" && ref !== "T") || speedMps === null) {
        return { kind: "invalid", reason: "malformed" };
      }
      return {
        kind: "mwv",
        reference: ref,
        angleRad: normalizeAnglePi(angleDeg * DEG_TO_RAD),
        speedMps,
        valid,
      };
    }

    case "MWD": {
      const dirDeg = (fields[2] ?? "").trim().toUpperCase() === "T" ? parseFinite(fields[1]) : null;
      const spdKn = (fields[6] ?? "").trim().toUpperCase() === "N" ? parseFinite(fields[5]) : null;
      const spdMps = (fields[8] ?? "").trim().toUpperCase() === "M" ? parseFinite(fields[7]) : null;
      const trueWindSpeedMps =
        spdMps !== null && spdMps >= 0
          ? spdMps
          : spdKn !== null && spdKn >= 0
            ? spdKn * KNOTS_TO_MPS
            : null;
      return {
        kind: "mwd",
        trueWindDirRad: dirDeg !== null ? normalizeAngle2Pi(dirDeg * DEG_TO_RAD) : null,
        trueWindSpeedMps,
      };
    }

    case "XDR": {
      let rollRad: number | null = null;
      let pitchRad: number | null = null;
      let rudderAngleRad: number | null = null;
      for (let i = 1; i + 3 < fields.length; i += 4) {
        const val = parseFinite(fields[i + 1]);
        const unit = (fields[i + 2] ?? "").trim().toUpperCase();
        const id = (fields[i + 3] ?? "").trim().toLowerCase();
        if (val === null) continue;
        const rad = unit === "D" ? val * DEG_TO_RAD : unit === "R" ? val : null;
        if (rad === null) continue;
        if (id.includes("roll") || id.includes("heel")) {
          rollRad = normalizeAnglePi(rad);
        } else if (id.includes("pitch") || id.includes("ptch")) {
          pitchRad = normalizeAnglePi(rad);
        } else if (id.includes("rudder") || id.includes("rsa")) {
          rudderAngleRad = normalizeAnglePi(rad);
        }
      }
      return { kind: "xdr", rollRad, pitchRad, rudderAngleRad };
    }

    case "RSA": {
      const val = parseFinite(fields[1]);
      const valid = (fields[2] ?? "").trim().toUpperCase() === "A";
      if (!valid || val === null) return { kind: "invalid", reason: "malformed" };
      return { kind: "rsa", rudderAngleRad: normalizeAnglePi(val * DEG_TO_RAD) };
    }

    default:
      return { kind: "unsupported", sentenceType: type };
  }
}

interface NmeaEpoch {
  timestampSec: number | null;
  latDeg: number | null;
  lonDeg: number | null;
  sogMps: number | null;
  cogRad: number | null;
  magVarDeg: number | null;
  hdtRad: number | null;
  hdmRad: number | null;
  hasVtg: boolean;
  hasMwvR: boolean;
  hasMwvT: boolean;
  apparentWindAngleRad: number | null;
  apparentWindSpeedMps: number | null;
  trueWindAngleRad: number | null;
  trueWindSpeedMps: number | null;
  trueWindDirRad: number | null;
  rollRad: number | null;
  pitchRad: number | null;
  rudderAngleRad: number | null;
}

function createEmptyEpoch(): NmeaEpoch {
  return {
    timestampSec: null,
    latDeg: null,
    lonDeg: null,
    sogMps: null,
    cogRad: null,
    magVarDeg: null,
    hdtRad: null,
    hdmRad: null,
    hasVtg: false,
    hasMwvR: false,
    hasMwvT: false,
    apparentWindAngleRad: null,
    apparentWindSpeedMps: null,
    trueWindAngleRad: null,
    trueWindSpeedMps: null,
    trueWindDirRad: null,
    rollRad: null,
    pitchRad: null,
    rudderAngleRad: null,
  };
}

function mergePendingInto(target: NmeaEpoch, pending: NmeaEpoch): void {
  if (target.sogMps === null && pending.sogMps !== null) target.sogMps = pending.sogMps;
  if (target.cogRad === null && pending.cogRad !== null) target.cogRad = pending.cogRad;
  if (target.hdtRad === null && pending.hdtRad !== null) target.hdtRad = pending.hdtRad;
  if (target.hdmRad === null && pending.hdmRad !== null) target.hdmRad = pending.hdmRad;
  if (target.apparentWindAngleRad === null && pending.apparentWindAngleRad !== null) {
    target.apparentWindAngleRad = pending.apparentWindAngleRad;
    target.apparentWindSpeedMps = pending.apparentWindSpeedMps;
    target.hasMwvR = true;
  }
  if (target.trueWindAngleRad === null && pending.trueWindAngleRad !== null) {
    target.trueWindAngleRad = pending.trueWindAngleRad;
    target.trueWindSpeedMps = pending.trueWindSpeedMps;
    target.hasMwvT = true;
  }
  if (target.trueWindDirRad === null && pending.trueWindDirRad !== null) {
    target.trueWindDirRad = pending.trueWindDirRad;
  }
  if (target.trueWindSpeedMps === null && pending.trueWindSpeedMps !== null) {
    target.trueWindSpeedMps = pending.trueWindSpeedMps;
  }
  if (target.rollRad === null && pending.rollRad !== null) target.rollRad = pending.rollRad;
  if (target.pitchRad === null && pending.pitchRad !== null) target.pitchRad = pending.pitchRad;
  if (target.rudderAngleRad === null && pending.rudderAngleRad !== null) {
    target.rudderAngleRad = pending.rudderAngleRad;
  }
}

function applyAuxSentence(
  epoch: NmeaEpoch,
  sentence: Exclude<ParsedNmeaSentence, { kind: "rmc" | "unsupported" | "invalid" }>,
): boolean {
  switch (sentence.kind) {
    case "vtg":
      if (epoch.hasVtg) return false;
      epoch.hasVtg = true;
      if (sentence.cogRad !== null) epoch.cogRad = sentence.cogRad;
      if (sentence.sogMps !== null) epoch.sogMps = sentence.sogMps;
      return true;
    case "hdt":
      if (epoch.hdtRad !== null) return false;
      epoch.hdtRad = sentence.headingRad;
      return true;
    case "hdm":
      if (epoch.hdmRad !== null) return false;
      epoch.hdmRad = sentence.headingMagRad;
      return true;
    case "mwv":
      if (!sentence.valid) return true;
      if (sentence.reference === "R") {
        if (epoch.hasMwvR) return false;
        epoch.hasMwvR = true;
        epoch.apparentWindAngleRad = sentence.angleRad;
        epoch.apparentWindSpeedMps = sentence.speedMps;
        return true;
      }
      if (epoch.hasMwvT) return false;
      epoch.hasMwvT = true;
      epoch.trueWindAngleRad = sentence.angleRad;
      epoch.trueWindSpeedMps = sentence.speedMps;
      return true;
    case "mwd":
      if (epoch.trueWindDirRad !== null) return false;
      if (sentence.trueWindDirRad !== null) epoch.trueWindDirRad = sentence.trueWindDirRad;
      if (sentence.trueWindSpeedMps !== null) epoch.trueWindSpeedMps = sentence.trueWindSpeedMps;
      return true;
    case "xdr": {
      const collides =
        (sentence.rollRad !== null && epoch.rollRad !== null) ||
        (sentence.pitchRad !== null && epoch.pitchRad !== null) ||
        (sentence.rudderAngleRad !== null && epoch.rudderAngleRad !== null);
      if (collides) return false;
      if (sentence.rollRad !== null) epoch.rollRad = sentence.rollRad;
      if (sentence.pitchRad !== null) epoch.pitchRad = sentence.pitchRad;
      if (sentence.rudderAngleRad !== null) epoch.rudderAngleRad = sentence.rudderAngleRad;
      return true;
    }
    case "rsa":
      if (epoch.rudderAngleRad !== null) return false;
      epoch.rudderAngleRad = sentence.rudderAngleRad;
      return true;
  }
}

/**
 * Parses an NMEA 0183 log (RMC, VTG, HDT, HDM, MWV T/R, MWD, XDR, RSA) into a
 * `CanonicalTelemetryDataset` with full field provenance and structured issues.
 */
export function parseNmea(text: string, options: NmeaParserOptions = {}): TelemetryImportReport {
  const body = text.replace(/^\uFEFF/, "");
  const rawLines = body.split(/\r?\n|\r/).filter((line) => line.trim() !== "");
  if (rawLines.length === 0) {
    return {
      dataset: null,
      issues: [{ severity: "error", code: "empty", rows: 0, firstRow: 0 }],
      rowCount: 0,
    };
  }

  const requireChecksum = options.requireChecksum ?? true;
  const defaultMagVarDeg = options.magneticVariationDeg ?? 0;

  const epochs: NmeaEpoch[] = [];
  let openEpoch: NmeaEpoch | null = null;
  let pendingBeforeRmc = createEmptyEpoch();
  let lastMagVarDeg = defaultMagVarDeg;
  let badChecksumCount = 0;
  let firstBadChecksumRow = 0;
  let recognizedCount = 0;

  function flushOpen(): void {
    if (openEpoch !== null) {
      epochs.push(openEpoch);
      openEpoch = null;
    }
  }

  rawLines.forEach((line, index) => {
    const lineNo = index + 1;
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) return;
    const parsed = parseNmeaSentence(trimmed, requireChecksum);
    if (parsed.kind === "invalid") {
      if (parsed.reason === "bad-checksum") {
        badChecksumCount++;
        if (firstBadChecksumRow === 0) firstBadChecksumRow = lineNo;
      }
      return;
    }
    if (parsed.kind === "unsupported") return;
    recognizedCount++;

    if (parsed.kind === "rmc") {
      if (parsed.magVarDeg !== null) lastMagVarDeg = parsed.magVarDeg;
      if (!parsed.valid) {
        // Record void RMC as missing-position epoch so diagnostics surface lost GPS fixes.
        if (parsed.timestampSec !== null) {
          flushOpen();
          const voidEpoch = createEmptyEpoch();
          voidEpoch.timestampSec = parsed.timestampSec;
          epochs.push(voidEpoch);
        }
        return;
      }
      if (
        openEpoch !== null &&
        openEpoch.timestampSec !== null &&
        parsed.timestampSec !== null &&
        openEpoch.timestampSec !== parsed.timestampSec
      ) {
        flushOpen();
      }
      if (openEpoch === null) {
        openEpoch = createEmptyEpoch();
        mergePendingInto(openEpoch, pendingBeforeRmc);
        pendingBeforeRmc = createEmptyEpoch();
      }
      if (parsed.timestampSec !== null) openEpoch.timestampSec = parsed.timestampSec;
      if (parsed.latDeg !== null) openEpoch.latDeg = parsed.latDeg;
      if (parsed.lonDeg !== null) openEpoch.lonDeg = parsed.lonDeg;
      if (parsed.sogMps !== null && openEpoch.sogMps === null) openEpoch.sogMps = parsed.sogMps;
      if (parsed.cogRad !== null && openEpoch.cogRad === null) openEpoch.cogRad = parsed.cogRad;
      if (parsed.magVarDeg !== null) openEpoch.magVarDeg = parsed.magVarDeg;
      return;
    }

    if (openEpoch === null) {
      applyAuxSentence(pendingBeforeRmc, parsed);
    } else if (!applyAuxSentence(openEpoch, parsed)) {
      // A repeated sensor type signals the next epoch's pre-RMC block has begun.
      flushOpen();
      applyAuxSentence(pendingBeforeRmc, parsed);
    }
  });
  flushOpen();

  const extraIssues: TelemetryImportIssue[] = [];
  if (badChecksumCount > 0) {
    extraIssues.push({
      severity: "warning",
      code: "bad-checksum",
      rows: badChecksumCount,
      firstRow: firstBadChecksumRow,
    });
  }

  if (recognizedCount === 0) {
    return {
      dataset: null,
      issues: [{ severity: "error", code: "unreadable", rows: 0, firstRow: 0 }, ...extraIssues],
      rowCount: rawLines.length,
    };
  }

  if (epochs.length === 0) {
    return {
      dataset: null,
      issues: [{ severity: "error", code: "no-valid-rows", rows: 0, firstRow: 0 }, ...extraIssues],
      rowCount: rawLines.length,
    };
  }

  // Convert coalesced epochs into canonical SI raw records & track which optional columns exist.
  const presentOptional = new Set<TelemetryFieldKey>();
  const rows: RawTelemetryRecord[] = epochs.map((epoch) => {
    const magVarDeg = epoch.magVarDeg ?? lastMagVarDeg;
    const headingRad =
      epoch.hdtRad !== null
        ? epoch.hdtRad
        : epoch.hdmRad !== null
          ? normalizeAngle2Pi(epoch.hdmRad + magVarDeg * DEG_TO_RAD)
          : null;
    const refHeading = headingRad ?? epoch.cogRad;
    const trueWindDirRad =
      epoch.trueWindDirRad !== null
        ? epoch.trueWindDirRad
        : epoch.trueWindAngleRad !== null && refHeading !== null
          ? normalizeAngle2Pi(refHeading + epoch.trueWindAngleRad)
          : null;

    const record: Record<string, number | null> = {
      timestampSec: epoch.timestampSec,
      lat: epoch.latDeg,
      lon: epoch.lonDeg,
      sogMps: epoch.sogMps,
      cogRad: epoch.cogRad,
      headingRad,
      trueWindSpeedMps: epoch.trueWindSpeedMps,
      trueWindDirRad,
      apparentWindSpeedMps: epoch.apparentWindSpeedMps,
      apparentWindAngleRad: epoch.apparentWindAngleRad,
      rollRad: epoch.rollRad,
      pitchRad: epoch.pitchRad,
      rudderAngleRad: epoch.rudderAngleRad,
    };

    for (const key of [
      "sogMps",
      "cogRad",
      "headingRad",
      "trueWindSpeedMps",
      "trueWindDirRad",
      "apparentWindSpeedMps",
      "apparentWindAngleRad",
      "rollRad",
      "pitchRad",
      "rudderAngleRad",
    ] as const) {
      if (record[key] !== null) presentOptional.add(key);
    }
    return record;
  });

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
    units: { angle: "rad", speed: "mps", time: "sec" },
  };

  return normalizeRawTelemetryRows(rows, mapping, {
    source: "imported-nmea",
    id: "imported-nmea",
    name: options.name ?? "Imported NMEA voyage",
    seaState: options.seaState ?? DEFAULT_SEA_STATE,
    extraIssues,
  });
}

export function createNmeaParser(options: NmeaParserOptions = {}) {
  return {
    parseWithIssues(text: string): TelemetryImportReport {
      return parseNmea(text, options);
    },
  };
}

// Demonstration NMEA 0183 fixture

function toNmeaLat(latDeg: number): [string, string] {
  const hemi = latDeg < 0 ? "S" : "N";
  const abs = Math.abs(latDeg);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60;
  return [`${String(deg).padStart(2, "0")}${min.toFixed(5).padStart(8, "0")}`, hemi];
}

function toNmeaLon(lonDeg: number): [string, string] {
  const hemi = lonDeg < 0 ? "W" : "E";
  const abs = Math.abs(lonDeg);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60;
  return [`${String(deg).padStart(3, "0")}${min.toFixed(5).padStart(8, "0")}`, hemi];
}

function toNmeaUtcTime(date: Date): string {
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  const cs = String(Math.floor(date.getUTCMilliseconds() / 10)).padStart(2, "0");
  return `${hh}${mm}${ss}.${cs}`;
}

function toNmeaUtcDate(date: Date): string {
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const mo = String(date.getUTCMonth() + 1).padStart(2, "0");
  const yy = String(date.getUTCFullYear() % 100).padStart(2, "0");
  return `${dd}${mo}${yy}`;
}

/**
 * Generates a realistic 45-second NMEA 0183 log (RMC, VTG, HDT, MWV T/R, XDR heel/pitch/rudder)
 * with valid `*HH` checksums for instant offline client demonstrations.
 */
export function createSampleNmea(): string {
  const startGeo = { latDeg: 36.054, lonDeg: 120.412 };
  const startEpochMs = Date.UTC(2026, 5, 18, 10, 0, 0);
  const projector = createGeoProjector();
  const windModel = createWindModel();
  const origin = {
    originGeo: startGeo,
    cosLat0: Math.cos(startGeo.latDeg * DEG_TO_RAD),
  };

  const lines: string[] = [];
  let x = 0;
  let z = 0;
  const stepSec = 0.5;
  const steps = 91;

  for (let i = 0; i < steps; i++) {
    const t = i * stepSec;
    const date = new Date(startEpochMs + Math.round(t * 1000));
    const tackBlend = (1 + Math.tanh((t - 20) / 4)) / 2;
    const twdDeg = 45 + 2 * Math.sin(0.2 * t);
    const twsMps = 6.8 + 0.5 * Math.sin(0.35 * t);
    const headingDeg = (90 - 95 * tackBlend + 360) % 360;
    const leewayDeg = tackBlend < 0.5 ? 4 : -4;
    const cogDeg = (headingDeg + leewayDeg + 360) % 360;
    const sogMps = 3.4 - 0.8 * Math.exp(-(((t - 20) / 4) ** 2)) + 0.3 * tackBlend;

    const headingRad = normalizeAngle2Pi(headingDeg * DEG_TO_RAD);
    const cogRad = normalizeAngle2Pi(cogDeg * DEG_TO_RAD);
    const twdRad = normalizeAngle2Pi(twdDeg * DEG_TO_RAD);
    const forwardCog = headingToForwardXZ(cogRad);
    const vx = sogMps * forwardCog.x;
    const vz = sogMps * forwardCog.z;

    const apparent = windModel.computeApparentWind(
      { trueWindSpeedMps: twsMps, trueWindDirRad: twdRad },
      { x: vx, y: 0, z: vz },
      headingRad,
    );
    const twaDeg = (twdDeg - headingDeg + 360) % 360;
    const awaDeg = (apparent.apparentWindAngleRad * RAD_TO_DEG + 360) % 360;
    const rollDeg =
      -Math.sin(apparent.apparentWindAngleRad) * 18 * (apparent.apparentWindSpeedMps / 8);
    const pitchDeg = 1.5 * Math.sin(0.9 * t);
    const rudderDeg = -14 * Math.exp(-(((t - 20) / 3.5) ** 2));

    const { latDeg, lonDeg } = projector.localToGeo({ x, y: 0, z }, origin);
    const [latStr, latHemi] = toNmeaLat(latDeg);
    const [lonStr, lonHemi] = toNmeaLon(lonDeg);
    const sogKn = sogMps * MPS_TO_KNOTS;

    lines.push(
      formatNmeaSentence(
        `GPRMC,${toNmeaUtcTime(date)},A,${latStr},${latHemi},${lonStr},${lonHemi},${sogKn.toFixed(2)},${cogDeg.toFixed(1)},${toNmeaUtcDate(date)},5.2,W,A`,
      ),
    );
    lines.push(
      formatNmeaSentence(
        `GPVTG,${cogDeg.toFixed(1)},T,,M,${sogKn.toFixed(2)},N,${(sogMps * 3.6).toFixed(2)},K,A`,
      ),
    );
    lines.push(formatNmeaSentence(`HEHDT,${headingDeg.toFixed(1)},T`));
    lines.push(
      formatNmeaSentence(
        `WIMWV,${awaDeg.toFixed(1)},R,${(apparent.apparentWindSpeedMps * MPS_TO_KNOTS).toFixed(2)},N,A`,
      ),
    );
    lines.push(
      formatNmeaSentence(`WIMWV,${twaDeg.toFixed(1)},T,${(twsMps * MPS_TO_KNOTS).toFixed(2)},N,A`),
    );
    lines.push(
      formatNmeaSentence(
        `IIXDR,A,${rollDeg.toFixed(2)},D,ROLL,A,${pitchDeg.toFixed(2)},D,PITCH,A,${rudderDeg.toFixed(2)},D,RUDDER`,
      ),
    );

    x += vx * stepSec;
    z += vz * stepSec;
  }

  return `${lines.join("\r\n")}\r\n`;
}
