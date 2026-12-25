import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type {
  AppMode,
  AudioStatus,
  CollisionKind,
  PlaybackState,
  TelemetryDataset,
  WeatherPresetId,
} from "@/contracts";
import { collisionChannel, telemetryChannel, useAppStore } from "@/store";
import { resolveEffectiveSeaState } from "../ocean/waveUniforms";
import {
  computeAirhornParams,
  computeCollisionThudParams,
  computeMarkChimeParams,
  computeOceanAudioMix,
  computeSailSnapParams,
  computeWinchClickParams,
  createEmptySfxTriggerOutput,
  createSfxTrackerState,
  createSilentOceanAudioMix,
  stepSfxTriggers,
} from "./audioMix";

const NOISE_DURATION_SEC = 4;
const LOOP_CROSSFADE_SEC = 0.08;
const RAMP_TIME_SEC = 0.08;
const SUSPEND_DELAY_MS = 320;
const REPLAY_END_EPSILON_SEC = 1e-3;
const LAYER_OFFSETS_SEC = [0, 1.07, 2.19, 3.13, 0.53] as const;

type AudioContextCtor = new () => AudioContext;

/** Maps store toggle + Web Audio capability/state into canonical `AudioStatus`. */
export function resolveAudioStatus(
  audioEnabled: boolean,
  supported: boolean,
  contextState: AudioContextState | null,
  resumeBlocked = false,
): AudioStatus {
  if (!audioEnabled) return "muted";
  if (!supported) return "unsupported";
  if (resumeBlocked) return "blocked";
  if (contextState === "running") return "active";
  return "blocked";
}

/**
 * Determines whether the ocean soundscape should actively emit sound.
 * Silences replay automatically when paused, empty, or halted at the end of a non-loop track.
 */
export function isOceanAudioActive(
  audioEnabled: boolean,
  mode: AppMode,
  playback: Pick<PlaybackState, "isPlaying" | "loop" | "durationSec">,
  activeDataset: Pick<TelemetryDataset, "meta"> | null,
  liveTimestampSec: number,
): boolean {
  if (!audioEnabled) return false;
  if (mode === "simulation" || mode === "training" || mode === "live") return true;
  if (!playback.isPlaying) return false;
  const durationSec = activeDataset?.meta.durationSec ?? playback.durationSec;
  if (
    !playback.loop &&
    (durationSec <= 0 || liveTimestampSec >= durationSec - REPLAY_END_EPSILON_SEC)
  ) {
    return false;
  }
  return true;
}

interface OceanAudioGraph {
  readonly context: AudioContext;
  readonly noiseBuffer: AudioBuffer;
  readonly sources: readonly AudioBufferSourceNode[];
  readonly activeOneShots: Set<AudioScheduledSourceNode>;
  readonly luffLfo: OscillatorNode;
  readonly luffLfoDepth: GainNode;
  readonly luffModGain: GainNode;
  readonly windFilter: BiquadFilterNode;
  readonly swellPreFilter: BiquadFilterNode;
  readonly swellFilter: BiquadFilterNode;
  readonly wakeFilter: BiquadFilterNode;
  readonly wakeAirFilter: BiquadFilterNode;
  readonly luffFilter: BiquadFilterNode;
  readonly rainFilter: BiquadFilterNode;
  readonly windGain: GainNode;
  readonly swellGain: GainNode;
  readonly wakeGain: GainNode;
  readonly luffGain: GainNode;
  readonly rainGain: GainNode;
  readonly masterGain: GainNode;
  readonly sfxGain: GainNode;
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
  } catch (error) {
    console.warn("Web Audio initialization unavailable", error);
    return null;
  }

  const noiseBuffer = createSeamlessNoiseBuffer(context);
  const masterGain = context.createGain();
  masterGain.gain.value = 0;
  masterGain.connect(context.destination);

  const sfxGain = context.createGain();
  sfxGain.gain.value = 0;
  sfxGain.connect(context.destination);

  const activeOneShots = new Set<AudioScheduledSourceNode>();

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

  // Layer 5: squall rain ambience (high-bandpass rain sheen).
  const rainSource = makeSource(LAYER_OFFSETS_SEC[4]);
  const rainFilter = context.createBiquadFilter();
  rainFilter.type = "bandpass";
  rainFilter.frequency.value = 2600;
  rainFilter.Q.value = 0.65;
  const rainGain = context.createGain();
  rainGain.gain.value = 0;
  rainSource.connect(rainFilter).connect(rainGain).connect(masterGain);

  return {
    context,
    noiseBuffer,
    sources: [windSource, swellSource, wakeSource, luffSource, rainSource],
    activeOneShots,
    luffLfo,
    luffLfoDepth,
    luffModGain,
    windFilter,
    swellPreFilter,
    swellFilter,
    wakeFilter,
    wakeAirFilter,
    luffFilter,
    rainFilter,
    windGain,
    swellGain,
    wakeGain,
    luffGain,
    rainGain,
    masterGain,
    sfxGain,
  };
}

