import { describe, expect, it } from "vitest";
import { DEFAULT_SEA_STATE } from "@/contracts";
import { createWaveFieldSampler } from "@/domain";
import { createWaveUniforms } from "../ocean/waveUniforms";

/** JS transcription of waveElevation() in WAVE_GLSL, before the edge fade. */
function shaderElevation(waves: ReturnType<typeof createWaveUniforms>, x: number, z: number) {
  const { uWaves, uWavePhase, uWaveCenter } = waves.uniforms;
  const localX = x - uWaveCenter.value.x;
  const localZ = z - uWaveCenter.value.y;
  return uWaves.value.reduce(
    (sum, w, i) =>
      sum + w.x * Math.sin(w.w * (localX * w.y + localZ * w.z) + uWavePhase.value.getComponent(i)),
    0,
  );
}

describe("ocean uniforms", () => {
  it("reproduces the domain wave height around a moving centre", () => {
    const waves = createWaveUniforms();
    const sampler = createWaveFieldSampler();
    for (const [x, z, t] of [
      [0, 0, 0],
      [37.3, -81.9, 12.4],
      [-4021.7, 9000.2, 3600],
      [1e5, 1e5, 60],
    ] as const) {
      waves.update(x, z, t, DEFAULT_SEA_STATE);
      for (const [dx, dz] of [
        [0, 0],
        [23, -41],
        [-90, 77],
      ] as const) {
        const expected = sampler.sample(x + dx, z + dz, t, DEFAULT_SEA_STATE).elevationM;
        expect(shaderElevation(waves, x + dx, z + dz)).toBeCloseTo(expected, 8);
      }
    }
  });

  it("snaps the mesh centre to whole grid cells", () => {
    const waves = createWaveUniforms();
    waves.update(10.9, -3.2, 0, DEFAULT_SEA_STATE);
    expect(waves.uniforms.uWaveCenter.value.toArray()).toEqual([10, -4]);
  });
});
