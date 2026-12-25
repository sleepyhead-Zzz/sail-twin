import { Vector2, Vector4 } from "three";
import {
  DEFAULT_SEA_STATE,
  getDatasetSeaState,
  type AppMode,
  type SeaStateParams,
  type TelemetryDataset,
} from "@/contracts";
import {
  WAVE_SPECTRUM_WEIGHTS,
  getWaveUniformComponents,
  normalizeAnglePi,
  type WaveUniformComponent,
} from "@/domain";

export const OCEAN_CELL_M = 2;
export const OCEAN_HALF_SIZE_M = 224;
export const WAVE_COMPONENT_COUNT = WAVE_SPECTRUM_WEIGHTS.length;

/**
 * Uniforms for the 8-component domain Gerstner wave field, relative to a moving mesh centre.
 *
 * Phases at the centre are evaluated in doubles and wrapped, so the shader only sees small local
 * coordinates and keeps its precision far from the world origin.
 */
export function createWaveUniforms() {
  const uniforms = {
    /** Per component: amplitudeM, dirX, dirZ, waveNumber. */
    uWaves: { value: Array.from({ length: WAVE_COMPONENT_COUNT }, () => new Vector4()) },
    /** Per component: horizAmpM, phaseAtCenter, angularFreq, 0. */
    uWaveGerstner: { value: Array.from({ length: WAVE_COMPONENT_COUNT }, () => new Vector4()) },
    uWaveCenter: { value: new Vector2() },
    uWaveTotalAmplitude: { value: 0 },
    uSeaEnergy: { value: 0 },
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
        let totalSteepness = 0;
        for (let i = 0; i < components.length; i++) {
          const c = components[i]!;
          uniforms.uWaves.value[i]!.set(c.amplitudeM, c.dirX, c.dirZ, c.waveNumber);
          uniforms.uWaveGerstner.value[i]!.set(c.horizAmpM, 0, c.angularFreq, 0);
          total += c.amplitudeM;
          totalSteepness += c.waveNumber * c.horizAmpM;
        }
        uniforms.uWaveTotalAmplitude.value = total;
        uniforms.uSeaEnergy.value =
          nextSeaState.waveHeightM <= 0
            ? 0
            : Math.min(1, 0.65 * (nextSeaState.waveHeightM / 3) + 0.35 * (totalSteepness / 0.45));
      }
      const centerX = Math.round(x / OCEAN_CELL_M) * OCEAN_CELL_M;
      const centerZ = Math.round(z / OCEAN_CELL_M) * OCEAN_CELL_M;
      uniforms.uWaveCenter.value.set(centerX, centerZ);
      uniforms.uTime.value = timeSec;
      for (let i = 0; i < components.length; i++) {
        const c = components[i]!;
        const spatial = c.waveNumber * (centerX * c.dirX + centerZ * c.dirZ);
        uniforms.uWaveGerstner.value[i]!.y = normalizeAnglePi(
          normalizeAnglePi(spatial) - normalizeAnglePi(c.angularFreq * timeSec) + c.phaseOffset,
        );
      }
    },
  };
}

/** One sea: the surface updates these and every water-hugging material reads them. */
export const oceanWaves = createWaveUniforms();

/**
 * In replay mode, prefer the active dataset's recorded sea state, falling back to
 * `DEFAULT_SEA_STATE` for built-in tracks (matching TelemetryHud) or store seaState otherwise.
 */
export function resolveEffectiveSeaState(
  mode: AppMode,
  simSeaState: SeaStateParams,
  activeDataset: TelemetryDataset | null,
): SeaStateParams {
  if (mode === "replay") {
    return (
      getDatasetSeaState(activeDataset) ??
      (activeDataset?.meta.source === "builtin" ? DEFAULT_SEA_STATE : simSeaState)
    );
  }
  return simSeaState;
}

/** Mirrors src/domain/waves.ts (8-component Gerstner), easing to flat water before the mesh edge. */
export const WAVE_GLSL = /* glsl */ `
uniform vec4 uWaves[${WAVE_COMPONENT_COUNT}];
uniform vec4 uWaveGerstner[${WAVE_COMPONENT_COUNT}];
uniform vec2 uWaveCenter;

float waveFade(vec2 local) {
  return 1.0 - smoothstep(145.0, 212.0, max(abs(local.x), abs(local.y)));
}

void gerstnerSurface(vec2 local, out vec3 disp, out vec3 normal, out float fold) {
  float fade = waveFade(local);
  if (fade <= 0.0) {
    disp = vec3(0.0);
    normal = vec3(0.0, 1.0, 0.0);
    fold = 0.0;
    return;
  }
  vec3 rawDisp = vec3(0.0);
  float dxx = 0.0;
  float dxz = 0.0;
  float dzz = 0.0;
  float gyx = 0.0;
  float gyz = 0.0;
  for (int i = 0; i < ${WAVE_COMPONENT_COUNT}; i++) {
    vec4 w = uWaves[i];
    vec4 g = uWaveGerstner[i];
    float theta = w.w * dot(local, w.yz) + g.y;
    float sn = sin(theta);
    float cs = cos(theta);
    float bCos = g.x * cs;
    rawDisp.x += bCos * w.y;
    rawDisp.y += w.x * sn;
    rawDisp.z += bCos * w.z;
    float kbSin = w.w * g.x * sn;
    dxx -= kbSin * w.y * w.y;
    dxz -= kbSin * w.y * w.z;
    dzz -= kbSin * w.z * w.z;
    float kaCos = w.w * w.x * cs;
    gyx += kaCos * w.y;
    gyz += kaCos * w.z;
  }
  disp = rawDisp * fade;
  float jxx = 1.0 + dxx * fade;
  float jxz = dxz * fade;
  float jzz = 1.0 + dzz * fade;
  vec3 tx = vec3(jxx, gyx * fade, jxz);
  vec3 tz = vec3(jxz, gyz * fade, jzz);
  normal = normalize(cross(tz, tx));
  float detJ = jxx * jzz - jxz * jxz;
  fold = clamp(1.0 - detJ, 0.0, 1.0);
}

vec2 gerstnerDispXZ(vec2 p0) {
  float fade = waveFade(p0);
  if (fade <= 0.0) return vec2(0.0);
  vec2 disp = vec2(0.0);
  for (int i = 0; i < ${WAVE_COMPONENT_COUNT}; i++) {
    vec4 w = uWaves[i];
    vec4 g = uWaveGerstner[i];
    float theta = w.w * dot(p0, w.yz) + g.y;
    disp += (g.x * cos(theta)) * w.yz;
  }
  return disp * fade;
}

float waveElevationAtWorld(vec2 localXZ) {
  if (max(abs(localXZ.x), abs(localXZ.y)) >= 216.0) return 0.0;
  vec2 p0 = localXZ - gerstnerDispXZ(localXZ);
  p0 = localXZ - gerstnerDispXZ(p0);
  float fade = waveFade(p0);
  if (fade <= 0.0) return 0.0;
  float elevation = 0.0;
  for (int i = 0; i < ${WAVE_COMPONENT_COUNT}; i++) {
    vec4 w = uWaves[i];
    vec4 g = uWaveGerstner[i];
    float theta = w.w * dot(p0, w.yz) + g.y;
    elevation += w.x * sin(theta);
  }
  return elevation * fade;
}

float waveElevation(vec2 localXZ) {
  return waveElevationAtWorld(localXZ);
}
`;
