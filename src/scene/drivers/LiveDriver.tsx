import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  DEFAULT_CONTROL_INPUTS,
  copyTelemetryFrame,
  createEmptyForceBreakdown,
  createNeutralTelemetryFrame,
  type CurrentParams,
  type MutableTelemetryFrame,
  type ReefLevel,
  type VesselProfile,
} from "@/contracts";
import {
  computeForceBreakdownInto,
  createWaveFieldSampler,
  getVesselProfile,
  normalizeAngle2Pi,
  shortestAngleDelta,
} from "@/domain";
import {
  DEFAULT_MAX_EXTRAPOLATION_SEC,
  createLiveBufferPair,
  forceChannel,
  liveBuffer,
  recordingBuffer,
  telemetryChannel,
  useAppStore,
  type LiveBuffer,
  type LiveBufferPair,
} from "@/store";

/** Ahead of OrbitControls (-1) and every pose consumer (0). Negative keeps auto-rendering on. */
const DRIVER_PRIORITY = -2;
export const LIVE_MAX_STEP_SEC = 0.1;
export const LIVE_MAX_EXTRAPOLATION_SEC = DEFAULT_MAX_EXTRAPOLATION_SEC;

const MIN_INTERVAL_SEC = 0.05;
const MAX_INTERVAL_SEC = 1.2;
const MIN_DELAY_SEC = 0.08;
const MAX_DELAY_SEC = 1.15;
const MAX_CATCHUP_LAG_SEC = 5.0;
const TELEPORT_RESET_M = 15.0;
const MAX_PLAUSIBLE_SPEED_MPS = 35.0;
const CORRECTION_TAU_SEC = 0.22;

export interface LiveDriverState {
  initialized: boolean;
  playTimeSec: number;
  lastLatestSec: number;
  lastBufferCount: number;
  lastBufferRevision: number;
  estIntervalSec: number;
  hasObservedGap: boolean;
  targetDelaySec: number;
  hasPrevPose: boolean;
  prevX: number;
  prevZ: number;
  prevHeadingRad: number;
  prevRawX: number;
  prevRawZ: number;
  corrX: number;
  corrZ: number;
  corrHeadingRad: number;
  reachedExtrapolationCap: boolean;
  shouldPublish: boolean;
  shouldResetTrail: boolean;
  readonly pairScratch: LiveBufferPair;
}

