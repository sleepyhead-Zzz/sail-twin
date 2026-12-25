const NOISE_DURATION_SEC = 4;
const LOOP_CROSSFADE_SEC = 0.08;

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
export function createSeamlessNoiseBuffer(context: AudioContext): AudioBuffer {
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
