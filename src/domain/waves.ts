import type { SeaStateParams, Vec3 } from "@/contracts";

export interface WaveSample {
  readonly elevationM: number;
  readonly slopeX: number;
  readonly slopeZ: number;
  readonly normal: Vec3;
}

export interface WaveFieldSampler {
  sample(x: number, z: number, timeSec: number, seaState: SeaStateParams): WaveSample;
}
