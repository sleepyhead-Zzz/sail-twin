import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_LIVE_STREAM_STATS,
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_PARAMS,
  DEFAULT_WIND_VARIATION,
  MAX_RUDDER_RAD,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type LiveConnectionConfig,
  type LiveFrameListener,
  type LiveStatusListener,
  type LiveStreamStats,
  type LiveStreamStatus,
  type SeaStateParams,
  type TelemetryStreamPort,
  type WindFieldParams,
} from "@/contracts";
import {
  createWaveFieldSampler,
  createWindModel,
  evaluateWindAt,
  headingToForwardXZ,
  headingToStarboardXZ,
  normalizeAngle2Pi,
  shortestAngleDelta,
} from "@/domain";

export interface SimulatedVesselFeedOptions {
  readonly seaState?: SeaStateParams;
  readonly seed?: number;
  readonly now?: () => number;
  readonly setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  readonly clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
}

const DEFAULT_SIMULATED_HZ = 5;
const MIN_SIMULATED_HZ = 1;
const MAX_SIMULATED_HZ = 20;
const CYCLE_SEC = 120;
const MAX_HEEL_RAD = 32 * (Math.PI / 180);
const STATUS_STATS_EMIT_INTERVAL_MS = 250;

function smoothStep(t: number, start: number, end: number): number {
  const u = Math.min(1, Math.max(0, (t - start) / (end - start)));
  return u * u * (3 - 2 * u);
}

/**
 * Computes target relative sailing angle (vs mean wind direction) and SOG for a continuous
 * repeating offshore sailing cycle: upwind beat -> tack -> beam reach -> broad reach -> gybe -> beat.
 */
function evaluateSailingLeg(elapsedSec: number): {
  readonly relWindAngleRad: number;
  readonly sogMps: number;
} {
  const phase = ((elapsedSec % CYCLE_SEC) + CYCLE_SEC) % CYCLE_SEC;
  // Relative heading vs mean wind bearing:
  // 0..20s: starboard tack close-hauled (+0.82 rad)
  // 20..32s: tack through head-to-wind to port tack (-0.82 rad)
  // 32..52s: bear away to port beam reach (-1.57 rad), accelerate
  // 52..72s: bear away to broad reach (-2.35 rad)
  // 72..86s: smooth gybe to starboard broad reach (+2.35 rad, passing through -pi/+pi)
  // 86..108s: round up to starboard beam reach (+1.50 rad)
  // 108..120s: harden up to close-hauled (+0.82 rad)
  let relAngle: number;
  let speed: number;

  if (phase < 20) {
    relAngle = 0.82;
    speed = 3.2 + 0.15 * Math.sin(0.5 * phase);
  } else if (phase < 32) {
    const u = smoothStep(phase, 20, 32);
    relAngle = 0.82 * (1 - 2 * u);
    const dip = Math.sin(Math.PI * u);
    speed = 3.2 - 1.05 * dip;
  } else if (phase < 52) {
    const u = smoothStep(phase, 32, 46);
    relAngle = -0.82 - 0.75 * u;
    speed = 3.2 + 1.35 * u + 0.12 * Math.sin(0.4 * phase);
  } else if (phase < 72) {
    const u = smoothStep(phase, 52, 64);
    relAngle = -1.57 - 0.78 * u;
    speed = 4.55 - 0.45 * u + 0.15 * Math.sin(0.35 * phase);
  } else if (phase < 86) {
    const u = smoothStep(phase, 72, 86);
    // Shortest path downwind through +/-pi: -2.35 -> -pi -> -3.93 (== +2.35)
    relAngle = -2.35 - (2 * Math.PI - 4.7) * u;
    const dip = Math.sin(Math.PI * u);
    speed = 4.1 - 0.55 * dip;
  } else if (phase < 108) {
    const u = smoothStep(phase, 86, 100);
    relAngle = 2.35 - 0.85 * u;
    speed = 4.1 + 0.35 * Math.sin(Math.PI * u);
  } else {
    const u = smoothStep(phase, 108, 120);
    relAngle = 1.5 - 0.68 * u;
    speed = 4.1 - 0.9 * u;
  }

  return { relWindAngleRad: relAngle, sogMps: Math.max(1.2, speed) };
}

