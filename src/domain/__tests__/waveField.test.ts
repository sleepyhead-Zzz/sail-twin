import { describe, expect, it } from "vitest";
import { DEFAULT_SEA_STATE } from "@/contracts";
import { createWaveFieldSampler, getWaveUniformComponents, WAVE_SPECTRUM_WEIGHTS } from "../index";

describe("wave field", () => {
  it.each([0, -1])("is flat for height %s", (waveHeightM) => {
    const sea = { ...DEFAULT_SEA_STATE, waveHeightM };
    expect(createWaveFieldSampler().sample(1e5, 1e5, 60, sea)).toStrictEqual({
      elevationM: 0,
      slopeX: 0,
      slopeZ: 0,
      normal: { x: 0, y: 1, z: 0 },
    });
    expect(getWaveUniformComponents(sea).map((c) => c.amplitudeM)).toEqual([0, 0, 0, 0]);
  });

  it("sends four distinct, normalized travelling waves away from the incoming bearing", () => {
    const sea = { waveHeightM: 1.2, wavePeriodSec: 5, waveDirRad: Math.PI / 2 };
    const components = getWaveUniformComponents(sea);
    expect(WAVE_SPECTRUM_WEIGHTS).toHaveLength(4);
    expect(components).toHaveLength(4);
    for (const key of ["amplitudeM", "waveNumber", "phaseOffset", "dirZ"] as const) {
      expect(new Set(components.map((c) => c[key])).size).toBe(4);
    }
    expect(components[0]!.angularFreq).toBeCloseTo((2 * Math.PI) / sea.wavePeriodSec, 12);
    for (const c of components) {
      expect(Object.values(c).every(Number.isFinite)).toBe(true);
      expect(Math.hypot(c.dirX, c.dirZ)).toBeCloseTo(1, 12);
      expect(c.dirX).toBeLessThan(0);
      expect(c.waveNumber).toBeGreaterThan(0);
      expect(c.angularFreq).toBeGreaterThan(0);
    }
  });

  it("matches shader sine phases at large coordinates throughout a minute", () => {
    const sampler = createWaveFieldSampler();
    const components = getWaveUniformComponents(DEFAULT_SEA_STATE);
    for (let t = 0; t <= 60; t++) {
      const x = 1e5 + t,
        z = 1e5 - 2 * t;
      const sample = sampler.sample(x, z, t, DEFAULT_SEA_STATE);
      const expected = components.reduce(
        (sum, c) =>
          sum +
          c.amplitudeM *
            Math.sin(c.waveNumber * (x * c.dirX + z * c.dirZ) - c.angularFreq * t + c.phaseOffset),
        0,
      );
      expect(sample.elevationM).toBeCloseTo(expected, 10);
      expect(sample).toStrictEqual(sampler.sample(x, z, t, DEFAULT_SEA_STATE));
    }
  });

  it("returns spatial derivatives and the upward unit normal when sea state changes", () => {
    const sampler = createWaveFieldSampler();
    for (const sea of [DEFAULT_SEA_STATE, { waveHeightM: 2, waveDirRad: 0, wavePeriodSec: 4 }]) {
      const height = (x: number, z: number) => sampler.sample(x, z, 3, sea).elevationM;
      const h = 1e-4;
      const { slopeX, slopeZ, normal } = sampler.sample(2, -5, 3, sea);
      expect(height(2, -5)).toBe(createWaveFieldSampler().sample(2, -5, 3, sea).elevationM);
      expect(slopeX).toBeCloseTo((height(2 + h, -5) - height(2 - h, -5)) / (2 * h), 8);
      expect(slopeZ).toBeCloseTo((height(2, -5 + h) - height(2, -5 - h)) / (2 * h), 8);
      expect(Math.hypot(normal.x, normal.y, normal.z)).toBeCloseTo(1, 12);
      expect(normal.y).toBeGreaterThan(0);
      expect(normal.x + slopeX * normal.y).toBeCloseTo(0, 12);
      expect(normal.z + slopeZ * normal.y).toBeCloseTo(0, 12);
    }
  });

  it("writes the same sample in place and clears a stale target on flat water", () => {
    const sampler = createWaveFieldSampler();
    const target = { elevationM: 9, slopeX: 9, slopeZ: 9 };
    sampler.sampleInto(target, 12.5, -40, 7.25, DEFAULT_SEA_STATE);
    const { elevationM, slopeX, slopeZ } = createWaveFieldSampler().sample(
      12.5,
      -40,
      7.25,
      DEFAULT_SEA_STATE,
    );
    expect(target).toEqual({ elevationM, slopeX, slopeZ });
    expect(Math.abs(elevationM)).toBeGreaterThan(0);

    sampler.sampleInto(target, 12.5, -40, 7.25, { ...DEFAULT_SEA_STATE, waveHeightM: 0 });
    expect(target).toEqual({ elevationM: 0, slopeX: 0, slopeZ: 0 });
  });
});
