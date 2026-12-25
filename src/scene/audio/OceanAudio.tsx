import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { telemetryChannel, useAppStore } from "@/store";
import { resolveEffectiveSeaState } from "../ocean/waveUniforms";
import { computeOceanAudioMix, createSilentOceanAudioMix } from "./audioMix";

const NOISE_DURATION_SEC = 4;
const LOOP_CROSSFADE_SEC = 0.08;
const RAMP_TIME_SEC = 0.08;
const SUSPEND_DELAY_MS = 320;
const LAYER_OFFSETS_SEC = [0, 1.07, 2.19, 3.13] as const;

type AudioContextCtor = new () => AudioContext;

interface OceanAudioGraph {
  readonly context: AudioContext;
  readonly sources: readonly AudioBufferSourceNode[];
  readonly luffLfo: OscillatorNode;
  readonly luffLfoDepth: GainNode;
  readonly luffModGain: GainNode;
  readonly windFilter: BiquadFilterNode;
  readonly swellPreFilter: BiquadFilterNode;
  readonly swellFilter: BiquadFilterNode;
  readonly wakeFilter: BiquadFilterNode;
  readonly wakeAirFilter: BiquadFilterNode;
  readonly luffFilter: BiquadFilterNode;
  readonly windGain: GainNode;
  readonly swellGain: GainNode;
  readonly wakeGain: GainNode;
  readonly luffGain: GainNode;
  readonly masterGain: GainNode;
}

/** Browser autoplay or teardown can reject Web Audio state transitions; treat as benign no-op. */
function ignoreRejectedAudioOp(promise: Promise<void>): void {
  void promise.then(undefined, () => undefined);
}

function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  const ctor = win.AudioContext ?? win.webkitAudioContext;
  return typeof ctor === "function" ? ctor : null;
}

/** Deterministic PRNG so the procedural ocean noise buffer has repeatable timbre. */
function createMulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates one 4-second stereo seamless pink-noise buffer (Paul Kellet filter)
 * with an equal-power cosine/sine loop crossfade so looping is click-free.
 */
function createSeamlessNoiseBuffer(context: AudioContext): AudioBuffer {
  const sampleRate = context.sampleRate;
  const length = Math.max(1, Math.round(sampleRate * NOISE_DURATION_SEC));
  const fadeSamples = Math.min(Math.floor(length / 4), Math.round(sampleRate * LOOP_CROSSFADE_SEC));
  const buffer = context.createBuffer(2, length, sampleRate);
  const rand = createMulberry32(0x5a11_7a1e);

  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch);
    const tail = new Float32Array(fadeSamples);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    // Warm up the pink-noise filter so sample 0 starts in steady state.
    for (let i = 0; i < 256; i++) {
      const white = rand() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      b6 = white * 0.115926;
    }

    const total = length + fadeSamples;
    for (let i = 0; i < total; i++) {
      const white = rand() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      if (i < length) out[i] = pink;
      else tail[i - length] = pink;
    }

    for (let i = 0; i < fadeSamples; i++) {
      const phase = ((i + 0.5) / fadeSamples) * (Math.PI / 2);
      out[i] = out[i]! * Math.sin(phase) + tail[i]! * Math.cos(phase);
    }
  }
  return buffer;
}