/**
 * Built-in offline simulated live vessel feed implementing `TelemetryStreamPort`.
 * Emits continuous realistic 5 Hz sailing telemetry (tacks, reaches, gybes, wind gusts/shifts,
 * Gerstner wave heave & attitude) so offline demonstrations work identically to real WebSocket streams.
 */
export function createSimulatedVesselFeed(
  options: SimulatedVesselFeedOptions = {},
): TelemetryStreamPort {
  const seaState = options.seaState ?? DEFAULT_SEA_STATE;
  const seed = options.seed ?? 2026;
  const now = options.now ?? (() => Date.now());
  const setIntervalFn =
    options.setIntervalFn ?? ((fn: () => void, ms: number) => globalThis.setInterval(fn, ms));
  const clearIntervalFn =
    options.clearIntervalFn ??
    ((handle: ReturnType<typeof setInterval>) => globalThis.clearInterval(handle));

  const windField: WindFieldParams = {
    ...DEFAULT_WIND_PARAMS,
    ...DEFAULT_WIND_VARIATION,
    trueWindSpeedMps: 7.2,
    trueWindDirRad: Math.PI / 4,
    gustAmplitudeMps: 1.4,
    gustPeriodSec: 22,
    shiftAmplitudeRad: 0.12,
    shiftPeriodSec: 48,
    seed,
  };

  const waves = createWaveFieldSampler();
  const windModel = createWindModel();

  const frameListeners = new Set<LiveFrameListener>();
  const statusListeners = new Set<LiveStatusListener>();

  let status: LiveStreamStatus = "disconnected";
  let stats: LiveStreamStats = { ...DEFAULT_LIVE_STREAM_STATS };
  let timer: ReturnType<typeof setInterval> | null = null;

  let elapsedSec = 0;
  let stepSec = 1 / DEFAULT_SIMULATED_HZ;
  let x = 0;
  let z = 0;
  let prevY = 0;
  let prevHeadingRad = normalizeAngle2Pi(windField.trueWindDirRad + 0.82);
  let hasPrev = false;
  let lastStatusEmitMs = 0;
  const rxTimestampsMs: number[] = [];

  function notifyStatus(): void {
    const snapshot: LiveStreamStats = { ...stats };
    for (const listener of statusListeners) {
      listener(status, snapshot);
    }
  }

  function updateRxHz(nowMs: number): number {
    rxTimestampsMs.push(nowMs);
    const cutoff = nowMs - 2000;
    while (rxTimestampsMs.length > 0 && rxTimestampsMs[0]! < cutoff) {
      rxTimestampsMs.shift();
    }
    if (rxTimestampsMs.length < 2) return 1 / stepSec;
    const spanSec = (rxTimestampsMs.at(-1)! - rxTimestampsMs[0]!) / 1000;
    return spanSec > 0 ? (rxTimestampsMs.length - 1) / spanSec : 1 / stepSec;
  }

  function computeNextFrame(): CanonicalTelemetryFrame {
    const t = elapsedSec;
    const { relWindAngleRad, sogMps } = evaluateSailingLeg(t);
    const windSample = evaluateWindAt(windField, t, x, z);
    const headingRad = normalizeAngle2Pi(windField.trueWindDirRad + relWindAngleRad);
    // Subtle realistic leeway (~3 deg to leeward on upwind legs).
    const leewayRad = Math.sin(relWindAngleRad) * 0.05;
    const cogRad = normalizeAngle2Pi(headingRad + leewayRad);

    const courseForward = headingToForwardXZ(cogRad);
    const hullForward = headingToForwardXZ(headingRad);
    const starboard = headingToStarboardXZ(headingRad);
    const vx = sogMps * courseForward.x;
    const vz = sogMps * courseForward.z;

    let yawRate = 0;
    if (hasPrev) {
      x += vx * stepSec;
      z += vz * stepSec;
      yawRate = shortestAngleDelta(prevHeadingRad, headingRad) / stepSec;
    }

    const wave = waves.sample(x, z, t, seaState);
    const vy = hasPrev ? (wave.elevationM - prevY) / stepSec : 0;
    const bowSlope = wave.slopeX * hullForward.x + wave.slopeZ * hullForward.z;
    const crossSlope = wave.slopeX * starboard.x + wave.slopeZ * starboard.z;

    const apparent = windModel.computeApparentWind(windSample, { x: vx, y: 0, z: vz }, headingRad);
    const trim = windModel.computeAutoSailTrim(apparent.apparentWindAngleRad);

    const side = Math.sin(apparent.apparentWindAngleRad);
    const windPressure = (apparent.apparentWindSpeedMps / 8) ** 2;
    const rawRoll = -side * 0.39 * windPressure - Math.abs(side) * 0.4 * crossSlope;
    const rollRad = Math.max(-MAX_HEEL_RAD, Math.min(MAX_HEEL_RAD, rawRoll));
    const pitchRad = Math.max(
      -Math.PI / 4,
      Math.min(Math.PI / 4, Math.atan(bowSlope) + 0.01 * Math.sin(1.4 * t)),
    );
    const rudderAngleRad = Math.max(
      -MAX_RUDDER_RAD,
      Math.min(
        MAX_RUDDER_RAD,
        Math.atan((0.65 * BOAT_RIG_DIMENSIONS.loaM * yawRate) / Math.max(sogMps, 0.5)),
      ),
    );

    prevY = wave.elevationM;
    prevHeadingRad = headingRad;
    hasPrev = true;
    elapsedSec += stepSec;

    return createNeutralTelemetryFrame({
      timestampSec: t,
      x,
      y: wave.elevationM,
      z,
      headingRad,
      pitchRad,
      rollRad,
      sogMps,
      cogRad,
      vx,
      vy,
      vz,
      trueWindSpeedMps: windSample.trueWindSpeedMps,
      trueWindDirRad: windSample.trueWindDirRad,
      apparentWindSpeedMps: apparent.apparentWindSpeedMps,
      apparentWindAngleRad: apparent.apparentWindAngleRad,
      rudderAngleRad,
      mainSailAngleRad: trim.mainSailAngleRad,
      jibSailAngleRad: trim.jibSailAngleRad,
      waveHeightM: wave.elevationM,
    });
  }

  function emitTick(): void {
    if (status !== "connected") return;
    const receivedAtMs = now();
    const frame = computeNextFrame();
    const rxHz = updateRxHz(receivedAtMs);
    stats = {
      ...stats,
      rxHz,
      latencyMs: 0,
      frameCount: stats.frameCount + 1,
      lastMessageAtMs: receivedAtMs,
    };
    for (const listener of frameListeners) {
      listener(frame, receivedAtMs);
    }
    if (
      receivedAtMs - lastStatusEmitMs >= STATUS_STATS_EMIT_INTERVAL_MS ||
      stats.frameCount === 1
    ) {
      lastStatusEmitMs = receivedAtMs;
      notifyStatus();
    }
  }

  function stopTimer(): void {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
  }

  return {
    connect(config: LiveConnectionConfig): void {
      stopTimer();
      const rawHz = config.simulatedHz ?? DEFAULT_SIMULATED_HZ;
      const hz = Number.isFinite(rawHz)
        ? Math.min(MAX_SIMULATED_HZ, Math.max(MIN_SIMULATED_HZ, rawHz))
        : DEFAULT_SIMULATED_HZ;
      stepSec = 1 / hz;
      elapsedSec = 0;
      x = 0;
      z = 0;
      prevY = 0;
      prevHeadingRad = normalizeAngle2Pi(windField.trueWindDirRad + 0.82);
      hasPrev = false;
      rxTimestampsMs.length = 0;
      lastStatusEmitMs = 0;

      stats = { ...DEFAULT_LIVE_STREAM_STATS };
      status = "connecting";
      notifyStatus();

      status = "connected";
      notifyStatus();

      // Emit an immediate initial frame so UI & 3D scene lock on without initial wait.
      emitTick();
      timer = setIntervalFn(emitTick, Math.round(stepSec * 1000));
    },

    disconnect(): void {
      stopTimer();
      if (status === "disconnected") return;
      status = "disconnected";
      stats = { ...stats, rxHz: 0 };
      notifyStatus();
    },

    getStatus(): LiveStreamStatus {
      return status;
    },

    getStats(): LiveStreamStats {
      return { ...stats };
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
