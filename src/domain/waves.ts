import { GRAVITY_MPS2, type SeaStateParams, type Vec3, type WindParams } from "@/contracts";
import { normalizeAngle2Pi, normalizeAnglePi } from "./coordinates";

export interface MutableVec3 {
  x: number;
  y: number;
  z: number;
}

export interface WaveSample {
  readonly elevationM: number;
  readonly slopeX: number;
  readonly slopeZ: number;
  readonly normal: Vec3;
  readonly orbitalVelocity: Vec3;
  readonly crestFactor: number;
}

export interface WaveSlopeTarget {
  elevationM: number;
  slopeX: number;
  slopeZ: number;
  orbitalVelocity?: MutableVec3;
  crestFactor?: number;
}

export interface WaveFieldSampler {
  sample(x: number, z: number, timeSec: number, seaState: SeaStateParams): WaveSample;
}

export interface InPlaceWaveSampler extends WaveFieldSampler {
  /** The same field written in place, for allocation-free per-frame consumers. */
  sampleInto(
    target: WaveSlopeTarget,
    x: number,
    z: number,
    timeSec: number,
    seaState: SeaStateParams,
  ): void;
}

export const WAVE_SPECTRUM_WEIGHTS = [
  { wavelengthRatio: 1.0, dirOffsetRad: 0.0, weight: 0.34, phaseOffset: 0.0, steepness: 1.15 },
  { wavelengthRatio: 0.72, dirOffsetRad: 0.19, weight: 0.22, phaseOffset: 1.3, steepness: 1.25 },
  { wavelengthRatio: 0.52, dirOffsetRad: -0.27, weight: 0.15, phaseOffset: 2.7, steepness: 1.35 },
  { wavelengthRatio: 0.36, dirOffsetRad: 0.38, weight: 0.11, phaseOffset: 4.1, steepness: 1.4 },
  { wavelengthRatio: 0.25, dirOffsetRad: -0.46, weight: 0.075, phaseOffset: 5.4, steepness: 1.35 },
  { wavelengthRatio: 0.17, dirOffsetRad: 0.55, weight: 0.05, phaseOffset: 0.8, steepness: 1.25 },
  { wavelengthRatio: 0.12, dirOffsetRad: -0.64, weight: 0.033, phaseOffset: 2.1, steepness: 1.1 },
  { wavelengthRatio: 0.08, dirOffsetRad: 0.72, weight: 0.022, phaseOffset: 3.5, steepness: 0.95 },
] as const;

export const MAX_WAVE_STEEPNESS = 0.62;

export interface WaveUniformComponent {
  readonly amplitudeM: number;
  readonly horizAmpM: number;
  readonly dirX: number;
  readonly dirZ: number;
  readonly waveNumber: number;
  readonly angularFreq: number;
  readonly phaseOffset: number;
}

/**
 * Eight-component Gerstner wave spectrum.
 *
 * Forward displacement from undisplaced (x0, z0):
 *   theta_i = k_i * (dirX * x0 + dirZ * z0) - omega_i * t + phaseOffset
 *   dx = +sum(horizAmpM * dirX * cos(theta_i))
 *   dz = +sum(horizAmpM * dirZ * cos(theta_i))
 *   y  =  sum(amplitudeM * sin(theta_i))
 *
 * Total steepness sum(k_i * horizAmpM) is capped at MAX_WAVE_STEEPNESS so det(J) > 0 everywhere.
 */
