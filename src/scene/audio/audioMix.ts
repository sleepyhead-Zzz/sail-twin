import {
  DEG_TO_RAD,
  type CanonicalTelemetryFrame,
  type CollisionKind,
  type SeaStateParams,
  type WeatherPresetId,
} from "@/contracts";

/** Matches the visual luff zone in sailShader.ts (36° onset to 14° full luff). */
const LUFF_ONSET_RAD = 36 * DEG_TO_RAD;
const LUFF_FULL_RAD = 14 * DEG_TO_RAD;
const LUFF_MIN_WIND_MPS = 1.5;

const MASTER_ACTIVE_GAIN = 0.72;
const WIND_MAX_GAIN = 0.38;
const SWELL_MAX_GAIN = 0.46;
const WAKE_MAX_GAIN = 0.3;
const LUFF_MAX_GAIN = 0.28;
const RAIN_BASE_GAIN = 0.22;
const RAIN_WIND_GAIN = 0.14;

export interface OceanAudioMix {
  masterGain: number;
  windGain: number;
  windFreqHz: number;
  swellGain: number;
  swellFreqHz: number;
  wakeGain: number;
  wakeFreqHz: number;
  luffGain: number;
  luffFreqHz: number;
  luffRateHz: number;
  rainGain: number;
  rainFreqHz: number;
}

export interface OceanAudioMixOptions {
  /** Master volume multiplier in [0, 1] (default 1). */
  readonly volume?: number;
  /** Active weather preset driving squall rain ambience. */
  readonly weatherPreset?: WeatherPresetId;
}

export interface CollisionThudParams {
  readonly gain: number;
  readonly startFreqHz: number;
  readonly endFreqHz: number;
  readonly durationSec: number;
}

export function createSilentOceanAudioMix(): OceanAudioMix {
  return {
    masterGain: 0,
    windGain: 0,
    windFreqHz: 260,
    swellGain: 0,
    swellFreqHz: 85,
    wakeGain: 0,
    wakeFreqHz: 950,
    luffGain: 0,
    luffFreqHz: 140,
    luffRateHz: 4.5,
    rainGain: 0,
    rainFreqHz: 2600,
  };
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function smoothstep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/** Synthesizes damped low-frequency hull/buoy/dock impact thud envelope parameters. */
export function computeCollisionThudParams(
  kind: CollisionKind,
  impactSpeedMps: number,
  volume = 1,
): CollisionThudParams {
  const speedNorm = clamp01(Math.max(0, impactSpeedMps) / 7);
  const vol = clamp01(volume);
  const baseGain = kind === "breakwater" || kind === "dock" ? 0.55 : kind === "buoy" ? 0.42 : 0.22;
  const gain = clamp01(baseGain * (0.35 + 0.65 * speedNorm) * vol);
  const startFreqHz = kind === "buoy" ? 135 : kind === "boundary" ? 180 : 95;
  const endFreqHz = kind === "buoy" ? 48 : kind === "boundary" ? 90 : 34;
  const durationSec = kind === "breakwater" || kind === "dock" ? 0.32 : 0.22;
  return { gain, startFreqHz, endFreqHz, durationSec };
}

/**
 * Pure five-layer acoustic mix for the procedural ocean soundscape:
 *  1) Wind rush (apparent wind speed -> bandpass pink noise)
 *  2) Ocean swell / surf (sea state + live heave -> lowpass brown-weighted noise)
 *  3) Bow water / wake hiss (SOG + bow pitch plunge -> highpass spray noise)
 *  4) Sail luffing flutter (head-to-wind zone -> LFO-modulated resonant noise)
 *  5) Squall rain ambience (bandpass rain sheen active in `"squall"` weather)
 */
export function computeOceanAudioMix(
  frame: CanonicalTelemetryFrame,
  seaState: SeaStateParams,
  active: boolean,
  out: OceanAudioMix = createSilentOceanAudioMix(),
  options?: OceanAudioMixOptions,
): OceanAudioMix {
  const volume = clamp01(options?.volume ?? 1);
  if (!active || volume === 0) {
    out.masterGain = 0;
    out.windGain = 0;
    out.windFreqHz = 260;
    out.swellGain = 0;
    out.swellFreqHz = 85;
    out.wakeGain = 0;
    out.wakeFreqHz = 950;
    out.luffGain = 0;
    out.luffFreqHz = 140;
    out.luffRateHz = 4.5;
    out.rainGain = 0;
    out.rainFreqHz = 2600;
    return out;
  }

  const aws = Math.max(0, frame.apparentWindSpeedMps);
  const windNorm = 1 - Math.exp(-aws / 12);
  const windGain = WIND_MAX_GAIN * windNorm ** 1.35;
  const windFreqHz = 260 + 1140 * windNorm;

  const baseWave = Math.max(0, seaState.waveHeightM);
  const liveWave = Math.abs(frame.waveHeightM);
  const effectiveWave = baseWave + 0.45 * liveWave;
  const swellNorm = 1 - Math.exp(-effectiveWave / 2.2);
  const swellGain = SWELL_MAX_GAIN * swellNorm;
  const swellFreqHz = 85 + 295 * swellNorm;

  const sog = Math.max(0, frame.sogMps);
  // Bow down is negative pitchRad in the YXZ boat frame.
  const bowPlunge = Math.max(0, -frame.pitchRad);
  const wakeDrive = sog / 4.5 + bowPlunge * (1.2 + 0.5 * Math.min(sog, 15));
  const wakeNorm = 1 - Math.exp(-wakeDrive);
  const wakeGain = WAKE_MAX_GAIN * wakeNorm;
  const wakeFreqHz = 950 + 2450 * wakeNorm;

  const absAwa = Math.abs(frame.apparentWindAngleRad);
  const luffAngleFactor = smoothstep01(
    (LUFF_ONSET_RAD - absAwa) / (LUFF_ONSET_RAD - LUFF_FULL_RAD),
  );
  const luffWindExcess = Math.max(0, aws - LUFF_MIN_WIND_MPS);
  const luffWindFactor = 1 - Math.exp(-luffWindExcess / 6);
  const luffIntensity = luffAngleFactor * luffWindFactor;
  const luffGain = LUFF_MAX_GAIN * luffIntensity;
  const luffFreqHz = 140 + 180 * luffWindFactor;
  const luffRateHz = 4.5 + 7.5 * luffWindFactor;

  const isSquall = options?.weatherPreset === "squall";
  const rainGain = isSquall ? RAIN_BASE_GAIN + RAIN_WIND_GAIN * windNorm : 0;
  const rainFreqHz = isSquall ? 2400 + 1400 * windNorm : 2600;

  out.masterGain = MASTER_ACTIVE_GAIN * volume;
  out.windGain = windGain;
  out.windFreqHz = windFreqHz;
  out.swellGain = swellGain;
  out.swellFreqHz = swellFreqHz;
  out.wakeGain = wakeGain;
  out.wakeFreqHz = wakeFreqHz;
  out.luffGain = luffGain;
  out.luffFreqHz = luffFreqHz;
  out.luffRateHz = luffRateHz;
  out.rainGain = rainGain;
  out.rainFreqHz = rainFreqHz;
  return out;
}