function createGraph(): OceanAudioGraph | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  let context: AudioContext;
  try {
    context = new Ctor();
  } catch {
    return null;
  }

  const noiseBuffer = createSeamlessNoiseBuffer(context);
  const masterGain = context.createGain();
  masterGain.gain.value = 0;
  masterGain.connect(context.destination);

  const makeSource = (offsetSec: number) => {
    const source = context.createBufferSource();
    source.buffer = noiseBuffer;
    source.loop = true;
    source.start(0, offsetSec % noiseBuffer.duration);
    return source;
  };

  // Layer 1: wind rush (bandpass pink noise).
  const windSource = makeSource(LAYER_OFFSETS_SEC[0]);
  const windFilter = context.createBiquadFilter();
  windFilter.type = "bandpass";
  windFilter.frequency.value = 320;
  windFilter.Q.value = 0.9;
  const windGain = context.createGain();
  windGain.gain.value = 0;
  windSource.connect(windFilter).connect(windGain).connect(masterGain);

  // Layer 2: ocean swell / surf (cascaded lowpass for brown-weighted rumble).
  const swellSource = makeSource(LAYER_OFFSETS_SEC[1]);
  const swellPreFilter = context.createBiquadFilter();
  swellPreFilter.type = "lowpass";
  swellPreFilter.frequency.value = 480;
  swellPreFilter.Q.value = 0.55;
  const swellFilter = context.createBiquadFilter();
  swellFilter.type = "lowpass";
  swellFilter.frequency.value = 110;
  swellFilter.Q.value = 0.65;
  const swellGain = context.createGain();
  swellGain.gain.value = 0;
  swellSource.connect(swellPreFilter).connect(swellFilter).connect(swellGain).connect(masterGain);

  // Layer 3: bow water / wake hiss (highpass + gentle air roll-off).
  const wakeSource = makeSource(LAYER_OFFSETS_SEC[2]);
  const wakeFilter = context.createBiquadFilter();
  wakeFilter.type = "highpass";
  wakeFilter.frequency.value = 1200;
  wakeFilter.Q.value = 0.7;
  const wakeAirFilter = context.createBiquadFilter();
  wakeAirFilter.type = "lowpass";
  wakeAirFilter.frequency.value = 6500;
  wakeAirFilter.Q.value = 0.7;
  const wakeGain = context.createGain();
  wakeGain.gain.value = 0;
  wakeSource.connect(wakeFilter).connect(wakeAirFilter).connect(wakeGain).connect(masterGain);

  // Layer 4: sail luffing flutter (resonant bandpass modulated by a sine LFO).
  const luffSource = makeSource(LAYER_OFFSETS_SEC[3]);
  const luffFilter = context.createBiquadFilter();
  luffFilter.type = "bandpass";
  luffFilter.frequency.value = 180;
  luffFilter.Q.value = 2.6;
  const luffModGain = context.createGain();
  luffModGain.gain.value = 0.55;
  const luffLfo = context.createOscillator();
  luffLfo.type = "sine";
  luffLfo.frequency.value = 5;
  const luffLfoDepth = context.createGain();
  luffLfoDepth.gain.value = 0.45;
  luffLfo.connect(luffLfoDepth).connect(luffModGain.gain);
  luffLfo.start();
  const luffGain = context.createGain();
  luffGain.gain.value = 0;
  luffSource.connect(luffFilter).connect(luffModGain).connect(luffGain).connect(masterGain);

  return {
    context,
    sources: [windSource, swellSource, wakeSource, luffSource],
    luffLfo,
    luffLfoDepth,
    luffModGain,
    windFilter,
    swellPreFilter,
    swellFilter,
    wakeFilter,
    wakeAirFilter,
    luffFilter,
    windGain,
    swellGain,
    wakeGain,
    luffGain,
    masterGain,
  };
}

function disposeGraph(graph: OceanAudioGraph) {
  for (const source of graph.sources) {
    source.stop();
    source.disconnect();
  }
  graph.luffLfo.stop();
  graph.luffLfo.disconnect();
  graph.luffLfoDepth.disconnect();
  graph.luffModGain.disconnect();
  graph.windFilter.disconnect();
  graph.swellPreFilter.disconnect();
  graph.swellFilter.disconnect();
  graph.wakeFilter.disconnect();
  graph.wakeAirFilter.disconnect();
  graph.luffFilter.disconnect();
  graph.windGain.disconnect();
  graph.swellGain.disconnect();
  graph.wakeGain.disconnect();
  graph.luffGain.disconnect();
  graph.masterGain.disconnect();
  if (graph.context.state !== "closed") {
    ignoreRejectedAudioOp(graph.context.close());
  }
}

