import type { CollisionKind } from "@/contracts";
import type { OceanAudioGraph } from "./audioGraph";
import {
  computeAirhornParams,
  computeCollisionThudParams,
  computeMarkChimeParams,
  computeSailSnapParams,
  computeWinchClickParams,
} from "./sfxTriggers";

/** Synthesizes a one-shot low-frequency hull/buoy/dock impact thud into the live audio graph. */
export function triggerCollisionThud(
  graph: OceanAudioGraph,
  kind: CollisionKind,
  impactSpeedMps: number,
  volume: number,
): void {
  const params = computeCollisionThudParams(kind, impactSpeedMps, volume);
  if (params.gain <= 0.005) return;
  const { context, sfxGain, activeOneShots } = graph;
  const now = context.currentTime;
  const osc = context.createOscillator();
  const env = context.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(params.startFreqHz, now);
  osc.frequency.exponentialRampToValueAtTime(
    Math.max(20, params.endFreqHz),
    now + params.durationSec,
  );
  env.gain.setValueAtTime(params.gain, now);
  env.gain.exponentialRampToValueAtTime(0.0001, now + params.durationSec);
  osc.connect(env).connect(sfxGain);
  activeOneShots.add(osc);
  osc.start(now);
  osc.stop(now + params.durationSec + 0.02);
  osc.onended = () => {
    activeOneShots.delete(osc);
    osc.disconnect();
    env.disconnect();
  };
}

/** Synthesizes a crisp metallic ratchet click when manually trimming mainsail or jib. */
export function triggerWinchClick(
  graph: OceanAudioGraph,
  trimDeltaRad: number,
  volume: number,
): void {
  const params = computeWinchClickParams(trimDeltaRad, volume);
  if (params.gain <= 0.005) return;
  const { context, sfxGain, activeOneShots } = graph;
  const now = context.currentTime;
  const osc = context.createOscillator();
  const filter = context.createBiquadFilter();
  const env = context.createGain();
  osc.type = "square";
  osc.frequency.setValueAtTime(params.freqHz, now);
  osc.frequency.exponentialRampToValueAtTime(params.freqHz * 0.52, now + params.durationSec);
  filter.type = "bandpass";
  filter.frequency.setValueAtTime(params.freqHz * 1.1, now);
  filter.Q.setValueAtTime(3.2, now);
  env.gain.setValueAtTime(params.gain, now);
  env.gain.exponentialRampToValueAtTime(0.0001, now + params.durationSec);
  osc.connect(filter).connect(env).connect(sfxGain);
  activeOneShots.add(osc);
  osc.start(now);
  osc.stop(now + params.durationSec + 0.015);
  osc.onended = () => {
    activeOneShots.delete(osc);
    osc.disconnect();
    filter.disconnect();
    env.disconnect();
  };
}

/** Synthesizes a brief cloth-snap + low thump as sails cross the wind during a tack or gybe. */
export function triggerSailSnap(graph: OceanAudioGraph, awsMps: number, volume: number): void {
  const params = computeSailSnapParams(awsMps, volume);
  if (params.gain <= 0.005) return;
  const { context, noiseBuffer, sfxGain, activeOneShots } = graph;
  const now = context.currentTime;

  const thump = context.createOscillator();
  const thumpEnv = context.createGain();
  thump.type = "triangle";
  thump.frequency.setValueAtTime(params.thumpFreqHz, now);
  thump.frequency.exponentialRampToValueAtTime(42, now + params.durationSec);
  thumpEnv.gain.setValueAtTime(params.gain * 0.85, now);
  thumpEnv.gain.exponentialRampToValueAtTime(0.0001, now + params.durationSec);
  thump.connect(thumpEnv).connect(sfxGain);
  activeOneShots.add(thump);
  thump.start(now);
  thump.stop(now + params.durationSec + 0.02);
  thump.onended = () => {
    activeOneShots.delete(thump);
    thump.disconnect();
    thumpEnv.disconnect();
  };

  const burst = context.createBufferSource();
  burst.buffer = noiseBuffer;
  const bandpass = context.createBiquadFilter();
  bandpass.type = "bandpass";
  bandpass.frequency.setValueAtTime(params.snapFreqHz, now);
  bandpass.Q.setValueAtTime(1.4, now);
  const burstEnv = context.createGain();
  burstEnv.gain.setValueAtTime(params.gain * 1.15, now);
  burstEnv.gain.exponentialRampToValueAtTime(0.0001, now + params.durationSec * 0.8);
  burst.connect(bandpass).connect(burstEnv).connect(sfxGain);
  activeOneShots.add(burst);
  burst.start(now, 0.2, params.durationSec);
  burst.onended = () => {
    activeOneShots.delete(burst);
    burst.disconnect();
    bandpass.disconnect();
    burstEnv.disconnect();
  };
}

/** Synthesizes a dual-detuned race start airhorn blast when a training mission begins. */
export function triggerRaceAirhorn(graph: OceanAudioGraph, volume: number): void {
  const params = computeAirhornParams(volume);
  if (params.gain <= 0.005) return;
  const { context, sfxGain, activeOneShots } = graph;
  const now = context.currentTime;
  const oscA = context.createOscillator();
  const oscB = context.createOscillator();
  const lp = context.createBiquadFilter();
  const env = context.createGain();
  oscA.type = "sawtooth";
  oscB.type = "sawtooth";
  oscA.frequency.setValueAtTime(params.lowFreqHz, now);
  oscB.frequency.setValueAtTime(params.highFreqHz, now);
  lp.type = "lowpass";
  lp.frequency.setValueAtTime(params.cutoffHz, now);
  lp.Q.setValueAtTime(1.2, now);
  env.gain.setValueAtTime(0.001, now);
  env.gain.linearRampToValueAtTime(params.gain, now + 0.055);
  env.gain.setValueAtTime(params.gain * 0.92, now + params.durationSec - 0.14);
  env.gain.exponentialRampToValueAtTime(0.0001, now + params.durationSec);
  oscA.connect(lp);
  oscB.connect(lp);
  lp.connect(env).connect(sfxGain);
  activeOneShots.add(oscA);
  activeOneShots.add(oscB);
  oscA.start(now);
  oscB.start(now);
  oscA.stop(now + params.durationSec + 0.02);
  oscB.stop(now + params.durationSec + 0.02);
  oscA.onended = () => {
    activeOneShots.delete(oscA);
    activeOneShots.delete(oscB);
    oscA.disconnect();
    oscB.disconnect();
    lp.disconnect();
    env.disconnect();
  };
}

/** Synthesizes a crisp two-tone nautical confirmation chime for mark pass & completion. */
export function triggerMarkChime(graph: OceanAudioGraph, volume: number): void {
  const params = computeMarkChimeParams(volume);
  if (params.gain <= 0.005) return;
  const { context, sfxGain, activeOneShots } = graph;
  const now = context.currentTime;
  const notes: readonly [number, number][] = [
    [params.firstFreqHz, 0],
    [params.secondFreqHz, params.secondDelaySec],
  ];
  for (const [freq, delay] of notes) {
    const start = now + delay;
    const osc = context.createOscillator();
    const env = context.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, start);
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(params.gain, start + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0001, start + params.durationSec);
    osc.connect(env).connect(sfxGain);
    activeOneShots.add(osc);
    osc.start(start);
    osc.stop(start + params.durationSec + 0.02);
    osc.onended = () => {
      activeOneShots.delete(osc);
      osc.disconnect();
      env.disconnect();
    };
  }
}
