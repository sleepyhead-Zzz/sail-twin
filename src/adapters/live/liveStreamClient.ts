import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_LIVE_STREAM_STATS,
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_PARAMS,
  DEG_TO_RAD,
  MAX_RUDDER_RAD,
  createNeutralTelemetryFrame,
  isFiniteTelemetryFrame,
  type CanonicalTelemetryFrame,
  type GeoCoord,
  type LiveConnectionConfig,
  type LiveFrameListener,
  type LiveProtocol,
  type LiveStatusListener,
  type LiveStreamErrorDetail,
  type LiveStreamStats,
  type LiveStreamStatus,
  type SeaStateParams,
  type TelemetryStreamPort,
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
import { parseNmeaSentence } from "../nmeaAdapter";
import { createSimulatedVesselFeed, type SimulatedVesselFeedOptions } from "./simulatedVesselFeed";

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null;
  close(code?: number, reason?: string): void;
  send?(data: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface LiveStreamClientOptions {
  readonly seaState?: SeaStateParams;
  readonly webSocketFactory?: WebSocketFactory;
  readonly now?: () => number;
  readonly setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void;
  readonly setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  readonly clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
}

const DEFAULT_RECONNECT_BASE_MS = 1000;
const DEFAULT_RECONNECT_MAX_MS = 15_000;
const DEFAULT_DEGRADED_TIMEOUT_MS = 3000;
const STATUS_STATS_EMIT_INTERVAL_MS = 250;
const MAX_DERIVED_HEEL_RAD = 35 * DEG_TO_RAD;
const RUDDER_PER_YAW_M = 0.65 * BOAT_RIG_DIMENSIONS.loaM;

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

interface ValidatedUrlError {
  readonly message: string;
  readonly detail: LiveStreamErrorDetail;
}

function validateWsUrl(url: string): ValidatedUrlError | null {
  const trimmed = url.trim();
  if (!trimmed) {
    return {
      message: "WebSocket URL is required",
      detail: { code: "url-required" },
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      return {
        message: `Unsupported WebSocket scheme "${parsed.protocol}" (expected ws:// or wss://)`,
        detail: { code: "unsupported-scheme", params: { scheme: parsed.protocol } },
      };
    }
    return null;
  } catch (error) {
    const detailText = error instanceof Error ? error.message : "Invalid WebSocket URL";
    return {
      message:
        error instanceof Error
          ? `Invalid WebSocket URL: ${error.message}`
          : "Invalid WebSocket URL",
      detail: { code: "invalid-url", params: { detail: detailText } },
    };
  }
}

function cloneErrorDetail(
  detail: LiveStreamErrorDetail | null | undefined,
): LiveStreamErrorDetail | null {
  if (!detail) return null;
  return detail.params
    ? { code: detail.code, params: { ...detail.params } }
    : { code: detail.code };
}

interface LiveAccumulator {
  originGeo: GeoCoord | null;
  startTimeMs: number | null;
  lastTimestampSec: number;
  hasPosition: boolean;
  x: number;
  z: number;
  prevX: number;
  prevZ: number;
  prevY: number;
  prevHeadingRad: number;
  prevTimestampSec: number | null;
  headingRad: number | null;
  pitchRad: number | null;
  rollRad: number | null;
  sogMps: number | null;
  cogRad: number | null;
  vx: number | null;
  vy: number | null;
  vz: number | null;
  y: number | null;
  waveHeightM: number | null;
  trueWindSpeedMps: number | null;
  trueWindDirRad: number | null;
  apparentWindSpeedMps: number | null;
  apparentWindAngleRad: number | null;
  rudderAngleRad: number | null;
  mainSailAngleRad: number | null;
  jibSailAngleRad: number | null;
  magVarRad: number;
}

function createAccumulator(): LiveAccumulator {
  return {
    originGeo: null,
    startTimeMs: null,
    lastTimestampSec: 0,
    hasPosition: false,
    x: 0,
    z: 0,
    prevX: 0,
    prevZ: 0,
    prevY: 0,
    prevHeadingRad: 0,
    prevTimestampSec: null,
    headingRad: null,
    pitchRad: null,
    rollRad: null,
    sogMps: null,
    cogRad: null,
    vx: null,
    vy: null,
    vz: null,
    y: null,
    waveHeightM: null,
    trueWindSpeedMps: null,
    trueWindDirRad: null,
    apparentWindSpeedMps: null,
    apparentWindAngleRad: null,
    rudderAngleRad: null,
    mainSailAngleRad: null,
    jibSailAngleRad: null,
    magVarRad: 0,
  };
}

interface ParsedLiveBatch {
  readonly frames: readonly CanonicalTelemetryFrame[];
  readonly dropped: number;
  readonly latencyMs: number | null;
}

function createLiveMessageDecoder(seaState: SeaStateParams) {
  const projector = createGeoProjector();
  const waves = createWaveFieldSampler();
  const wind = createWindModel();
  let state = createAccumulator();

  function reset(): void {
    state = createAccumulator();
  }

  function applyGeo(latDeg: number, lonDeg: number): void {
    if (Math.abs(latDeg) > 90 || Math.abs(lonDeg) > 180) return;
    if (state.originGeo === null) {
      state.originGeo = { latDeg, lonDeg };
    }
    const local = projector.geoToLocal(
      { latDeg, lonDeg },
      { originGeo: state.originGeo, cosLat0: Math.cos(state.originGeo.latDeg * DEG_TO_RAD) },
    );
    state.x = local.x;
    state.z = local.z;
    state.hasPosition = true;
  }

  function synthesizeFrame(
    receivedAtMs: number,
    explicitTimestampSec: number | null,
  ): CanonicalTelemetryFrame | null {
    let timestampSec: number;
    if (explicitTimestampSec !== null && Number.isFinite(explicitTimestampSec)) {
      timestampSec = Math.max(state.lastTimestampSec, explicitTimestampSec);
    } else {
      if (state.startTimeMs === null) state.startTimeMs = receivedAtMs;
      timestampSec = Math.max(state.lastTimestampSec, (receivedAtMs - state.startTimeMs) / 1000);
    }

    const dt =
      state.prevTimestampSec !== null && timestampSec > state.prevTimestampSec
        ? timestampSec - state.prevTimestampSec
        : 0;
    const diffVx = dt > 0 ? (state.x - state.prevX) / dt : 0;
    const diffVz = dt > 0 ? (state.z - state.prevZ) / dt : 0;
    const dispSpeed = Math.hypot(diffVx, diffVz);

    let vx = state.vx;
    let vz = state.vz;
    if (vx === null || vz === null) {
      if (state.sogMps !== null) {
        const dir =
          state.cogRad ??
          (dispSpeed > 1e-4 ? normalizeAngle2Pi(Math.atan2(diffVx, 0 - diffVz)) : state.headingRad);
        if (dir !== null) {
          const forward = headingToForwardXZ(dir);
          vx = state.sogMps * forward.x;
          vz = state.sogMps * forward.z;
        } else {
          vx = diffVx;
          vz = diffVz;
        }
      } else {
        vx = diffVx;
        vz = diffVz;
      }
    }

    const sogMps = state.sogMps ?? Math.hypot(vx, vz);
    const cogRad =
      state.cogRad ??
      (Math.hypot(vx, vz) > 1e-4
        ? normalizeAngle2Pi(Math.atan2(vx, 0 - vz))
        : dispSpeed > 1e-4
          ? normalizeAngle2Pi(Math.atan2(diffVx, 0 - diffVz))
          : 0);
    const headingRad = state.headingRad ?? (sogMps > 0.2 ? cogRad : state.prevHeadingRad);

    const trueWindSpeedMps = state.trueWindSpeedMps ?? DEFAULT_WIND_PARAMS.trueWindSpeedMps;
    const trueWindDirRad = state.trueWindDirRad ?? DEFAULT_WIND_PARAMS.trueWindDirRad;

    const computedApparent = wind.computeApparentWind(
      { trueWindSpeedMps, trueWindDirRad },
      { x: vx, y: 0, z: vz },
      headingRad,
    );
    const apparentWindSpeedMps =
      state.apparentWindSpeedMps ?? computedApparent.apparentWindSpeedMps;
    const apparentWindAngleRad =
      state.apparentWindAngleRad ?? computedApparent.apparentWindAngleRad;

    const autoTrim = wind.computeAutoSailTrim(apparentWindAngleRad);
    const mainSailAngleRad = state.mainSailAngleRad ?? autoTrim.mainSailAngleRad;
    const jibSailAngleRad = state.jibSailAngleRad ?? autoTrim.jibSailAngleRad;

    const wave = waves.sample(state.x, state.z, timestampSec, seaState);
    const y = state.y ?? wave.elevationM;
    const waveHeightM = state.waveHeightM ?? wave.elevationM;
    const vy = state.vy ?? (dt > 0 ? (y - state.prevY) / dt : 0);

    const forward = headingToForwardXZ(headingRad);
    const starboard = headingToStarboardXZ(headingRad);
    const bowSlope = wave.slopeX * forward.x + wave.slopeZ * forward.z;
    const crossSlope = wave.slopeX * starboard.x + wave.slopeZ * starboard.z;

    const pitchRad = state.pitchRad ?? clamp(Math.atan(bowSlope), Math.PI / 2);
    const side = Math.sin(apparentWindAngleRad);
    const pressure = (apparentWindSpeedMps / 8) ** 2;
    const rollRad =
      state.rollRad ??
      clamp(-side * 0.39 * pressure - Math.abs(side) * 0.4 * crossSlope, MAX_DERIVED_HEEL_RAD);

    const yawRate = dt > 0 ? shortestAngleDelta(state.prevHeadingRad, headingRad) / dt : 0;
    const rudderAngleRad =
      state.rudderAngleRad ??
      clamp((RUDDER_PER_YAW_M * yawRate) / Math.max(sogMps, 0.5), MAX_RUDDER_RAD);

    const frame = createNeutralTelemetryFrame({
      timestampSec,
      x: state.x,
      y,
      z: state.z,
      headingRad,
      pitchRad,
      rollRad,
      sogMps,
      cogRad,
      vx,
      vy,
      vz,
      trueWindSpeedMps,
      trueWindDirRad,
      apparentWindSpeedMps,
      apparentWindAngleRad,
      rudderAngleRad,
      mainSailAngleRad,
      jibSailAngleRad,
      waveHeightM,
    });

    if (!isFiniteTelemetryFrame(frame)) return null;

    state.prevX = state.x;
    state.prevZ = state.z;
    state.prevY = y;
    state.prevHeadingRad = headingRad;
    state.prevTimestampSec = timestampSec;
    state.lastTimestampSec = timestampSec;
    // Clear single-shot velocity overrides so next delta derives cleanly if absent.
    state.vx = null;
    state.vy = null;
    state.vz = null;
    state.y = null;
    state.waveHeightM = null;
    return frame;
  }

  function decodeSignalK(rawText: string, receivedAtMs: number): ParsedLiveBatch {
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
                state.rollRad = clamp(normalizeAnglePi(roll), Math.PI / 2);
                applied++;
              }
              if (pitch !== null) {
                state.pitchRad = clamp(normalizeAnglePi(pitch), Math.PI / 2);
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
              state.rudderAngleRad = clamp(normalizeAnglePi(v), MAX_RUDDER_RAD);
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

  function applyJsonObject(
    obj: Record<string, unknown>,
    receivedAtMs: number,
  ): { readonly frame: CanonicalTelemetryFrame | null; readonly latencyMs: number | null } {
    let touched = false;
    const xVal = finiteNumber(obj.x);
    const zVal = finiteNumber(obj.z);
    if (xVal !== null && zVal !== null) {
      state.x = xVal;
      state.z = zVal;
      state.hasPosition = true;
      touched = true;
    } else {
      const lat = finiteNumber(obj.lat ?? obj.latitude ?? obj.latDeg);
      const lon = finiteNumber(obj.lon ?? obj.longitude ?? obj.lonDeg);
      if (lat !== null && lon !== null) {
        applyGeo(lat, lon);
        touched = true;
      }
    }

    const yVal = finiteNumber(obj.y);
    if (yVal !== null) {
      state.y = yVal;
      touched = true;
    }
    const waveHeight = finiteNumber(obj.waveHeightM);
    if (waveHeight !== null) {
      state.waveHeightM = waveHeight;
      touched = true;
    }
    const vx = finiteNumber(obj.vx);
    if (vx !== null) {
      state.vx = vx;
      touched = true;
    }
    const vy = finiteNumber(obj.vy);
    if (vy !== null) {
      state.vy = vy;
      touched = true;
    }
    const vz = finiteNumber(obj.vz);
    if (vz !== null) {
      state.vz = vz;
      touched = true;
    }
    const sog = finiteNumber(obj.sogMps ?? obj.sog);
    if (sog !== null && sog >= 0) {
      state.sogMps = sog;
      touched = true;
    }
    const cog = finiteNumber(obj.cogRad ?? obj.cog);
    if (cog !== null) {
      state.cogRad = normalizeAngle2Pi(cog);
      touched = true;
    }
    const hdg = finiteNumber(obj.headingRad ?? obj.heading);
    if (hdg !== null) {
      state.headingRad = normalizeAngle2Pi(hdg);
      touched = true;
    }
    const roll = finiteNumber(obj.rollRad ?? obj.roll);
    if (roll !== null) {
      state.rollRad = clamp(normalizeAnglePi(roll), Math.PI / 2);
      touched = true;
    }
    const pitch = finiteNumber(obj.pitchRad ?? obj.pitch);
    if (pitch !== null) {
      state.pitchRad = clamp(normalizeAnglePi(pitch), Math.PI / 2);
      touched = true;
    }
    const tws = finiteNumber(obj.trueWindSpeedMps ?? obj.tws);
    if (tws !== null && tws >= 0) {
      state.trueWindSpeedMps = tws;
      touched = true;
    }
    const twd = finiteNumber(obj.trueWindDirRad ?? obj.twd);
    if (twd !== null) {
      state.trueWindDirRad = normalizeAngle2Pi(twd);
      touched = true;
    }
    const aws = finiteNumber(obj.apparentWindSpeedMps ?? obj.aws);
    if (aws !== null && aws >= 0) {
      state.apparentWindSpeedMps = aws;
      touched = true;
    }
    const awa = finiteNumber(obj.apparentWindAngleRad ?? obj.awa);
    if (awa !== null) {
      state.apparentWindAngleRad = normalizeAnglePi(awa);
      touched = true;
    }
    const rudder = finiteNumber(obj.rudderAngleRad ?? obj.rudder);
    if (rudder !== null) {
      state.rudderAngleRad = clamp(normalizeAnglePi(rudder), MAX_RUDDER_RAD);
      touched = true;
    }
    const mainSail = finiteNumber(obj.mainSailAngleRad);
    if (mainSail !== null) {
      state.mainSailAngleRad = clamp(normalizeAnglePi(mainSail), Math.PI / 2);
      touched = true;
    }
    const jibSail = finiteNumber(obj.jibSailAngleRad);
    if (jibSail !== null) {
      state.jibSailAngleRad = clamp(normalizeAnglePi(jibSail), Math.PI / 2);
      touched = true;
    }

    if (!touched) return { frame: null, latencyMs: null };
    const explicitTs = finiteNumber(obj.timestampSec);
    const isoMs = parseIsoMs(obj.timestamp);
    const latencyMs = isoMs !== null ? Math.max(0, Math.min(60_000, receivedAtMs - isoMs)) : null;
    return { frame: synthesizeFrame(receivedAtMs, explicitTs), latencyMs };
  }

  function decodeJson(rawText: string, receivedAtMs: number): ParsedLiveBatch {
    const frames: CanonicalTelemetryFrame[] = [];
    let dropped = 0;
    let latencyMs: number | null = null;

    const pushCandidate = (candidate: unknown) => {
      if (!isRecord(candidate)) {
        dropped++;
        return;
      }
      const res = applyJsonObject(candidate, receivedAtMs);
      if (res.frame) {
        frames.push(res.frame);
        if (res.latencyMs !== null) latencyMs = res.latencyMs;
      } else {
        dropped++;
      }
    };

    try {
      const root: unknown = JSON.parse(rawText);
      if (Array.isArray(root)) {
        for (const item of root) pushCandidate(item);
      } else if (isRecord(root) && Array.isArray(root.frames)) {
        for (const item of root.frames) pushCandidate(item);
      } else {
        pushCandidate(root);
      }
      return { frames, dropped, latencyMs };
    } catch {
      const lines = rawText.split(/\r?\n/).filter((line) => line.trim() !== "");
      if (lines.length < 2) return { frames: [], dropped: 1, latencyMs: null };
      for (const line of lines) {
        try {
          pushCandidate(JSON.parse(line));
        } catch {
          dropped++;
        }
      }
      return { frames, dropped, latencyMs };
    }
  }

  function decodeNmeaWs(rawText: string, receivedAtMs: number): ParsedLiveBatch {
    const lines = rawText.split(/\r?\n|\r/).filter((line) => line.trim() !== "");
    if (lines.length === 0) return { frames: [], dropped: 0, latencyMs: null };

    let dropped = 0;
    let updated = false;
    let sawMwdDir = false;
    let pendingTwa: number | null = null;

    for (const line of lines) {
      const parsed = parseNmeaSentence(line, true);
      if (parsed.kind === "invalid") {
        dropped++;
        continue;
      }
      if (parsed.kind === "unsupported") continue;

      switch (parsed.kind) {
        case "rmc":
          if (parsed.magVarDeg !== null) state.magVarRad = parsed.magVarDeg * DEG_TO_RAD;
          if (!parsed.valid) {
            dropped++;
            break;
          }
          if (parsed.latDeg !== null && parsed.lonDeg !== null)
            applyGeo(parsed.latDeg, parsed.lonDeg);
          if (parsed.sogMps !== null) state.sogMps = parsed.sogMps;
          if (parsed.cogRad !== null) state.cogRad = parsed.cogRad;
          updated = true;
          break;
        case "vtg":
          if (parsed.cogRad !== null) state.cogRad = parsed.cogRad;
          if (parsed.sogMps !== null) state.sogMps = parsed.sogMps;
          updated = true;
          break;
        case "hdt":
          state.headingRad = parsed.headingRad;
          updated = true;
          break;
        case "hdm":
          state.headingRad = normalizeAngle2Pi(parsed.headingMagRad + state.magVarRad);
          updated = true;
          break;
        case "mwv":
          if (!parsed.valid) break;
          if (parsed.reference === "R") {
            state.apparentWindAngleRad = parsed.angleRad;
            state.apparentWindSpeedMps = parsed.speedMps;
          } else {
            pendingTwa = parsed.angleRad;
            state.trueWindSpeedMps = parsed.speedMps;
          }
          updated = true;
          break;
        case "mwd":
          if (parsed.trueWindDirRad !== null) {
            state.trueWindDirRad = parsed.trueWindDirRad;
            sawMwdDir = true;
          }
          if (parsed.trueWindSpeedMps !== null) state.trueWindSpeedMps = parsed.trueWindSpeedMps;
          updated = true;
          break;
        case "xdr":
          if (parsed.rollRad !== null) state.rollRad = clamp(parsed.rollRad, Math.PI / 2);
          if (parsed.pitchRad !== null) state.pitchRad = clamp(parsed.pitchRad, Math.PI / 2);
          if (parsed.rudderAngleRad !== null) {
            state.rudderAngleRad = clamp(parsed.rudderAngleRad, MAX_RUDDER_RAD);
          }
          updated = true;
          break;
        case "rsa":
          state.rudderAngleRad = clamp(parsed.rudderAngleRad, MAX_RUDDER_RAD);
          updated = true;
          break;
      }
    }

    if (pendingTwa !== null && !sawMwdDir) {
      const refHeading = state.headingRad ?? state.cogRad ?? 0;
      state.trueWindDirRad = normalizeAngle2Pi(refHeading + pendingTwa);
    }

    if (!updated) return { frames: [], dropped, latencyMs: null };
    const frame = synthesizeFrame(receivedAtMs, null);
    return {
      frames: frame ? [frame] : [],
      dropped: frame ? dropped : dropped + 1,
      latencyMs: null,
    };
  }

  return {
    reset,
    decode(protocol: Exclude<LiveProtocol, "simulated">, rawText: string, receivedAtMs: number) {
      if (protocol === "signalk") return decodeSignalK(rawText, receivedAtMs);
      if (protocol === "json") return decodeJson(rawText, receivedAtMs);
      return decodeNmeaWs(rawText, receivedAtMs);
    },
  };
}

/**
 * WebSocket implementation of `TelemetryStreamPort` supporting Signal K delta JSON (`"signalk"`),
 * JSON telemetry frames (`"json"`), and NMEA 0183 lines (`"nmea-ws"`), with exponential backoff
 * reconnect, degraded-heartbeat detection, and live rxHz/latency statistics.
 */
export function createLiveStreamClient(options: LiveStreamClientOptions = {}): TelemetryStreamPort {
  const seaState = options.seaState ?? DEFAULT_SEA_STATE;
  const now = options.now ?? (() => Date.now());
  const setTimeoutFn =
    options.setTimeoutFn ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const clearTimeoutFn =
    options.clearTimeoutFn ??
    ((handle: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(handle));
  const setIntervalFn =
    options.setIntervalFn ?? ((fn: () => void, ms: number) => globalThis.setInterval(fn, ms));
  const clearIntervalFn =
    options.clearIntervalFn ??
    ((handle: ReturnType<typeof setInterval>) => globalThis.clearInterval(handle));
  const wsFactory: WebSocketFactory | null =
    options.webSocketFactory ??
    (typeof globalThis !== "undefined" && typeof globalThis.WebSocket === "function"
      ? (url: string) => new globalThis.WebSocket(url) as unknown as WebSocketLike
      : null);

  const decoder = createLiveMessageDecoder(seaState);
  const frameListeners = new Set<LiveFrameListener>();
  const statusListeners = new Set<LiveStatusListener>();

  let status: LiveStreamStatus = "disconnected";
  let stats: LiveStreamStats = { ...DEFAULT_LIVE_STREAM_STATS };
  let activeConfig: LiveConnectionConfig | null = null;
  let activeSocket: WebSocketLike | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let intentionallyDisconnected = true;
  let connectedAtMs = 0;
  let lastStatusEmitMs = 0;
  const rxTimestampsMs: number[] = [];

  function snapshotStats(): LiveStreamStats {
    return {
      ...stats,
      lastErrorDetail: cloneErrorDetail(stats.lastErrorDetail),
    };
  }

  function notifyStatus(): void {
    const snapshot = snapshotStats();
    for (const listener of statusListeners) {
      listener(status, snapshot);
    }
  }

  function clearTimers(): void {
    if (reconnectTimer !== null) {
      clearTimeoutFn(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer !== null) {
      clearIntervalFn(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function detachSocket(closeSocket: boolean): void {
    const sock = activeSocket;
    activeSocket = null;
    if (!sock) return;
    sock.onopen = null;
    sock.onmessage = null;
    sock.onerror = null;
    sock.onclose = null;
    if (closeSocket && sock.readyState < 2) {
      try {
        sock.close(1000, "Client disconnected");
      } catch (error) {
        stats = {
          ...stats,
          lastError: error instanceof Error ? error.message : "Failed to close WebSocket cleanly",
          lastErrorDetail: { code: "ws-close-failed" },
        };
      }
    }
  }

  function computeRxHz(nowMs: number): number {
    rxTimestampsMs.push(nowMs);
    const cutoff = nowMs - 2000;
    while (rxTimestampsMs.length > 0 && rxTimestampsMs[0]! < cutoff) {
      rxTimestampsMs.shift();
    }
    if (rxTimestampsMs.length < 2) return 1;
    const spanSec = (rxTimestampsMs.at(-1)! - rxTimestampsMs[0]!) / 1000;
    return spanSec > 0 ? (rxTimestampsMs.length - 1) / spanSec : 1;
  }

  function startHeartbeatMonitor(degradedTimeoutMs: number): void {
    if (heartbeatTimer !== null) clearIntervalFn(heartbeatTimer);
    const intervalMs = Math.max(100, Math.min(1000, Math.floor(degradedTimeoutMs / 2)));
    heartbeatTimer = setIntervalFn(() => {
      if (intentionallyDisconnected || status !== "connected") return;
      const lastActivity = stats.lastMessageAtMs ?? connectedAtMs;
      if (now() - lastActivity >= degradedTimeoutMs) {
        status = "degraded";
        stats = { ...stats, rxHz: 0 };
        notifyStatus();
      }
    }, intervalMs);
  }

  function scheduleReconnect(reason: string, errorDetail: LiveStreamErrorDetail): void {
    if (intentionallyDisconnected || !activeConfig) return;
    clearTimers();
    const baseMs = Math.max(100, activeConfig.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_MS);
    const maxMs = Math.max(baseMs, activeConfig.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_MS);
    const attempt = stats.reconnectAttempts + 1;
    const delayMs = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
    status = "reconnecting";
    stats = {
      ...stats,
      rxHz: 0,
      reconnectAttempts: attempt,
      lastError: reason,
      lastErrorDetail: errorDetail,
    };
    notifyStatus();
    reconnectTimer = setTimeoutFn(() => {
      reconnectTimer = null;
      if (!intentionallyDisconnected) openSocket();
    }, delayMs);
  }

  function openSocket(): void {
    if (intentionallyDisconnected || !activeConfig) return;
    if (!wsFactory) {
      status = "error";
      stats = {
        ...stats,
        lastError: "WebSocket is not available in this environment",
        lastErrorDetail: { code: "ws-unavailable" },
      };
      notifyStatus();
      return;
    }

    const config = activeConfig;
    const protocol = config.protocol;
    if (protocol === "simulated") {
      status = "error";
      stats = {
        ...stats,
        lastError: 'Use createSimulatedVesselFeed() for "simulated" protocol',
        lastErrorDetail: { code: "simulated-protocol-mismatch" },
      };
      notifyStatus();
      return;
    }

    let socket: WebSocketLike;
    try {
      socket = wsFactory(config.url);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Failed to construct WebSocket";
      scheduleReconnect(detail, { code: "ws-construct-failed" });
      return;
    }

    activeSocket = socket;
    const degradedTimeoutMs = Math.max(
      500,
      config.degradedTimeoutMs ?? DEFAULT_DEGRADED_TIMEOUT_MS,
    );

    socket.onopen = () => {
      if (activeSocket !== socket || intentionallyDisconnected) return;
      connectedAtMs = now();
      status = "connected";
      stats = {
        ...stats,
        reconnectAttempts: 0,
        lastError: null,
        lastErrorDetail: null,
      };
      notifyStatus();
      startHeartbeatMonitor(degradedTimeoutMs);
    };

    socket.onmessage = (event) => {
      if (activeSocket !== socket || intentionallyDisconnected) return;
      const receivedAtMs = now();
      if (typeof event.data !== "string") {
        stats = { ...stats, droppedCount: stats.droppedCount + 1 };
        return;
      }
      const batch = decoder.decode(protocol, event.data, receivedAtMs);
      let statusChanged = false;
      let nextFrameCount = stats.frameCount;
      let nextRxHz = stats.rxHz;
      let nextLastMsg = stats.lastMessageAtMs;

      for (const frame of batch.frames) {
        nextFrameCount++;
        nextRxHz = computeRxHz(receivedAtMs);
        nextLastMsg = receivedAtMs;
        if (status === "degraded") {
          status = "connected";
          statusChanged = true;
        }
        for (const listener of frameListeners) {
          listener(frame, receivedAtMs);
        }
      }

      stats = {
        ...stats,
        rxHz: nextRxHz,
        latencyMs: batch.latencyMs ?? stats.latencyMs,
        frameCount: nextFrameCount,
        droppedCount: stats.droppedCount + batch.dropped,
        lastMessageAtMs: nextLastMsg,
      };

      if (
        statusChanged ||
        (batch.frames.length > 0 &&
          (receivedAtMs - lastStatusEmitMs >= STATUS_STATS_EMIT_INTERVAL_MS ||
            nextFrameCount === 1))
      ) {
        lastStatusEmitMs = receivedAtMs;
        notifyStatus();
      }
    };

    socket.onerror = () => {
      if (activeSocket !== socket || intentionallyDisconnected) return;
      stats = {
        ...stats,
        lastError: stats.lastError ?? "WebSocket transport error",
        lastErrorDetail: stats.lastErrorDetail ?? { code: "transport-error" },
      };
    };

    socket.onclose = (event) => {
      if (activeSocket !== socket || intentionallyDisconnected) return;
      detachSocket(false);
      const detail =
        event?.reason && event.reason.trim() !== ""
          ? event.reason
          : `Connection closed${event?.code !== undefined ? ` (${event.code})` : ""}`;
      const errorDetail: LiveStreamErrorDetail =
        event?.code !== undefined
          ? { code: "connection-closed", params: { code: event.code } }
          : { code: "connection-closed" };
      scheduleReconnect(detail, errorDetail);
    };
  }

  return {
    connect(config: LiveConnectionConfig): void {
      detachSocket(true);
      clearTimers();
      decoder.reset();
      rxTimestampsMs.length = 0;
      lastStatusEmitMs = 0;
      stats = { ...DEFAULT_LIVE_STREAM_STATS, lastError: null, lastErrorDetail: null };

      if (config.protocol === "simulated") {
        intentionallyDisconnected = true;
        status = "error";
        stats = {
          ...stats,
          lastError: 'Use createSimulatedVesselFeed() for "simulated" protocol',
          lastErrorDetail: { code: "simulated-protocol-mismatch" },
        };
        notifyStatus();
        return;
      }

      const urlError = validateWsUrl(config.url);
      if (urlError !== null) {
        intentionallyDisconnected = true;
        status = "error";
        stats = {
          ...stats,
          lastError: urlError.message,
          lastErrorDetail: urlError.detail,
        };
        notifyStatus();
        return;
      }

      activeConfig = { ...config };
      intentionallyDisconnected = false;
      status = "connecting";
      notifyStatus();
      openSocket();
    },

    disconnect(): void {
      intentionallyDisconnected = true;
      activeConfig = null;
      clearTimers();
      detachSocket(true);
      if (status === "disconnected") return;
      status = "disconnected";
      stats = { ...stats, rxHz: 0 };
      notifyStatus();
    },

    getStatus(): LiveStreamStatus {
      return status;
    },

    getStats(): LiveStreamStats {
      return snapshotStats();
    },

    onFrame(listener: LiveFrameListener): () => void {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },

    onStatus(listener: LiveStatusListener): () => void {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
  };
}

export interface UnifiedStreamPortOptions
  extends
    LiveStreamClientOptions,
    Omit<SimulatedVesselFeedOptions, "seaState" | "now" | "setIntervalFn" | "clearIntervalFn"> {}

/**
 * Unified `TelemetryStreamPort` facade that seamlessly routes `"simulated"` to the built-in
 * offline `SimulatedVesselFeed` and `"signalk" | "json" | "nmea-ws"` to `LiveStreamClient`,
 * keeping registered listeners intact across protocol switches.
 */
export function createTelemetryStreamPort(
  options: UnifiedStreamPortOptions = {},
): TelemetryStreamPort {
  const simulated = createSimulatedVesselFeed(options);
  const wsClient = createLiveStreamClient(options);

  const frameListeners = new Set<LiveFrameListener>();
  const statusListeners = new Set<LiveStatusListener>();
  let activePort: TelemetryStreamPort = simulated;

  const forwardFrame: LiveFrameListener = (frame, receivedAtMs) => {
    for (const listener of frameListeners) {
      listener(frame, receivedAtMs);
    }
  };
  const forwardStatus =
    (port: TelemetryStreamPort): LiveStatusListener =>
    (st, stats) => {
      if (port !== activePort) return;
      for (const listener of statusListeners) {
        listener(st, stats);
      }
    };

  simulated.onFrame(forwardFrame);
  wsClient.onFrame(forwardFrame);
  simulated.onStatus(forwardStatus(simulated));
  wsClient.onStatus(forwardStatus(wsClient));

  return {
    connect(config: LiveConnectionConfig): void {
      const nextPort = config.protocol === "simulated" ? simulated : wsClient;
      if (activePort !== nextPort) {
        activePort.disconnect();
        activePort = nextPort;
      }
      activePort.connect(config);
    },

    disconnect(): void {
      simulated.disconnect();
      wsClient.disconnect();
    },

    getStatus(): LiveStreamStatus {
      return activePort.getStatus();
    },

    getStats(): LiveStreamStats {
      return activePort.getStats();
    },

    onFrame(listener: LiveFrameListener): () => void {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },

    onStatus(listener: LiveStatusListener): () => void {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
  };
}
