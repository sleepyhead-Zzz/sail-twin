import { Vector2, Vector4 } from "three";
import type { SeaStateParams } from "@/contracts";
import { getWaveUniformComponents, normalizeAnglePi, type WaveUniformComponent } from "@/domain";

export const OCEAN_CELL_M = 2;
export const OCEAN_HALF_SIZE_M = 160;

/**
 * Uniforms for the domain wave field, relative to a moving mesh centre.
 *
 * Phases at the centre are evaluated in doubles and wrapped, so the shader only sees small local
 * coordinates and keeps its precision far from the world origin.
 */
export function createWaveUniforms() {
  const uniforms = {
    /** Per component: amplitude, direction x, direction z, wave number. */
    uWaves: { value: [new Vector4(), new Vector4(), new Vector4(), new Vector4()] },
    uWavePhase: { value: new Vector4() },
    uWaveCenter: { value: new Vector2() },
    uWaveTotalAmplitude: { value: 0 },
    uTime: { value: 0 },
  };
  let seaState: SeaStateParams | undefined;
  let components: readonly WaveUniformComponent[] = [];

  return {
    uniforms,
    /** Allocation-free unless seaState changes identity. */
    update(x: number, z: number, timeSec: number, nextSeaState: SeaStateParams): void {
      if (seaState !== nextSeaState) {
        seaState = nextSeaState;
        components = getWaveUniformComponents(nextSeaState);
        let total = 0;
        for (let i = 0; i < components.length; i++) {
          const c = components[i]!;
          uniforms.uWaves.value[i]!.set(c.amplitudeM, c.dirX, c.dirZ, c.waveNumber);
          total += c.amplitudeM;
        }
        uniforms.uWaveTotalAmplitude.value = total;
      }
      const centerX = Math.round(x / OCEAN_CELL_M) * OCEAN_CELL_M;
      const centerZ = Math.round(z / OCEAN_CELL_M) * OCEAN_CELL_M;
      uniforms.uWaveCenter.value.set(centerX, centerZ);
      uniforms.uTime.value = timeSec;
      for (let i = 0; i < components.length; i++) {
        const c = components[i]!;
        const spatial = c.waveNumber * (centerX * c.dirX + centerZ * c.dirZ);
        uniforms.uWavePhase.value.setComponent(
          i,
          normalizeAnglePi(
            normalizeAnglePi(spatial) - normalizeAnglePi(c.angularFreq * timeSec) + c.phaseOffset,
          ),
        );
      }
    },
  };
}

/** One sea: the surface updates these and every water-hugging material reads them. */
export const oceanWaves = createWaveUniforms();

/** Mirrors src/domain/waves.ts, with displacement easing to flat water before the mesh edge. */
export const WAVE_GLSL = /* glsl */ `
uniform vec4 uWaves[4];
uniform vec4 uWavePhase;
uniform vec2 uWaveCenter;

float waveFade(vec2 local) {
  return 1.0 - smoothstep(110.0, 154.0, max(abs(local.x), abs(local.y)));
}

float waveElevation(vec2 local) {
  float elevation = 0.0;
  for (int i = 0; i < 4; i++) {
    vec4 w = uWaves[i];
    elevation += w.x * sin(w.w * dot(local, w.yz) + uWavePhase[i]);
  }
  return elevation * waveFade(local);
}

vec2 waveSlope(vec2 local) {
  vec2 slope = vec2(0.0);
  for (int i = 0; i < 4; i++) {
    vec4 w = uWaves[i];
    slope += w.x * w.w * cos(w.w * dot(local, w.yz) + uWavePhase[i]) * w.yz;
  }
  return slope;
}
`;
