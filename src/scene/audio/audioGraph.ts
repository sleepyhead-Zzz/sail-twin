import { createSeamlessNoiseBuffer } from "./noiseDsp";

const LAYER_OFFSETS_SEC = [0, 1.07, 2.19, 3.13, 0.53] as const;

type AudioContextCtor = new () => AudioContext;

export interface OceanAudioGraph {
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
export function ignoreRejectedAudioOp(promise: Promise<void>): void {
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

export function stopActiveOneShots(graph: OceanAudioGraph): void {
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

export function createAudioGraph(): OceanAudioGraph | null {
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

export function disposeAudioGraph(graph: OceanAudioGraph): void {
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