export function getWaveUniformComponents(
  seaState: SeaStateParams,
): readonly WaveUniformComponent[] {
  const amplitude = Math.max(0, seaState.waveHeightM) / 2;
  const peakFrequency = (2 * Math.PI) / seaState.wavePeriodSec;
  let totalSteepness = 0;
  const raw = WAVE_SPECTRUM_WEIGHTS.map(
    ({ wavelengthRatio, dirOffsetRad, weight, phaseOffset, steepness }) => {
      const bearing = seaState.waveDirRad + dirOffsetRad;
      // Deep-water dispersion: ω² = gk. The bearing points back to the source.
      const angularFreq = peakFrequency / Math.sqrt(wavelengthRatio);
      const waveNumber = (angularFreq * angularFreq) / GRAVITY_MPS2;
      const amplitudeM = amplitude * weight;
      const rawHorizAmpM = amplitudeM * steepness;
      totalSteepness += waveNumber * rawHorizAmpM;
      return {
        amplitudeM,
        rawHorizAmpM,
        dirX: -Math.sin(bearing),
        dirZ: Math.cos(bearing),
        waveNumber,
        angularFreq,
        phaseOffset,
      };
    },
  );
  const steepnessScale =
    totalSteepness > MAX_WAVE_STEEPNESS ? MAX_WAVE_STEEPNESS / totalSteepness : 1;
  return raw.map(({ rawHorizAmpM, ...rest }) => ({
    ...rest,
    horizAmpM: rawHorizAmpM * steepnessScale,
  }));
}

const WIND_SPEED_MAX_MPS = 25;
const HEIGHT_TANH_K = 1.15;
const HEIGHT_TANH_NORM = Math.tanh(HEIGHT_TANH_K);
const PERIOD_TANH_K = 1.95;
const PERIOD_TANH_NORM = Math.tanh(PERIOD_TANH_K);

/** Smooth coastal wind-wave coupling from true wind to sea state. */
export function deriveSeaStateFromWind(wind: WindParams): SeaStateParams {
  const u = Math.min(1, Math.max(0, wind.trueWindSpeedMps / WIND_SPEED_MAX_MPS));
  const waveHeightM = 0.15 + 3.35 * (Math.tanh(HEIGHT_TANH_K * u) / HEIGHT_TANH_NORM);
  const wavePeriodSec = 3.8 + 4.4 * (Math.tanh(PERIOD_TANH_K * u) / PERIOD_TANH_NORM);
  return {
    waveHeightM,
    wavePeriodSec,
    waveDirRad: normalizeAngle2Pi(wind.trueWindDirRad),
  };
}

const NEWTON_STEPS = 3;

const FLAT_WAVE: WaveSample = {
  elevationM: 0,
  slopeX: 0,
  slopeZ: 0,
  normal: { x: 0, y: 1, z: 0 },
  orbitalVelocity: { x: 0, y: 0, z: 0 },
  crestFactor: 0,
};

