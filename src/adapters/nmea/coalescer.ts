import {
  DEFAULT_SEA_STATE,
  DEG_TO_RAD,
  type FieldMappingSpec,
  type RawTelemetryRecord,
  type TelemetryFieldKey,
} from "@/contracts";
import { normalizeAngle2Pi } from "@/domain";
import {
  normalizeRawTelemetryRows,
  type TelemetryImportIssue,
  type TelemetryImportReport,
} from "../csv";
import { parseNmeaSentence, type NmeaParserOptions, type ParsedNmeaSentence } from "./sentences";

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

const OPTIONAL_NMEA_FIELDS = [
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
] as const;

/**
 * Parses an NMEA 0183 log (RMC, VTG, HDT, HDM, MWV T/R, MWD, XDR, RSA) into a
 * `TelemetryDataset` with full field provenance and structured issues.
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

    for (const key of OPTIONAL_NMEA_FIELDS) {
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