/** Procedural Web Audio ocean soundscape driven by the 60fps telemetry channel. */
export function OceanAudio() {
  const audioEnabled = useAppStore((state) => state.audioEnabled);
  const graphRef = useRef<OceanAudioGraph | null>(null);
  const mixRef = useRef(createSilentOceanAudioMix());
  const suspendTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (suspendTimerRef.current !== null) {
      window.clearTimeout(suspendTimerRef.current);
      suspendTimerRef.current = null;
    }

    if (audioEnabled) {
      if (!graphRef.current) graphRef.current = createGraph();
      const graph = graphRef.current;
      if (graph && graph.context.state === "suspended") {
        ignoreRejectedAudioOp(
          graph.context.resume().then(() => {
            if (
              graphRef.current === graph &&
              !useAppStore.getState().audioEnabled &&
              graph.context.state === "running"
            ) {
              graph.masterGain.gain.setTargetAtTime(0, graph.context.currentTime, RAMP_TIME_SEC);
              return graph.context.suspend();
            }
          }),
        );
      }
      return;
    }

    const graph = graphRef.current;
    if (!graph || graph.context.state !== "running") return;
    graph.masterGain.gain.setTargetAtTime(0, graph.context.currentTime, RAMP_TIME_SEC);
    suspendTimerRef.current = window.setTimeout(() => {
      suspendTimerRef.current = null;
      if (
        graphRef.current === graph &&
        !useAppStore.getState().audioEnabled &&
        graph.context.state === "running"
      ) {
        ignoreRejectedAudioOp(graph.context.suspend());
      }
    }, SUSPEND_DELAY_MS);
  }, [audioEnabled]);

  useEffect(() => {
    return () => {
      if (suspendTimerRef.current !== null) {
        window.clearTimeout(suspendTimerRef.current);
        suspendTimerRef.current = null;
      }
      if (graphRef.current) {
        disposeGraph(graphRef.current);
        graphRef.current = null;
      }
    };
  }, []);

  useFrame(() => {
    const graph = graphRef.current;
    if (!graph || graph.context.state !== "running") return;
    const state = useAppStore.getState();
    const active =
      state.audioEnabled &&
      (state.mode === "simulation" ||
        state.mode === "training" ||
        state.mode === "live" ||
        state.playback.isPlaying);
    const mix = computeOceanAudioMix(
      telemetryChannel.getLiveFrame(),
      resolveEffectiveSeaState(state.mode, state.seaState, state.activeDataset),
      active,
      mixRef.current,
    );
    const now = graph.context.currentTime;
    graph.masterGain.gain.setTargetAtTime(mix.masterGain, now, RAMP_TIME_SEC);
    graph.windGain.gain.setTargetAtTime(mix.windGain, now, RAMP_TIME_SEC);
    graph.windFilter.frequency.setTargetAtTime(mix.windFreqHz, now, RAMP_TIME_SEC);
    graph.swellGain.gain.setTargetAtTime(mix.swellGain, now, RAMP_TIME_SEC);
    graph.swellFilter.frequency.setTargetAtTime(mix.swellFreqHz, now, RAMP_TIME_SEC);
    graph.wakeGain.gain.setTargetAtTime(mix.wakeGain, now, RAMP_TIME_SEC);
    graph.wakeFilter.frequency.setTargetAtTime(mix.wakeFreqHz, now, RAMP_TIME_SEC);
    graph.luffGain.gain.setTargetAtTime(mix.luffGain, now, RAMP_TIME_SEC);
    graph.luffFilter.frequency.setTargetAtTime(mix.luffFreqHz, now, RAMP_TIME_SEC);
    graph.luffLfo.frequency.setTargetAtTime(mix.luffRateHz, now, RAMP_TIME_SEC);
  });

  return null;
}
