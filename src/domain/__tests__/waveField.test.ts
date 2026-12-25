import { describe, expect, it } from "vitest";
import { DEFAULT_SEA_STATE, SEA_STATE_PRESETS, type SeaStateParams } from "@/contracts";
import {
  MAX_WAVE_STEEPNESS,
  WAVE_SPECTRUM_WEIGHTS,
  createWaveFieldSampler,
  deriveSeaStateFromWind,
  getWaveUniformComponents,
  type WaveSlopeTarget,
} from "../index";

function forwardGerstner(x0: number, z0: number, timeSec: number, seaState: SeaStateParams) {
  const components = getWaveUniformComponents(seaState);
  let dx = 0;
  let dz = 0;
  let y = 0;
  let jxx = 1;
  let jxz = 0;
  let jzz = 1;
  let ovX = 0;
  let ovY = 0;
  let ovZ = 0;
  for (const c of components) {
    const theta =
      c.waveNumber * (x0 * c.dirX + z0 * c.dirZ) - c.angularFreq * timeSec + c.phaseOffset;
    const sn = Math.sin(theta);
    const cs = Math.cos(theta);
    dx += c.horizAmpM * c.dirX * cs;
    dz += c.horizAmpM * c.dirZ * cs;
    y += c.amplitudeM * sn;
    const kbs = c.waveNumber * c.horizAmpM * sn;
    jxx -= kbs * c.dirX * c.dirX;
    jxz -= kbs * c.dirX * c.dirZ;
    jzz -= kbs * c.dirZ * c.dirZ;
    ovX += c.angularFreq * c.horizAmpM * c.dirX * sn;
    ovZ += c.angularFreq * c.horizAmpM * c.dirZ * sn;
    ovY -= c.angularFreq * c.amplitudeM * cs;
  }
  const detJ = jxx * jzz - jxz * jxz;
  return {
    x: x0 + dx,
    z: z0 + dz,
    elevationM: y,
    detJ,
    crestFactor: Math.min(1, Math.max(0, 1 - detJ)),
    orbitalVelocity: { x: ovX, y: ovY, z: ovZ },
  };
}

