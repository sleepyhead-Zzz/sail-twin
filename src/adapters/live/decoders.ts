import {
  DEG_TO_RAD,
  MAX_RUDDER_RAD,
  isFiniteTelemetryFrame,
  type CanonicalTelemetryFrame,
  type GeoCoord,
  type LiveProtocol,
  type SeaStateParams,
} from "@/contracts";
import {
  clamp,
  createGeoProjector,
  createWaveFieldSampler,
  createWindModel,
  normalizeAngle2Pi,
  normalizeAnglePi,
} from "@/domain";
import { synthesizeLiveTelemetryFrame } from "../frameSynthesizer";
import { parseNmeaSentence } from "../nmea";
import { decodeSignalKMessage, finiteNumber, isRecord, parseIsoMs } from "./signalKDecoder";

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

export interface ParsedLiveBatch {
  readonly frames: readonly CanonicalTelemetryFrame[];
  readonly dropped: number;
  readonly latencyMs: number | null;
}

export interface LiveMessageDecoder {
  reset(): void;
  decode(
    protocol: Exclude<LiveProtocol, "simulated">,
    rawText: string,
    receivedAtMs: number,
  ): ParsedLiveBatch;
}

export function createLiveMessageDecoder(seaState: SeaStateParams): LiveMessageDecoder {
  const projector = createGeoProjector();
  const waves = createWaveFieldSampler();
  const wind = createWindModel();
  const synthDeps = { seaState, wind, waves };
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

    const frame = synthesizeLiveTelemetryFrame(
      {
        timestampSec,
        dt,
        x: state.x,
        z: state.z,
        prevX: state.prevX,
        prevZ: state.prevZ,
        prevY: state.prevY,
        prevHeadingRad: state.prevHeadingRad,
        vx: state.vx,
        vy: state.vy,
        vz: state.vz,
        y: state.y,
        waveHeightM: state.waveHeightM,
        sogMps: state.sogMps,
        cogRad: state.cogRad,
        headingRad: state.headingRad,
        pitchRad: state.pitchRad,
        rollRad: state.rollRad,
        trueWindSpeedMps: state.trueWindSpeedMps,
        trueWindDirRad: state.trueWindDirRad,
        apparentWindSpeedMps: state.apparentWindSpeedMps,
        apparentWindAngleRad: state.apparentWindAngleRad,
        rudderAngleRad: state.rudderAngleRad,
        mainSailAngleRad: state.mainSailAngleRad,
        jibSailAngleRad: state.jibSailAngleRad,
      },
      synthDeps,
    );

    if (!isFiniteTelemetryFrame(frame)) return null;

    state.prevX = state.x;
    state.prevZ = state.z;
    state.prevY = frame.y;
    state.prevHeadingRad = frame.headingRad;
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

    const setDirect = (val: number | null, assign: (v: number) => void) => {
      if (val !== null) {
        assign(val);
        touched = true;
      }
    };
    const setNonNeg = (val: number | null, assign: (v: number) => void) => {
      if (val !== null && val >= 0) {
        assign(val);
        touched = true;
      }
    };

    setDirect(finiteNumber(obj.y), (v) => (state.y = v));
    setDirect(finiteNumber(obj.waveHeightM), (v) => (state.waveHeightM = v));
    setDirect(finiteNumber(obj.vx), (v) => (state.vx = v));
    setDirect(finiteNumber(obj.vy), (v) => (state.vy = v));
    setDirect(finiteNumber(obj.vz), (v) => (state.vz = v));
    setNonNeg(finiteNumber(obj.sogMps ?? obj.sog), (v) => (state.sogMps = v));
    setDirect(finiteNumber(obj.cogRad ?? obj.cog), (v) => (state.cogRad = normalizeAngle2Pi(v)));
    setDirect(
      finiteNumber(obj.headingRad ?? obj.heading),
      (v) => (state.headingRad = normalizeAngle2Pi(v)),
    );
    setDirect(
      finiteNumber(obj.rollRad ?? obj.roll),
      (v) => (state.rollRad = clamp(normalizeAnglePi(v), -Math.PI / 2, Math.PI / 2)),
    );
    setDirect(
      finiteNumber(obj.pitchRad ?? obj.pitch),
      (v) => (state.pitchRad = clamp(normalizeAnglePi(v), -Math.PI / 2, Math.PI / 2)),
    );
    setNonNeg(finiteNumber(obj.trueWindSpeedMps ?? obj.tws), (v) => (state.trueWindSpeedMps = v));
    setDirect(
      finiteNumber(obj.trueWindDirRad ?? obj.twd),
      (v) => (state.trueWindDirRad = normalizeAngle2Pi(v)),
    );
    setNonNeg(
      finiteNumber(obj.apparentWindSpeedMps ?? obj.aws),
      (v) => (state.apparentWindSpeedMps = v),
    );
    setDirect(
      finiteNumber(obj.apparentWindAngleRad ?? obj.awa),
      (v) => (state.apparentWindAngleRad = normalizeAnglePi(v)),
    );
    setDirect(
      finiteNumber(obj.rudderAngleRad ?? obj.rudder),
      (v) => (state.rudderAngleRad = clamp(normalizeAnglePi(v), -MAX_RUDDER_RAD, MAX_RUDDER_RAD)),
    );
    setDirect(
      finiteNumber(obj.mainSailAngleRad),
      (v) => (state.mainSailAngleRad = clamp(normalizeAnglePi(v), -Math.PI / 2, Math.PI / 2)),
    );
    setDirect(
      finiteNumber(obj.jibSailAngleRad),
      (v) => (state.jibSailAngleRad = clamp(normalizeAnglePi(v), -Math.PI / 2, Math.PI / 2)),
    );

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
          if (parsed.rollRad !== null)
            state.rollRad = clamp(parsed.rollRad, -Math.PI / 2, Math.PI / 2);
          if (parsed.pitchRad !== null)
            state.pitchRad = clamp(parsed.pitchRad, -Math.PI / 2, Math.PI / 2);
          if (parsed.rudderAngleRad !== null) {
            state.rudderAngleRad = clamp(parsed.rudderAngleRad, -MAX_RUDDER_RAD, MAX_RUDDER_RAD);
          }
          updated = true;
          break;
        case "rsa":
          state.rudderAngleRad = clamp(parsed.rudderAngleRad, -MAX_RUDDER_RAD, MAX_RUDDER_RAD);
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
    decode(protocol, rawText, receivedAtMs) {
      if (protocol === "signalk") {
        return decodeSignalKMessage(rawText, receivedAtMs, state, applyGeo, synthesizeFrame);
      }
      if (protocol === "json") return decodeJson(rawText, receivedAtMs);
      return decodeNmeaWs(rawText, receivedAtMs);
    },
  };
}
