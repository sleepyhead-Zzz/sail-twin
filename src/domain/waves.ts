import type { SeaStateParams, Vec3 } from "@/contracts";
import { normalizeAnglePi } from "./coordinates";

export interface WaveSample {
  readonly elevationM: number;
  readonly slopeX: number;
  readonly slopeZ: number;
  readonly normal: Vec3;
}

export interface WaveFieldSampler {
  sample(x: number, z: number, timeSec: number, seaState: SeaStateParams): WaveSample;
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

export function createWaveFieldSampler(): WaveFieldSampler {
  let previousSea: SeaStateParams | undefined;
  let components: readonly WaveUniformComponent[];
  return {
    sample(x, z, timeSec, seaState) {
      if (seaState.waveHeightM <= 0) return FLAT_WAVE;
      if (previousSea !== seaState) {
        components = getWaveUniformComponents(seaState);
        previousSea = seaState;
      }
      let elevationM = 0,
        slopeX = 0,
        slopeZ = 0;
      for (const c of components) {
        const spatial = c.waveNumber * (x * c.dirX + z * c.dirZ);
        const phase = normalizeAnglePi(
          normalizeAnglePi(spatial) - normalizeAnglePi(c.angularFreq * timeSec) + c.phaseOffset,
        );
        elevationM += c.amplitudeM * Math.sin(phase);
        const slope = c.amplitudeM * c.waveNumber * Math.cos(phase);
        slopeX += slope * c.dirX;
        slopeZ += slope * c.dirZ;
      }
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
