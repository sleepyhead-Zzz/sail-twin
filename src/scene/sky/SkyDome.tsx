import { useFrame } from "@react-three/fiber";
import { BackSide, ShaderMaterial } from "three";
import type { WeatherPresetId } from "@/contracts";
import { useAppStore } from "@/store";
import { useDisposable } from "../useDisposable";
import { SKY_GLSL, atmosphereUniforms, createAtmosphereUniforms } from "./atmosphere";

const STAR_TIME_WRAP_SEC = Math.PI * 2000;

const VERTEX = /* glsl */ `
varying vec3 vDirection;
void main() {
  vDirection = position;
  // Ignore camera translation and sit just inside the far plane.
  vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = vec4(clip.xy, clip.w * 0.999999, clip.w);
}
`;

export const SKY_FRAGMENT_GLSL = /* glsl */ `
uniform float uTime;
varying vec3 vDirection;
${SKY_GLSL}

float starHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 starHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

// Smooth anti-aliased circular stars in conformal stereographic sky coordinates (zero pole stretch or blocky voxels).
vec3 evalStarLayer(vec2 skyUv, float density, float threshold, float maxRadius, float timeSec) {
  vec2 gridPos = skyUv * density;
  vec2 cellId = floor(gridPos);
  vec2 local = fract(gridPos) - 0.5;
  float presence = starHash12(cellId + vec2(13.7, 29.3));
  if (presence < threshold) return vec3(0.0);

  vec2 jitter = (starHash22(cellId + vec2(4.1, 17.9)) - 0.5) * 0.60;
  float dist = length(local - jitter);
  float sizeSeed = starHash12(cellId + vec2(51.2, 7.8));
  float brightnessSeed = (presence - threshold) / max(1.0 - threshold, 1e-4);

  // Keep stars circular and sub-pixel anti-aliased across resolutions and FOVs.
  float aa = max(length(fwidth(gridPos)) * 0.65, 0.012);
  float radius = mix(maxRadius * 0.36, maxRadius, sizeSeed * sizeSeed);
  float core = 1.0 - smoothstep(radius * 0.22, radius + aa, dist);
  float haloMask = 1.0 - smoothstep(radius * 1.1, min(0.19, radius * 3.4 + aa), dist);
  float halo = exp(-dist * dist / max(radius * radius * 2.4, 1e-4)) * haloMask * 0.34;

  float twinklePhase = starHash12(cellId + vec2(71.3, 11.4)) * 6.2831853;
  float twinkleFreq = mix(1.2, 3.0, starHash12(cellId + vec2(97.1, 41.7)));
  float twinkle = 0.80 + 0.20 * sin(timeSec * twinkleFreq + twinklePhase);

  vec3 tint = mix(vec3(1.0, 0.91, 0.80), vec3(0.75, 0.88, 1.0), starHash12(cellId + vec2(3.7, 63.1)));
  float intensity = mix(0.35, 1.35, brightnessSeed * brightnessSeed) * twinkle;
  return tint * (core + halo) * intensity;
}

void main() {
  vec3 dir = normalize(vDirection);
  vec3 color = skyRadiance(dir);
  color += SUN_TINT * uSunDiscIntensity * smoothstep(0.99975, 0.99995, dot(dir, SUN_DIR));

  // Crisp photographic circular starfield above the horizon in dusk/night mode.
  if (uNightMix > 0.45 && dir.y > 0.04) {
    // Conformal stereographic projection of the upper hemisphere keeps every star round everywhere.
    vec2 skyUv = dir.xz / (1.0 + dir.y);
    float horizonFade = smoothstep(0.04, 0.28, dir.y);
    float visibility = clamp((uNightMix - 0.45) / 0.47, 0.0, 1.0) * horizonFade * (1.0 - uOvercast);
    vec3 stars =
      evalStarLayer(skyUv, 82.0, 0.945, 0.056, uTime) +
      evalStarLayer(skyUv + vec2(0.37, 0.61), 165.0, 0.955, 0.042, uTime * 0.85) * 0.62;
    color += stars * visibility * 1.15;
  }

  // Only the image-based light sees this far below the horizon.
  color = mix(color, uSeaColor, smoothstep(0.08, 0.35, -dir.y));
  gl_FragColor = vec4(color, 1.0);
}
`;

function createSkyAssets(staticPreset?: WeatherPresetId) {
  const uniforms = staticPreset
    ? createAtmosphereUniforms(staticPreset).uniforms
    : atmosphereUniforms.uniforms;
  const uTime = { value: 0 };
  const material = new ShaderMaterial({
    uniforms: { ...uniforms, uTime },
    vertexShader: VERTEX,
    fragmentShader: SKY_FRAGMENT_GLSL,
    side: BackSide,
    depthWrite: false,
  });
  return {
    material,
    advanceStarTime(deltaSec: number) {
      const dt = Number.isFinite(deltaSec) && deltaSec > 0 ? Math.min(deltaSec, 0.1) : 0;
      uTime.value = (uTime.value + dt) % STAR_TIME_WRAP_SEC;
    },
    dispose() {
      material.dispose();
    },
  };
}

function AtmosphereDriver({ advanceStarTime }: { readonly advanceStarTime: (dt: number) => void }) {
  // Priority -1 updates shared atmosphere uniforms right before ocean, sails, rain, and lights render.
  useFrame((_, delta) => {
    atmosphereUniforms.update(useAppStore.getState().weatherPreset, delta);
    advanceStarTime(delta);
  }, -1);
  return null;
}

export function SkyDome({ staticPreset }: { readonly staticPreset?: WeatherPresetId } = {}) {
  const sky = useDisposable(() => createSkyAssets(staticPreset), [staticPreset]);

  return (
    <>
      {staticPreset === undefined && <AtmosphereDriver advanceStarTime={sky.advanceStarTime} />}
      <mesh material={sky.material} frustumCulled={false} renderOrder={-1}>
        <sphereGeometry args={[100, 32, 24]} />
      </mesh>
    </>
  );
}
