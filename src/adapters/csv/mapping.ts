import {
  DEG_TO_RAD,
  EARTH_RADIUS_M,
  KNOTS_TO_MPS,
  MAX_RUDDER_RAD,
  MPS_TO_KMH,
  TELEMETRY_FIELD_KEYS,
  type FieldMappingSpec,
  type FieldUnitOverride,
  type InputAngleUnit,
  type InputSpeedUnit,
  type InputTimestampUnit,
  type RawTelemetryRecord,
  type TelemetryFieldKey,
} from "@/contracts";
import { normalizeAngle2Pi, normalizeAnglePi } from "@/domain";

const TAU = 2 * Math.PI;
const HALF_TURN = Math.PI / 2;
export const MAX_EPOCH_SEC = 1e11;
/** No local position or speed on Earth lies beyond these. */
export const MAX_POSITION_M = Math.PI * EARTH_RADIUS_M;
const MAX_SPEED_MPS = 1000;

export interface FieldDomain {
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

export const FIELD_DOMAINS: Record<TelemetryFieldKey, FieldDomain> = {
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

export const ANGLE_SCALE: Record<InputAngleUnit, number> = { rad: 1, deg: DEG_TO_RAD };
export const FULL_TURN: Record<InputAngleUnit, number> = { rad: TAU, deg: 360 };
export const SPEED_SCALE: Record<InputSpeedUnit, number> = {
  mps: 1,
  knots: KNOTS_TO_MPS,
  kmh: 1 / MPS_TO_KMH,
};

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

export function resolveAngleUnit(
  mapping: FieldMappingSpec,
  key: TelemetryFieldKey,
): InputAngleUnit {
  const override = mapping.columnUnits?.[key];
  if (override === "rad" || override === "deg") return override;
  return mapping.units.angle ?? "rad";
}

export function resolveSpeedUnit(
  mapping: FieldMappingSpec,
  key: TelemetryFieldKey,
): InputSpeedUnit {
  const override = mapping.columnUnits?.[key];
  if (override === "mps" || override === "knots" || override === "kmh") return override;
  return mapping.units.speed ?? "mps";
}

export function resolveTimeUnit(mapping: FieldMappingSpec): InputTimestampUnit {
  const override = mapping.columnUnits?.timestampSec;
  if (override === "sec" || override === "ms" || override === "iso") return override;
  return mapping.units.time ?? "sec";
}

type Cell = RawTelemetryRecord[string];

/** NaN for anything that is not a plain number. */
export function toNumber(cell: Cell): number {
  if (typeof cell === "number") return cell;
  return typeof cell === "string" && cell.trim() !== "" ? Number(cell) : Number.NaN;
}

/** Wraps an angle into its canonical turn, leaving values already inside bit-identical. */
export function wrapAngle(rad: number, domain: FieldDomain): number {
  if (domain === BEARING) return rad >= 0 && rad < TAU ? rad : normalizeAngle2Pi(rad);
  return Math.abs(rad) <= Math.PI ? rad : normalizeAnglePi(rad);
}

const ISO_8601 =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?) ?(Z|[+-]\d{2}:?\d{2})?$/i;

/** Milliseconds for ISO stamps, otherwise the number in its own unit; NaN when unreadable. */
export function readTimestamp(cell: Cell, unit: InputTimestampUnit): number {
  if (unit !== "iso") return toNumber(cell);
  const match = ISO_8601.exec(String(cell).trim());
  if (!match) return Number.NaN;
  // Reading a stamp without an offset as local time would follow the host's clock changes.
  const [, date, time, offset = "Z"] = match;
  return Date.parse(`${date}T${time}${offset.replace(/^(.\d{2})(\d{2})$/, "$1:$2")}`);
}