describe("wave field", () => {
  it.each([0, -1])("is flat for height %s", (waveHeightM) => {
    const sea = { ...DEFAULT_SEA_STATE, waveHeightM };
    expect(createWaveFieldSampler().sample(1e5, 1e5, 60, sea)).toStrictEqual({
      elevationM: 0,
      slopeX: 0,
      slopeZ: 0,
      normal: { x: 0, y: 1, z: 0 },
      orbitalVelocity: { x: 0, y: 0, z: 0 },
      crestFactor: 0,
    });
    const components = getWaveUniformComponents(sea);
    expect(components).toHaveLength(8);
    expect(components.map((c) => c.amplitudeM)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(components.map((c) => c.horizAmpM)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it("sends eight distinct, normalized Gerstner waves away from the incoming bearing", () => {
    const sea = { waveHeightM: 1.25, wavePeriodSec: 5.8, waveDirRad: Math.PI / 2 };
    const components = getWaveUniformComponents(sea);
    expect(WAVE_SPECTRUM_WEIGHTS).toHaveLength(8);
    expect(WAVE_SPECTRUM_WEIGHTS.reduce((sum, w) => sum + w.weight, 0)).toBeCloseTo(1, 12);
    for (const w of WAVE_SPECTRUM_WEIGHTS) {
      expect(Math.abs(w.dirOffsetRad)).toBeLessThanOrEqual(0.72);
    }
    expect(components).toHaveLength(8);
    for (const key of ["amplitudeM", "waveNumber", "phaseOffset", "dirZ"] as const) {
      expect(new Set(components.map((c) => c[key])).size).toBe(8);
    }
    expect(components[0]!.angularFreq).toBeCloseTo((2 * Math.PI) / sea.wavePeriodSec, 12);
    for (const c of components) {
      expect(Object.values(c).every(Number.isFinite)).toBe(true);
      expect(Math.hypot(c.dirX, c.dirZ)).toBeCloseTo(1, 12);
      expect(c.dirX).toBeLessThan(0);
      expect(c.waveNumber).toBeGreaterThan(0);
      expect(c.angularFreq).toBeGreaterThan(0);
      expect(c.horizAmpM).toBeGreaterThan(0);
    }
  });

  it("caps total steepness so the 2D Gerstner Jacobian stays strictly positive even in extreme seas", () => {
    const extremeSeas: readonly SeaStateParams[] = [
      { waveHeightM: 3.5, wavePeriodSec: 3.5, waveDirRad: 0.7 },
      { waveHeightM: 8.0, wavePeriodSec: 2.5, waveDirRad: 2.1 },
      {
        waveHeightM: SEA_STATE_PRESETS.storm.waveHeightM,
        wavePeriodSec: SEA_STATE_PRESETS.storm.wavePeriodSec,
        waveDirRad: Math.PI / 4,
      },
    ];
    const sampler = createWaveFieldSampler();
    for (const sea of extremeSeas) {
      const components = getWaveUniformComponents(sea);
      const totalSteepness = components.reduce((sum, c) => sum + c.waveNumber * c.horizAmpM, 0);
      expect(totalSteepness).toBeLessThanOrEqual(MAX_WAVE_STEEPNESS + 1e-12);
      for (let i = 0; i < 40; i++) {
        const x0 = i * 1.7 - 20;
        const z0 = i * 2.3 - 30;
        const fwd = forwardGerstner(x0, z0, i * 0.4, sea);
        expect(fwd.detJ).toBeGreaterThan(0.14);
        const s = sampler.sample(fwd.x, fwd.z, i * 0.4, sea);
        expect(Number.isFinite(s.elevationM)).toBe(true);
        expect(Number.isFinite(s.slopeX)).toBe(true);
        expect(Number.isFinite(s.slopeZ)).toBe(true);
        expect(s.crestFactor).toBeGreaterThanOrEqual(0);
        expect(s.crestFactor).toBeLessThan(1);
      }
    }
  });

  it("inverts forward Gerstner displacement accurately near and far from the origin", () => {
    const sampler = createWaveFieldSampler();
    const seas: readonly SeaStateParams[] = [
      DEFAULT_SEA_STATE,
      { waveHeightM: 3.3, wavePeriodSec: 7.6, waveDirRad: 1.2 },
      { waveHeightM: 3.5, wavePeriodSec: 3.5, waveDirRad: 0.7 },
    ];
    for (const sea of seas) {
      for (let t = 0; t <= 60; t += 3) {
        for (const [x0, z0] of [
          [t * 1.3 - 10, -t * 0.9 + 5],
          [1e5 + t, 1e5 - 2 * t],
        ] as const) {
          const fwd = forwardGerstner(x0, z0, t, sea);
          const sample = sampler.sample(fwd.x, fwd.z, t, sea);
          expect(Math.abs(sample.elevationM - fwd.elevationM)).toBeLessThan(1e-7);
          expect(Math.abs(sample.orbitalVelocity.x - fwd.orbitalVelocity.x)).toBeLessThan(1e-6);
          expect(Math.abs(sample.orbitalVelocity.y - fwd.orbitalVelocity.y)).toBeLessThan(1e-6);
          expect(Math.abs(sample.orbitalVelocity.z - fwd.orbitalVelocity.z)).toBeLessThan(1e-6);
          expect(Math.abs(sample.crestFactor - fwd.crestFactor)).toBeLessThan(1e-6);
          expect(sample).toStrictEqual(sampler.sample(fwd.x, fwd.z, t, sea));
        }
      }
    }
  });

  it("returns exact world spatial derivatives and upward unit normal when sea state changes", () => {
    const sampler = createWaveFieldSampler();
    for (const sea of [
      DEFAULT_SEA_STATE,
      { waveHeightM: 2.3, waveDirRad: 0, wavePeriodSec: 6.8 },
      { waveHeightM: 3.5, waveDirRad: 1.1, wavePeriodSec: 3.5 },
    ]) {
      const height = (x: number, z: number) => sampler.sample(x, z, 3, sea).elevationM;
      const h = 1e-4;
      const { slopeX, slopeZ, normal } = sampler.sample(2, -5, 3, sea);
      expect(height(2, -5)).toBe(createWaveFieldSampler().sample(2, -5, 3, sea).elevationM);
      expect(slopeX).toBeCloseTo((height(2 + h, -5) - height(2 - h, -5)) / (2 * h), 6);
      expect(slopeZ).toBeCloseTo((height(2, -5 + h) - height(2, -5 - h)) / (2 * h), 6);
      expect(Math.hypot(normal.x, normal.y, normal.z)).toBeCloseTo(1, 12);
      expect(normal.y).toBeGreaterThan(0);
      expect(normal.x + slopeX * normal.y).toBeCloseTo(0, 12);
      expect(normal.z + slopeZ * normal.y).toBeCloseTo(0, 12);
    }
  });

  it("produces forward orbital velocity and crest compression at crests, reverse velocity at troughs", () => {
    // Waves from north (waveDirRad = 0) propagate south (+Z).
    const sea: SeaStateParams = { waveHeightM: 2.0, wavePeriodSec: 6.0, waveDirRad: 0 };
    const sampler = createWaveFieldSampler();
    let maxElev = -Infinity;
    let minElev = Infinity;
    let crestSample = sampler.sample(0, 0, 0, sea);
    let troughSample = crestSample;
    for (let z = -35; z <= 35; z += 0.5) {
      const s = sampler.sample(0, z, 0, sea);
      if (s.elevationM > maxElev) {
        maxElev = s.elevationM;
        crestSample = s;
      }
      if (s.elevationM < minElev) {
        minElev = s.elevationM;
        troughSample = s;
      }
    }
    expect(crestSample.elevationM).toBeGreaterThan(0.5);
    expect(crestSample.orbitalVelocity.z).toBeGreaterThan(0.3);
    expect(crestSample.crestFactor).toBeGreaterThan(0.05);
    expect(troughSample.elevationM).toBeLessThan(-0.5);
    expect(troughSample.orbitalVelocity.z).toBeLessThan(-0.3);
    expect(troughSample.crestFactor).toBe(0);
  });

  it("writes the same sample in place with optional fields and clears stale targets on flat water", () => {
    const sampler = createWaveFieldSampler();
    const minimalTarget = { elevationM: 9, slopeX: 9, slopeZ: 9 };
    sampler.sampleInto(minimalTarget, 12.5, -40, 7.25, DEFAULT_SEA_STATE);
    const full = createWaveFieldSampler().sample(12.5, -40, 7.25, DEFAULT_SEA_STATE);
    expect(minimalTarget).toEqual({
      elevationM: full.elevationM,
      slopeX: full.slopeX,
      slopeZ: full.slopeZ,
    });
    expect("crestFactor" in minimalTarget).toBe(false);
    expect(Math.abs(full.elevationM)).toBeGreaterThan(0);

    sampler.sampleInto(minimalTarget, 12.5, -40, 7.25, { ...DEFAULT_SEA_STATE, waveHeightM: 0 });
    expect(minimalTarget).toEqual({ elevationM: 0, slopeX: 0, slopeZ: 0 });

    const ov = { x: 9, y: 9, z: 9 };
    const extendedTarget: WaveSlopeTarget = {
      elevationM: 9,
      slopeX: 9,
      slopeZ: 9,
      orbitalVelocity: ov,
      crestFactor: 0.9,
    };
    sampler.sampleInto(extendedTarget, 12.5, -40, 7.25, DEFAULT_SEA_STATE);
    expect(extendedTarget.orbitalVelocity).toBe(ov);
    expect(extendedTarget).toEqual({
      elevationM: full.elevationM,
      slopeX: full.slopeX,
      slopeZ: full.slopeZ,
      orbitalVelocity: full.orbitalVelocity,
      crestFactor: full.crestFactor,
    });
    sampler.sampleInto(extendedTarget, 12.5, -40, 7.25, { ...DEFAULT_SEA_STATE, waveHeightM: 0 });
    expect(extendedTarget).toEqual({
      elevationM: 0,
      slopeX: 0,
      slopeZ: 0,
      orbitalVelocity: { x: 0, y: 0, z: 0 },
      crestFactor: 0,
    });
  });

  it("derives smooth, monotonic, bounded sea state from wind parameters", () => {
    const zero = deriveSeaStateFromWind({ trueWindSpeedMps: 0, trueWindDirRad: Math.PI / 4 });
    const moderate = deriveSeaStateFromWind({ trueWindSpeedMps: 6, trueWindDirRad: Math.PI / 4 });
    const gale = deriveSeaStateFromWind({ trueWindSpeedMps: 25, trueWindDirRad: 1.5 });
    const over = deriveSeaStateFromWind({ trueWindSpeedMps: 40, trueWindDirRad: -Math.PI / 2 });

    expect(zero.waveHeightM).toBeCloseTo(0.15, 6);
    expect(zero.wavePeriodSec).toBeCloseTo(3.8, 6);
    expect(zero.waveDirRad).toBeCloseTo(Math.PI / 4, 12);

    expect(moderate.waveHeightM).toBeCloseTo(1.25, 1);
    expect(moderate.wavePeriodSec).toBeCloseTo(5.8, 1);
    expect(moderate.waveDirRad).toBeCloseTo(Math.PI / 4, 12);

    expect(gale.waveHeightM).toBeCloseTo(3.5, 6);
    expect(gale.wavePeriodSec).toBeCloseTo(8.2, 6);
    expect(gale.waveDirRad).toBeCloseTo(1.5, 12);

    expect(over.waveHeightM).toBeCloseTo(3.5, 6);
    expect(over.wavePeriodSec).toBeCloseTo(8.2, 6);
    expect(over.waveDirRad).toBeCloseTo((3 * Math.PI) / 2, 12);

    let prev = deriveSeaStateFromWind({ trueWindSpeedMps: 0, trueWindDirRad: 0 });
    for (let speed = 1; speed <= 25; speed++) {
      const next = deriveSeaStateFromWind({ trueWindSpeedMps: speed, trueWindDirRad: 0 });
      expect(next.waveHeightM).toBeGreaterThan(prev.waveHeightM);
      expect(next.wavePeriodSec).toBeGreaterThan(prev.wavePeriodSec);
      prev = next;
    }
  });
});
