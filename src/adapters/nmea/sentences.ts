import { DEG_TO_RAD, KNOTS_TO_MPS, MPS_TO_KMH, type SeaStateParams } from "@/contracts";
import { normalizeAngle2Pi, normalizeAnglePi } from "@/domain";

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
  if (u === "K") return speed / MPS_TO_KMH;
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
            ? sogKmh / MPS_TO_KMH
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