export function createWaveFieldSampler(): InPlaceWaveSampler {
  let cachedHeight = Number.NaN;
  let cachedPeriod = Number.NaN;
  let cachedDir = Number.NaN;
  let components: readonly WaveUniformComponent[] = [];
  const basePhases = new Float64Array(WAVE_SPECTRUM_WEIGHTS.length);
  const scratch: Required<WaveSlopeTarget> = {
    elevationM: 0,
    slopeX: 0,
    slopeZ: 0,
    orbitalVelocity: { x: 0, y: 0, z: 0 },
    crestFactor: 0,
  };

  function sampleInto(
    target: WaveSlopeTarget,
    x: number,
    z: number,
    timeSec: number,
    seaState: SeaStateParams,
  ): void {
    if (seaState.waveHeightM <= 0) {
      target.elevationM = 0;
      target.slopeX = 0;
      target.slopeZ = 0;
      if (target.orbitalVelocity) {
        target.orbitalVelocity.x = 0;
        target.orbitalVelocity.y = 0;
        target.orbitalVelocity.z = 0;
      }
      if ("crestFactor" in target) target.crestFactor = 0;
      return;
    }
    if (
      cachedHeight !== seaState.waveHeightM ||
      cachedPeriod !== seaState.wavePeriodSec ||
      cachedDir !== seaState.waveDirRad
    ) {
      components = getWaveUniformComponents(seaState);
      cachedHeight = seaState.waveHeightM;
      cachedPeriod = seaState.wavePeriodSec;
      cachedDir = seaState.waveDirRad;
    }
    const count = components.length;
    for (let i = 0; i < count; i++) {
      const c = components[i]!;
      const spatial = c.waveNumber * (x * c.dirX + z * c.dirZ);
      basePhases[i] = normalizeAnglePi(
        normalizeAnglePi(spatial) - normalizeAnglePi(c.angularFreq * timeSec) + c.phaseOffset,
      );
    }

    // Invert Gerstner horizontal shift p = p0 + disp(p0) by solving for delta = p - p0.
    let dx = 0;
    let dz = 0;
    for (let step = 0; step < NEWTON_STEPS; step++) {
      let dispX = 0;
      let dispZ = 0;
      let jxx = 1;
      let jxz = 0;
      let jzz = 1;
      for (let i = 0; i < count; i++) {
        const c = components[i]!;
        const phase = basePhases[i]! - c.waveNumber * (dx * c.dirX + dz * c.dirZ);
        const sn = Math.sin(phase);
        const cs = Math.cos(phase);
        const bc = c.horizAmpM * cs;
        dispX += bc * c.dirX;
        dispZ += bc * c.dirZ;
        const kbs = c.waveNumber * c.horizAmpM * sn;
        jxx -= kbs * c.dirX * c.dirX;
        jxz -= kbs * c.dirX * c.dirZ;
        jzz -= kbs * c.dirZ * c.dirZ;
      }
      const rx = dispX - dx;
      const rz = dispZ - dz;
      const invDet = 1 / (jxx * jzz - jxz * jxz);
      dx += (jzz * rx - jxz * rz) * invDet;
      dz += (jxx * rz - jxz * rx) * invDet;
    }

    let elevationM = 0;
    let gradX = 0;
    let gradZ = 0;
    let jxx = 1;
    let jxz = 0;
    let jzz = 1;
    let ovX = 0;
    let ovY = 0;
    let ovZ = 0;
    for (let i = 0; i < count; i++) {
      const c = components[i]!;
      const phase = basePhases[i]! - c.waveNumber * (dx * c.dirX + dz * c.dirZ);
      const sn = Math.sin(phase);
      const cs = Math.cos(phase);
      elevationM += c.amplitudeM * sn;
      const kaCos = c.amplitudeM * c.waveNumber * cs;
      gradX += kaCos * c.dirX;
      gradZ += kaCos * c.dirZ;
      const kbs = c.waveNumber * c.horizAmpM * sn;
      jxx -= kbs * c.dirX * c.dirX;
      jxz -= kbs * c.dirX * c.dirZ;
      jzz -= kbs * c.dirZ * c.dirZ;
      const obSin = c.angularFreq * c.horizAmpM * sn;
      ovX += obSin * c.dirX;
      ovZ += obSin * c.dirZ;
      ovY -= c.angularFreq * c.amplitudeM * cs;
    }
    const detJ = jxx * jzz - jxz * jxz;
    const invDet = 1 / detJ;
    target.elevationM = elevationM;
    target.slopeX = (jzz * gradX - jxz * gradZ) * invDet;
    target.slopeZ = (jxx * gradZ - jxz * gradX) * invDet;
    if (target.orbitalVelocity) {
      target.orbitalVelocity.x = ovX;
      target.orbitalVelocity.y = ovY;
      target.orbitalVelocity.z = ovZ;
    }
    if ("crestFactor" in target) {
      target.crestFactor = Math.min(1, Math.max(0, 1 - detJ));
    }
  }

  return {
    sampleInto,
    sample(x, z, timeSec, seaState) {
      if (seaState.waveHeightM <= 0) return FLAT_WAVE;
      sampleInto(scratch, x, z, timeSec, seaState);
      const { elevationM, slopeX, slopeZ, orbitalVelocity, crestFactor } = scratch;
      const scale = 1 / Math.hypot(slopeX, 1, slopeZ);
      return {
        elevationM,
        slopeX,
        slopeZ,
        normal: { x: -slopeX * scale, y: scale, z: -slopeZ * scale },
        orbitalVelocity: { x: orbitalVelocity.x, y: orbitalVelocity.y, z: orbitalVelocity.z },
        crestFactor,
      };
    },
  };
}