export function createLiveDriverState(): LiveDriverState {
  return {
    initialized: false,
    playTimeSec: 0,
    lastLatestSec: 0,
    lastBufferCount: 0,
    lastBufferRevision: -1,
    estIntervalSec: 0.2,
    hasObservedGap: false,
    targetDelaySec: 0.22,
    hasPrevPose: false,
    prevX: 0,
    prevZ: 0,
    prevHeadingRad: 0,
    prevRawX: 0,
    prevRawZ: 0,
    corrX: 0,
    corrZ: 0,
    corrHeadingRad: 0,
    reachedExtrapolationCap: false,
    shouldPublish: false,
    shouldResetTrail: false,
    pairScratch: createLiveBufferPair(),
  };
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function resetLiveDriverState(driver: LiveDriverState): void {
  driver.initialized = false;
  driver.playTimeSec = 0;
  driver.lastLatestSec = 0;
  driver.lastBufferCount = 0;
  driver.lastBufferRevision = -1;
  driver.estIntervalSec = 0.2;
  driver.hasObservedGap = false;
  driver.targetDelaySec = 0.22;
  driver.hasPrevPose = false;
  driver.prevX = 0;
  driver.prevZ = 0;
  driver.prevHeadingRad = 0;
  driver.prevRawX = 0;
  driver.prevRawZ = 0;
  driver.corrX = 0;
  driver.corrZ = 0;
  driver.corrHeadingRad = 0;
  driver.reachedExtrapolationCap = false;
  driver.shouldPublish = false;
  driver.shouldResetTrail = false;
}

/**
 * Advances the live jitter-buffer playback clock and writes an interpolated (or boundedly
 * dead-reckoned) frame directly into `outFrame`. Strictly zero heap allocations per step.
 */
export function stepLiveDriver(
  driver: LiveDriverState,
  buffer: LiveBuffer,
  deltaSec: number,
  outFrame: MutableTelemetryFrame,
  maxExtrapolationSec = LIVE_MAX_EXTRAPOLATION_SEC,
): boolean {
  driver.shouldPublish = false;
  driver.shouldResetTrail = false;

  const latest = buffer.getLatest();
  const oldest = buffer.getOldest();
  if (latest === null || oldest === null) {
    if (driver.initialized) resetLiveDriverState(driver);
    return false;
  }

  const dt = clamp(Number.isFinite(deltaSec) ? deltaSec : 0, 0, LIVE_MAX_STEP_SEC);

  // Detect a fresh stream start or buffer clear/reset.
  const bufferReset =
    !driver.initialized ||
    latest.receivedAtSec < driver.lastLatestSec ||
    buffer.count < driver.lastBufferCount ||
    (buffer.count === 1 && buffer.revision !== driver.lastBufferRevision && !driver.hasObservedGap);

  if (bufferReset) {
    driver.initialized = true;
    driver.lastLatestSec = latest.receivedAtSec;
    driver.lastBufferCount = buffer.count;
    driver.lastBufferRevision = buffer.revision;
    if (buffer.count >= 2) {
      const avgGap = (latest.receivedAtSec - oldest.receivedAtSec) / (buffer.count - 1);
      driver.estIntervalSec = clamp(avgGap, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC);
      driver.hasObservedGap = true;
      driver.targetDelaySec = clamp(driver.estIntervalSec * 1.05, MIN_DELAY_SEC, MAX_DELAY_SEC);
      driver.playTimeSec = Math.max(
        oldest.receivedAtSec,
        latest.receivedAtSec - driver.targetDelaySec,
      );
    } else {
      driver.estIntervalSec = 0.2;
      driver.hasObservedGap = false;
      driver.targetDelaySec = 0.22;
      driver.playTimeSec = latest.receivedAtSec;
    }
    driver.hasPrevPose = false;
    driver.corrX = 0;
    driver.corrZ = 0;
    driver.corrHeadingRad = 0;
    driver.reachedExtrapolationCap = false;
    driver.shouldResetTrail = true;
  } else {
    const newPacketArrived = latest.receivedAtSec > driver.lastLatestSec;
    if (newPacketArrived) {
      const gap = latest.receivedAtSec - driver.lastLatestSec;
      const clampedGap = clamp(gap, MIN_INTERVAL_SEC, MAX_INTERVAL_SEC);
      driver.estIntervalSec = driver.hasObservedGap
        ? driver.estIntervalSec * 0.7 + clampedGap * 0.3
        : clampedGap;
      driver.hasObservedGap = true;
      driver.targetDelaySec = clamp(driver.estIntervalSec * 1.05, MIN_DELAY_SEC, MAX_DELAY_SEC);
      driver.lastLatestSec = latest.receivedAtSec;
      driver.reachedExtrapolationCap = false;
    }
    driver.lastBufferCount = buffer.count;
    driver.lastBufferRevision = buffer.revision;

    const lagSec = latest.receivedAtSec - driver.playTimeSec;
    if (driver.playTimeSec < oldest.receivedAtSec - 0.05 || lagSec > MAX_CATCHUP_LAG_SEC) {
      // Tab was backgrounded or stream jumped far ahead: snap cleanly and clear trail.
      driver.playTimeSec = Math.max(
        oldest.receivedAtSec,
        latest.receivedAtSec - driver.targetDelaySec,
      );
      driver.hasPrevPose = false;
      driver.corrX = 0;
      driver.corrZ = 0;
      driver.corrHeadingRad = 0;
      driver.reachedExtrapolationCap = false;
      driver.shouldResetTrail = true;
    } else {
      const capTimeSec = latest.receivedAtSec + maxExtrapolationSec;
      if (driver.playTimeSec >= capTimeSec) {
        driver.playTimeSec = capTimeSec;
        if (driver.reachedExtrapolationCap) {
          return false;
        }
        driver.reachedExtrapolationCap = true;
      } else {
        const desiredPlayTime = latest.receivedAtSec - driver.targetDelaySec;
        const rate = driver.hasObservedGap
          ? clamp(1 + (desiredPlayTime - driver.playTimeSec) * 0.45, 0.72, 1.35)
          : 1;
        const nextPlayTime = driver.playTimeSec + dt * rate;
        if (nextPlayTime >= capTimeSec) {
          driver.playTimeSec = capTimeSec;
          driver.reachedExtrapolationCap = true;
        } else {
          driver.playTimeSec = nextPlayTime;
        }
      }
    }
  }

  // Guard against teleporting GPS jumps or vessel switches across adjacent buffered packets.
  const pair = driver.pairScratch;
  let snappedTeleport = false;
  if (
    buffer.getSurroundingPair(driver.playTimeSec, pair) &&
    pair.before !== null &&
    pair.after !== null &&
    pair.before !== pair.after &&
    pair.extrapolateSec === 0
  ) {
    const pairDist = Math.hypot(
      pair.after.frame.x - pair.before.frame.x,
      pair.after.frame.z - pair.before.frame.z,
    );
    const pairDt = Math.max(1e-3, pair.after.receivedAtSec - pair.before.receivedAtSec);
    if (pairDist >= TELEPORT_RESET_M && pairDist / pairDt > MAX_PLAUSIBLE_SPEED_MPS) {
      driver.playTimeSec = pair.after.receivedAtSec;
      copyTelemetryFrame(outFrame, pair.after.frame);
      driver.corrX = 0;
      driver.corrZ = 0;
      driver.corrHeadingRad = 0;
      driver.shouldResetTrail = true;
      snappedTeleport = true;
    }
  }

  if (
    !snappedTeleport &&
    !buffer.sampleInterpolated(driver.playTimeSec, outFrame, maxExtrapolationSec)
  ) {
    return false;
  }

  const rawX = outFrame.x;
  const rawZ = outFrame.z;

  // Absorb brief post-extrapolation convergence residuals smoothly so low-rate (1 Hz) feeds stay continuous.
  if (driver.hasPrevPose && !snappedTeleport) {
    const rawJumpM = Math.hypot(rawX - driver.prevRawX, rawZ - driver.prevRawZ);
    if (rawJumpM >= TELEPORT_RESET_M) {
      driver.corrX = 0;
      driver.corrZ = 0;
      driver.corrHeadingRad = 0;
      driver.shouldResetTrail = true;
    } else {
      if (dt > 0) {
        const decay = Math.exp(-dt / CORRECTION_TAU_SEC);
        driver.corrX *= decay;
        driver.corrZ *= decay;
        driver.corrHeadingRad *= decay;
        if (Math.abs(driver.corrX) < 1e-4) driver.corrX = 0;
        if (Math.abs(driver.corrZ) < 1e-4) driver.corrZ = 0;
        if (Math.abs(driver.corrHeadingRad) < 1e-4) driver.corrHeadingRad = 0;
      }

      const propX = rawX + driver.corrX;
      const propZ = rawZ + driver.corrZ;
      const stepX = propX - driver.prevX;
      const stepZ = propZ - driver.prevZ;
      const stepDist = Math.hypot(stepX, stepZ);
      const speedMps = Math.hypot(outFrame.vx, outFrame.vz);
      const maxStepM = Math.max(0.06, speedMps * dt * 1.25 + 0.035);

      if (stepDist > maxStepM && stepDist > 1e-6) {
        const keepRatio = maxStepM / stepDist;
        const clampedX = driver.prevX + stepX * keepRatio;
        const clampedZ = driver.prevZ + stepZ * keepRatio;
        driver.corrX = clampedX - rawX;
        driver.corrZ = clampedZ - rawZ;
      }

      const propHeading = normalizeAngle2Pi(outFrame.headingRad + driver.corrHeadingRad);
      const headingStep = shortestAngleDelta(driver.prevHeadingRad, propHeading);
      const maxTurnRad = Math.max(0.04, dt * 2.5);
      if (Math.abs(headingStep) > maxTurnRad) {
        const clampedHeading = normalizeAngle2Pi(
          driver.prevHeadingRad + Math.sign(headingStep) * maxTurnRad,
        );
        driver.corrHeadingRad = shortestAngleDelta(outFrame.headingRad, clampedHeading);
      }

      outFrame.x = rawX + driver.corrX;
      outFrame.z = rawZ + driver.corrZ;
      outFrame.headingRad = normalizeAngle2Pi(outFrame.headingRad + driver.corrHeadingRad);
    }
  }

  driver.hasPrevPose = true;
  driver.prevRawX = rawX;
  driver.prevRawZ = rawZ;
  driver.prevX = outFrame.x;
  driver.prevZ = outFrame.z;
  driver.prevHeadingRad = outFrame.headingRad;
  driver.shouldPublish = true;
  return true;
}

/**
 * Drives the 3D scene at 60fps from `liveBuffer` when `mode === "live"`.
 * Strictly zero React/Zustand writes and zero per-frame allocations inside `useFrame`.
 */
export function LiveDriver() {
  const scratchFrameRef = useRef(createNeutralTelemetryFrame());
  const driverRef = useRef(createLiveDriverState());
  const forceScratchRef = useRef({
    waves: createWaveFieldSampler(),
    breakdown: createEmptyForceBreakdown(),
    hull: Object.assign(createNeutralTelemetryFrame(), {
      angularVelocityWorld: { x: 0, y: 0, z: 0 },
    }),
    wind: { trueWindSpeedMps: 0, trueWindDirRad: 0 },
    sheets: { ...DEFAULT_CONTROL_INPUTS, autoTrim: false },
    hydroOptions: {
      vessel: getVesselProfile("racer-11m") as VesselProfile,
      current: { speedMps: 0, setDirRad: 0 } as CurrentParams,
      reefLevel: 0 as ReefLevel,
    },
    wasEnabled: false,
  });

  useFrame((_, delta) => {
    const driver = driverRef.current;
    const forceScratch = forceScratchRef.current;
    const { mode, isRecording, layers, seaState, vesselProfileId, current, reefLevel } =
      useAppStore.getState();
    if (mode !== "live") {
      if (driver.initialized) resetLiveDriverState(driver);
      if (forceScratch.wasEnabled) {
        forceScratch.wasEnabled = false;
        forceChannel.clear();
      }
      return;
    }

    const frame = scratchFrameRef.current;
    const stepped = stepLiveDriver(driver, liveBuffer, delta, frame);
    if (stepped) {
      if (driver.shouldResetTrail) telemetryChannel.reset();
      if (driver.shouldPublish) {
        telemetryChannel.publishFrame(frame);
        if (isRecording && recordingBuffer.isRecording()) {
          recordingBuffer.recordFrame(frame);
        }
      }
    }

    if (layers.forceVectors) {
      if ((stepped && driver.shouldPublish) || !forceScratch.wasEnabled) {
        const live = telemetryChannel.getLiveFrame();
        copyTelemetryFrame(forceScratch.hull, live);
        forceScratch.wind.trueWindSpeedMps = live.trueWindSpeedMps;
        forceScratch.wind.trueWindDirRad = live.trueWindDirRad;
        forceScratch.sheets.mainSailAngleRad = live.mainSailAngleRad;
        forceScratch.sheets.jibSailAngleRad = live.jibSailAngleRad;
        forceScratch.sheets.rudderAngleRad = live.rudderAngleRad;
        forceScratch.hydroOptions.vessel = getVesselProfile(vesselProfileId);
        forceScratch.hydroOptions.current = current;
        forceScratch.hydroOptions.reefLevel = reefLevel;
        computeForceBreakdownInto(
          forceScratch.breakdown,
          forceScratch.hull,
          forceScratch.wind,
          seaState,
          forceScratch.sheets,
          forceScratch.waves,
          forceScratch.hydroOptions,
        );
        forceChannel.publishSnapshot(forceScratch.breakdown);
        forceScratch.wasEnabled = true;
      }
    } else if (forceScratch.wasEnabled) {
      forceScratch.wasEnabled = false;
      forceChannel.clear();
    }
  }, DRIVER_PRIORITY);

  return null;
}
