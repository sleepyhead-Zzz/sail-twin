import type { SeaStateParams, Vec3 } from "@/contracts";
import { normalizeAnglePi } from "./coordinates";

export interface WaveSample {
  readonly elevationM: number;
  readonly slopeX: number;
  readonly slopeZ: number;
  readonly normal: Vec3;
}

export type WaveSlopeTarget = {
  -readonly [Key in "elevationM" | "slopeX" | "slopeZ"]: WaveSample[Key];
};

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
  { wavelengthRatio: 1, dirOffsetRad: 0, weight: 0.5, phaseOffset: 0 },
  { wavelengthRatio: 0.56, dirOffsetRad: 0.32, weight: 0.25, phaseOffset: 1.4 },
  { wavelengthRatio: 0.29, dirOffsetRad: -0.48, weight: 0.16, phaseOffset: 3.7 },
  { wavelengthRatio: 0.14, dirOffsetRad: 0.71, weight: 0.09, phaseOffset: 5.1 },
] as const;

export interface WaveUniformComponent {
  readonly amplitudeM: number;
  readonly dirX: number;
  readonly dirZ: number;
  readonly waveNumber: number;
  readonly angularFreq: number;
  readonly phaseOffset: number;
}

/** Elevation is the sum of amplitudeM * sin(k·position - ωt + phaseOffset). */
export function getWaveUniformComponents(
  seaState: SeaStateParams,
): readonly WaveUniformComponent[] {
  const amplitude = Math.max(0, seaState.waveHeightM) / 2;
  const peakFrequency = (2 * Math.PI) / seaState.wavePeriodSec;
  return WAVE_SPECTRUM_WEIGHTS.map(({ wavelengthRatio, dirOffsetRad, weight, phaseOffset }) => {
    const bearing = seaState.waveDirRad + dirOffsetRad;
    // Deep-water dispersion: ω² = gk. The bearing points back to the source.
    const angularFreq = peakFrequency / Math.sqrt(wavelengthRatio);
    return {
      amplitudeM: amplitude * weight,
      dirX: -Math.sin(bearing),
      dirZ: Math.cos(bearing),
      waveNumber: (angularFreq * angularFreq) / 9.81,
      angularFreq,
      phaseOffset,
    };
  });
}

const FLAT_WAVE: WaveSample = { elevationM: 0, slopeX: 0, slopeZ: 0, normal: { x: 0, y: 1, z: 0 } };

export function createWaveFieldSampler(): InPlaceWaveSampler {
  let previousSea: SeaStateParams | undefined;
  let components: readonly WaveUniformComponent[] = [];
  const scratch: WaveSlopeTarget = { elevationM: 0, slopeX: 0, slopeZ: 0 };

  function sampleInto(
    target: WaveSlopeTarget,
    x: number,
    z: number,
    timeSec: number,
    seaState: SeaStateParams,
  ): void {
    target.elevationM = 0;
    target.slopeX = 0;
    target.slopeZ = 0;
    if (seaState.waveHeightM <= 0) return;
    if (previousSea !== seaState) {
      components = getWaveUniformComponents(seaState);
      previousSea = seaState;
    }
    for (let i = 0; i < components.length; i++) {
      const c = components[i]!;
      const spatial = c.waveNumber * (x * c.dirX + z * c.dirZ);
      const phase = normalizeAnglePi(
        normalizeAnglePi(spatial) - normalizeAnglePi(c.angularFreq * timeSec) + c.phaseOffset,
      );
      target.elevationM += c.amplitudeM * Math.sin(phase);
      const slope = c.amplitudeM * c.waveNumber * Math.cos(phase);
      target.slopeX += slope * c.dirX;
      target.slopeZ += slope * c.dirZ;
    }
  }

  return {
    sampleInto,
    sample(x, z, timeSec, seaState) {
      if (seaState.waveHeightM <= 0) return FLAT_WAVE;
      sampleInto(scratch, x, z, timeSec, seaState);
      const { elevationM, slopeX, slopeZ } = scratch;
      const scale = 1 / Math.hypot(slopeX, 1, slopeZ);
      return {
        elevationM,
        slopeX,
        slopeZ,
        normal: { x: -slopeX * scale, y: scale, z: -slopeZ * scale },
      };
    },
  };
}
