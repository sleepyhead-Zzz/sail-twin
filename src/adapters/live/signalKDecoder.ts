import { MAX_RUDDER_RAD, type CanonicalTelemetryFrame } from "@/contracts";
import { clamp, normalizeAngle2Pi, normalizeAnglePi } from "@/domain";

export interface SignalKDecodeState {
  headingRad: number | null;
  pitchRad: number | null;
  rollRad: number | null;
  sogMps: number | null;
  cogRad: number | null;
  trueWindSpeedMps: number | null;
  trueWindDirRad: number | null;
  apparentWindSpeedMps: number | null;
  apparentWindAngleRad: number | null;
  rudderAngleRad: number | null;
  magVarRad: number;
}

export interface SignalKDecodeResult {
  readonly frames: readonly CanonicalTelemetryFrame[];
  readonly dropped: number;
  readonly latencyMs: number | null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Decodes a Signal K delta JSON message into canonical telemetry frames. */
export function decodeSignalKMessage(
  rawText: string,
  receivedAtMs: number,
  state: SignalKDecodeState,
  applyGeo: (latDeg: number, lonDeg: number) => void,
  synthesizeFrame: (
    receivedAtMs: number,
    explicitTimestampSec: number | null,
  ) => CanonicalTelemetryFrame | null,
): SignalKDecodeResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { frames: [], dropped: 1, latencyMs: null };
  }
  if (!isRecord(parsed)) return { frames: [], dropped: 1, latencyMs: null };

  // Signal K server hello greeting has `name`/`version` and no `updates`.
  if (!Array.isArray(parsed.updates)) {
    if (typeof parsed.version === "string" || typeof parsed.name === "string") {
      return { frames: [], dropped: 0, latencyMs: null };
    }
    return { frames: [], dropped: 1, latencyMs: null };
  }

  let applied = 0;
  let latestSourceMs: number | null = null;
  let sawTrueHeading = false;
  let sawTrueWindDir = false;
  let pendingTwa: number | null = null;

  for (const update of parsed.updates) {
    if (!isRecord(update) || !Array.isArray(update.values)) continue;
    const tsMs = parseIsoMs(update.timestamp);
    if (tsMs !== null) latestSourceMs = tsMs;

    for (const item of update.values) {
      if (!isRecord(item) || typeof item.path !== "string") continue;
      const { path, value } = item;
      switch (path) {
        case "navigation.position": {
          if (isRecord(value)) {
            const lat = finiteNumber(value.latitude);
            const lon = finiteNumber(value.longitude);
            if (lat !== null && lon !== null) {
              applyGeo(lat, lon);
              applied++;
            }
          }
          break;
        }
        case "navigation.speedOverGround": {
          const v = finiteNumber(value);
          if (v !== null && v >= 0) {
            state.sogMps = v;
            applied++;
          }
          break;
        }
        case "navigation.courseOverGroundTrue": {
          const v = finiteNumber(value);
          if (v !== null) {
            state.cogRad = normalizeAngle2Pi(v);
            applied++;
          }
          break;
        }
        case "navigation.headingTrue": {
          const v = finiteNumber(value);
          if (v !== null) {
            state.headingRad = normalizeAngle2Pi(v);
            sawTrueHeading = true;
            applied++;
          }
          break;
        }
        case "navigation.headingMagnetic": {
          const v = finiteNumber(value);
          if (v !== null && !sawTrueHeading) {
            state.headingRad = normalizeAngle2Pi(v + state.magVarRad);
            applied++;
          }
          break;
        }
        case "navigation.magneticVariation": {
          const v = finiteNumber(value);
          if (v !== null) {
            state.magVarRad = normalizeAnglePi(v);
            applied++;
          }
          break;
        }
        case "navigation.attitude": {
          if (isRecord(value)) {
            const roll = finiteNumber(value.roll);
            const pitch = finiteNumber(value.pitch);
            const yaw = finiteNumber(value.yaw);
            if (roll !== null) {
              state.rollRad = clamp(normalizeAnglePi(roll), -Math.PI / 2, Math.PI / 2);
              applied++;
            }
            if (pitch !== null) {
              state.pitchRad = clamp(normalizeAnglePi(pitch), -Math.PI / 2, Math.PI / 2);
              applied++;
            }
            if (yaw !== null && !sawTrueHeading && state.headingRad === null) {
              state.headingRad = normalizeAngle2Pi(yaw);
              applied++;
            }
          }
          break;
        }
        case "environment.wind.speedTrue": {
          const v = finiteNumber(value);
          if (v !== null && v >= 0) {
            state.trueWindSpeedMps = v;
            applied++;
          }
          break;
        }
        case "environment.wind.directionTrue": {
          const v = finiteNumber(value);
          if (v !== null) {
            state.trueWindDirRad = normalizeAngle2Pi(v);
            sawTrueWindDir = true;
            applied++;
          }
          break;
        }
        case "environment.wind.angleTrueWater":
        case "environment.wind.angleTrueGround": {
          const v = finiteNumber(value);
          if (v !== null) {
            pendingTwa = normalizeAnglePi(v);
            applied++;
          }
          break;
        }
        case "environment.wind.speedApparent": {
          const v = finiteNumber(value);
          if (v !== null && v >= 0) {
            state.apparentWindSpeedMps = v;
            applied++;
          }
          break;
        }
        case "environment.wind.angleApparent": {
          const v = finiteNumber(value);
          if (v !== null) {
            state.apparentWindAngleRad = normalizeAnglePi(v);
            applied++;
          }
          break;
        }
        case "steering.rudderAngle": {
          const v = finiteNumber(value);
          if (v !== null) {
            state.rudderAngleRad = clamp(normalizeAnglePi(v), -MAX_RUDDER_RAD, MAX_RUDDER_RAD);
            applied++;
          }
          break;
        }
        default:
          break;
      }
    }
  }

  if (pendingTwa !== null && !sawTrueWindDir) {
    const refHdg = state.headingRad ?? state.cogRad ?? 0;
    state.trueWindDirRad = normalizeAngle2Pi(refHdg + pendingTwa);
  }

  if (applied === 0) return { frames: [], dropped: 0, latencyMs: null };
  const frame = synthesizeFrame(receivedAtMs, null);
  if (!frame) return { frames: [], dropped: 1, latencyMs: null };
  const latencyMs =
    latestSourceMs !== null ? Math.max(0, Math.min(60_000, receivedAtMs - latestSourceMs)) : null;
  return { frames: [frame], dropped: 0, latencyMs };
}