function stopActiveOneShots(graph: OceanAudioGraph): void {
  for (const node of graph.activeOneShots) {
    try {
      node.stop();
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
    }
    node.disconnect();
  }
  graph.activeOneShots.clear();
}

/** Synthesizes a one-shot low-frequency hull/buoy/dock impact thud into the live audio graph. */
function triggerCollisionThud(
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
function triggerWinchClick(graph: OceanAudioGraph, trimDeltaRad: number, volume: number): void {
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
function triggerSailSnap(graph: OceanAudioGraph, awsMps: number, volume: number): void {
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
function triggerRaceAirhorn(graph: OceanAudioGraph, volume: number): void {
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
function triggerMarkChime(graph: OceanAudioGraph, volume: number): void {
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

function disposeGraph(graph: OceanAudioGraph) {
  stopActiveOneShots(graph);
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
  graph.rainFilter.disconnect();
  graph.windGain.disconnect();
  graph.swellGain.disconnect();
  graph.wakeGain.disconnect();
  graph.luffGain.disconnect();
  graph.rainGain.disconnect();
  graph.masterGain.disconnect();
  graph.sfxGain.disconnect();
  if (graph.context.state !== "closed") {
    ignoreRejectedAudioOp(graph.context.close());
  }
}

/** Procedural Web Audio ocean soundscape driven by the 60fps telemetry & collision channels. */
export function OceanAudio() {
  const audioEnabled = useAppStore((state) => state.audioEnabled);
  const graphRef = useRef<OceanAudioGraph | null>(null);
  const mixRef = useRef(createSilentOceanAudioMix());
  const mixOptsRef = useRef<{ volume: number; weatherPreset: WeatherPresetId }>({
    volume: 0.75,
    weatherPreset: "golden",
  });
  const lastCollisionRevRef = useRef(collisionChannel.revision);
  const suspendTimerRef = useRef<number | null>(null);
  const sfxTrackerRef = useRef(createSfxTrackerState());
  const sfxOutRef = useRef(createEmptySfxTriggerOutput());
  const sfxInputRef = useRef({
    mode: "",
    simResetVersion: 0,
    courseId: "",
    marks: [] as readonly { readonly anchorX: number; readonly anchorZ: number }[],
    seekGeneration: 0,
    missionStatus: "",
    autoTrim: true,
    mainSailAngleRad: 0,
    jibSailAngleRad: 0,
    frameX: 0,
    frameZ: 0,
    frameTimestampSec: 0,
    apparentWindAngleRad: 0,
    apparentWindSpeedMps: 0,
    deltaSec: 0,
  });

  useEffect(() => {
    if (suspendTimerRef.current !== null) {
      window.clearTimeout(suspendTimerRef.current);
      suspendTimerRef.current = null;
    }

    const syncStatus = (status: AudioStatus) => {
      if (useAppStore.getState().audioStatus !== status) {
        useAppStore.getState().setAudioStatus(status);
      }
    };

    if (!audioEnabled) {
      syncStatus("muted");
      const graph = graphRef.current;
      if (!graph || graph.context.state !== "running") return;
      graph.masterGain.gain.setTargetAtTime(0, graph.context.currentTime, RAMP_TIME_SEC);
      graph.sfxGain.gain.setTargetAtTime(0, graph.context.currentTime, RAMP_TIME_SEC * 0.5);
      suspendTimerRef.current = window.setTimeout(() => {
        suspendTimerRef.current = null;
        if (
          graphRef.current === graph &&
          !useAppStore.getState().audioEnabled &&
          graph.context.state === "running"
        ) {
          stopActiveOneShots(graph);
          ignoreRejectedAudioOp(graph.context.suspend());
        }
      }, SUSPEND_DELAY_MS);
      return;
    }

    if (!graphRef.current) graphRef.current = createGraph();
    const graph = graphRef.current;
    if (!graph) {
      syncStatus("unsupported");
      return;
    }

    const onStateChange = () => {
      const enabled = useAppStore.getState().audioEnabled;
      syncStatus(resolveAudioStatus(enabled, true, graph.context.state, false));
    };
    graph.context.addEventListener("statechange", onStateChange);

    syncStatus(resolveAudioStatus(true, true, graph.context.state, false));
    if (graph.context.state === "suspended") {
      void graph.context.resume().then(
        () => {
          if (graphRef.current !== graph) return;
          if (!useAppStore.getState().audioEnabled) {
            if (graph.context.state === "running") {
              graph.masterGain.gain.setTargetAtTime(0, graph.context.currentTime, RAMP_TIME_SEC);
              ignoreRejectedAudioOp(graph.context.suspend());
            }
            syncStatus("muted");
            return;
          }
          syncStatus(resolveAudioStatus(true, true, graph.context.state, false));
        },
        () => {
          if (graphRef.current === graph && useAppStore.getState().audioEnabled) {
            syncStatus("blocked");
          }
        },
      );
    }

    return () => {
      graph.context.removeEventListener("statechange", onStateChange);
    };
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

  useFrame((_, delta) => {
    const graph = graphRef.current;
    const state = useAppStore.getState();
    const live = telemetryChannel.getLiveFrame();

    // Advance collision & SFX state machine even while muted so unmuting never replays stale triggers.
    const collRev = collisionChannel.revision;
    const hasNewCollision = collRev !== lastCollisionRevRef.current;
    lastCollisionRevRef.current = collRev;

    const sfxIn = sfxInputRef.current;
    sfxIn.mode = state.mode;
    sfxIn.simResetVersion = state.simResetVersion;
    sfxIn.courseId = state.activeCourse.id;
    sfxIn.marks = state.activeCourse.marks;
    sfxIn.seekGeneration = state.playback.seekGeneration;
    sfxIn.missionStatus = state.missionStatus;
    sfxIn.autoTrim = state.controls.autoTrim;
    sfxIn.mainSailAngleRad = state.controls.mainSailAngleRad;
    sfxIn.jibSailAngleRad = state.controls.jibSailAngleRad;
    sfxIn.frameX = live.x;
    sfxIn.frameZ = live.z;
    sfxIn.frameTimestampSec = live.timestampSec;
    sfxIn.apparentWindAngleRad = live.apparentWindAngleRad;
    sfxIn.apparentWindSpeedMps = live.apparentWindSpeedMps;
    sfxIn.deltaSec = delta;

    const triggers = stepSfxTriggers(sfxTrackerRef.current, sfxIn, sfxOutRef.current);

    if (!graph || graph.context.state !== "running") return;

    const active = isOceanAudioActive(
      state.audioEnabled,
      state.mode,
      state.playback,
      state.activeDataset,
      live.timestampSec,
    );

    mixOptsRef.current.volume = state.audioVolume;
    mixOptsRef.current.weatherPreset = state.weatherPreset;

    const mix = computeOceanAudioMix(
      live,
      resolveEffectiveSeaState(state.mode, state.seaState, state.activeDataset),
      active,
      mixRef.current,
      mixOptsRef.current,
    );
    const now = graph.context.currentTime;
    graph.masterGain.gain.setTargetAtTime(mix.masterGain, now, RAMP_TIME_SEC);
    graph.sfxGain.gain.setTargetAtTime(
      active && state.audioVolume > 0 ? 1 : 0,
      now,
      RAMP_TIME_SEC * 0.5,
    );
    graph.windGain.gain.setTargetAtTime(mix.windGain, now, RAMP_TIME_SEC);
    graph.windFilter.frequency.setTargetAtTime(mix.windFreqHz, now, RAMP_TIME_SEC);
    graph.swellGain.gain.setTargetAtTime(mix.swellGain, now, RAMP_TIME_SEC);
    graph.swellFilter.frequency.setTargetAtTime(mix.swellFreqHz, now, RAMP_TIME_SEC);
    graph.wakeGain.gain.setTargetAtTime(mix.wakeGain, now, RAMP_TIME_SEC);
    graph.wakeFilter.frequency.setTargetAtTime(mix.wakeFreqHz, now, RAMP_TIME_SEC);
    graph.luffGain.gain.setTargetAtTime(mix.luffGain, now, RAMP_TIME_SEC);
    graph.luffFilter.frequency.setTargetAtTime(mix.luffFreqHz, now, RAMP_TIME_SEC);
    graph.luffLfo.frequency.setTargetAtTime(mix.luffRateHz, now, RAMP_TIME_SEC);
    graph.rainGain.gain.setTargetAtTime(mix.rainGain, now, RAMP_TIME_SEC);
    graph.rainFilter.frequency.setTargetAtTime(mix.rainFreqHz, now, RAMP_TIME_SEC);

    if (active && state.audioVolume > 0) {
      if (triggers.airhorn) {
        triggerRaceAirhorn(graph, state.audioVolume);
      }
      if (triggers.winchDeltaRad > 0) {
        triggerWinchClick(graph, triggers.winchDeltaRad, state.audioVolume);
      }
      if (triggers.sailSnapAwsMps > 0) {
        triggerSailSnap(graph, triggers.sailSnapAwsMps, state.audioVolume);
      }
      if (triggers.markChime) {
        triggerMarkChime(graph, state.audioVolume);
      }
      if (hasNewCollision) {
        const latest = collisionChannel.getLatest();
        if (latest) {
          triggerCollisionThud(graph, latest.kind, latest.impactSpeedMps, state.audioVolume);
        }
      }
    }
  });

  return null;
}
