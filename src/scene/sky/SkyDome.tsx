import { Suspense, useCallback, useLayoutEffect, useRef } from "react";
import { useTexture } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import {
  BackSide,
  ClampToEdgeWrapping,
  RepeatWrapping,
  SRGBColorSpace,
  ShaderMaterial,
  Vector4,
  type Texture,
} from "three";
import type { WeatherPresetId } from "@/contracts";
import { useAppStore } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";
import { TEXTURE_ASSETS } from "../assets";
import { BLACK_TEXEL } from "../TextureUniform";
import { useDisposable } from "../useDisposable";
import { SKY_GLSL, atmosphereUniforms, createAtmosphereUniforms } from "./atmosphere";

const STAR_TIME_WRAP_SEC = Math.PI * 2000;
/** Same pace as the atmosphere's own transition, so cloud cover and sky colour change together. */
const CLOUD_TRANSITION_TAU_SEC = 0.45;
/** One turn of the sky in 50 minutes. */
const CLOUD_DRIFT_TURNS_PER_SEC = 1 / 3000;

/** Component order of the per-weather cloud uniforms. */
const CLOUD_ORDER = ["midday", "golden", "squall", "dusk"] as const;

/** Photographs of the upper hemisphere: north at mid-width, zenith along the top row. */
export const SKY_CLOUD_TEXTURE_URLS: Readonly<Record<WeatherPresetId, string>> = {
  midday: TEXTURE_ASSETS.skyCloudsMidday,
  golden: TEXTURE_ASSETS.skyCloudsGolden,
  squall: TEXTURE_ASSETS.skyCloudsSquall,
  dusk: TEXTURE_ASSETS.skyCloudsDusk,
};

export interface CloudLook {
  /** Linear radiance of full white in the photograph; bloom starts at 1.15. */
  readonly exposure: number;
  /** How far the photograph's clear sky, and its solid cloud, cover the skyRadiance behind them. */
  readonly cover: readonly [clear: number, cloud: number];
  /** Red-to-blue ratios that tell the two apart; clear sky is far bluer than cloud. */
  readonly matte: readonly [clear: number, cloud: number];
}

export const SKY_CLOUD_LOOKS: Readonly<Record<WeatherPresetId, CloudLook>> = {
  // Crisp white cumulus, with half of the photograph's deeper azure between it.
  midday: { exposure: 1.15, cover: [0.5, 0.97], matte: [0.25, 0.6] },
  golden: { exposure: 1.0, cover: [0.3, 0.86], matte: [0.3, 0.95] },
  // One closed canopy that hides the sun, darker overhead than the bare squall sky.
  squall: { exposure: 0.46, cover: [1, 1], matte: [0.25, 0.6] },
  // Only the wisps. The night sky between them stays dark enough for stars.
  dusk: { exposure: 0.55, cover: [0, 0.7], matte: [0.36, 0.6] },
};

function glslCloudLook(preset: WeatherPresetId): string {
  const { exposure, cover, matte } = SKY_CLOUD_LOOKS[preset];
  const vec2 = (pair: readonly [number, number]) =>
    `vec2(${pair.map((v) => v.toFixed(3)).join(", ")})`;
  return `${exposure.toFixed(3)}, ${vec2(cover)}, ${vec2(matte)}`;
}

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
uniform sampler2D uCloudMaps[4];
uniform vec4 uCloudBlend;
uniform vec4 uCloudLoaded;
uniform float uCloudDrift;
varying vec3 vDirection;
${SKY_GLSL}

const float PI = 3.141592654;
const float TAU = 6.283185307;

vec2 cloudUv(vec3 dir) {
  float u = fract(atan(dir.x, -dir.z) / TAU + 0.5 + uCloudDrift);
  float v = clamp(asin(clamp(dir.y, 0.0, 1.0)) / (PI * 0.5), 0.0, 1.0);
  return vec2(u, v);
}

// Exact change of cloudUv across one pixel. Differencing u itself would jump where atan() wraps
// at due south, and the GPU would draw a blurred seam there.
vec2 cloudUvStep(vec3 dir, vec3 dirStep) {
  float level = max(length(dir.xz), 1e-3);
  return vec2((dir.x * dirStep.z - dir.z * dirStep.x) / (TAU * level * level), dirStep.y / (PI * 0.5 * level));
}

// Premultiplied colour and cover of one photograph.
vec4 cloudLayer(
  sampler2D map, vec2 uv, vec2 uvDx, vec2 uvDy, float weight, float exposure, vec2 cover, vec2 matte
) {
  if (weight <= 0.0) return vec4(0.0);
  vec3 photo = textureGrad(map, uv, uvDx, uvDy).rgb;
  float cloud = smoothstep(matte.x, matte.y, photo.r / max(photo.b, 1e-3));
  return vec4(photo * exposure, 1.0) * weight * mix(cover.x, cover.y, cloud);
}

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
  vec3 dirDx = dFdx(dir);
  vec3 dirDy = dFdy(dir);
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

  // Clouds pass in front of sun and stars, but leave the horizon to the skyRadiance that sea haze uses.
  float cloudFade = smoothstep(0.015, 0.14, dir.y);
  if (cloudFade > 0.0) {
    vec2 uv = cloudUv(dir);
    vec2 uvDx = cloudUvStep(dir, dirDx);
    vec2 uvDy = cloudUvStep(dir, dirDy);
    vec4 weight = uCloudBlend * uCloudLoaded * cloudFade;
    float wispFade = 1.0 - smoothstep(0.12, 0.35, dir.y);
    weight.w *= wispFade;
    vec4 clouds = cloudLayer(uCloudMaps[0], uv, uvDx, uvDy, weight.x, ${glslCloudLook("midday")})
      + cloudLayer(uCloudMaps[1], uv, uvDx, uvDy, weight.y, ${glslCloudLook("golden")})
      + cloudLayer(uCloudMaps[2], uv, uvDx, uvDy, weight.z, ${glslCloudLook("squall")})
      + cloudLayer(uCloudMaps[3], uv, uvDx, uvDy, weight.w, ${glslCloudLook("dusk")});
    // Cloud scatters sunlight forward, so it glows around the sun. In fair weather the boat is always
    // in full sun, so right at the disc the glare burns through whatever drifts before it.
    float towardSun = max(dot(dir, SUN_DIR), 0.0);
    float glare = 0.8 * (1.0 - smoothstep(0.0, 0.8, uOvercast));
    clouds.rgb *= 1.0 + glare * SUN_TINT * pow(towardSun, 6.0);
    clouds *= 1.0 - glare * pow(towardSun, 60.0);
    color = color * (1.0 - clouds.a) + clouds.rgb;
  }

  // Only the image-based light sees this far below the horizon.
  color = mix(color, uSeaColor, smoothstep(0.08, 0.35, -dir.y));
  gl_FragColor = vec4(color, 1.0);
}
`;

/** Eases `weights` towards a single weather. They stay a mix that sums to one. */
export function computeCloudBlendWeights(
  weights: Vector4,
  preset: WeatherPresetId,
  deltaSec: number,
): void {
  const dt = Math.min(Math.max(deltaSec, 0), 0.25);
  const blend = 1 - Math.exp(-dt / CLOUD_TRANSITION_TAU_SEC);
  const index = CLOUD_ORDER.indexOf(preset);
  weights.multiplyScalar(1 - blend);
  weights.setComponent(index, weights.getComponent(index) + blend);
}

/** A dome lit by the live atmosphere, or by one fixed weather for baking into an environment map. */
export function createSkyAssets(staticPreset?: WeatherPresetId) {
  const atmosphere = staticPreset ? createAtmosphereUniforms(staticPreset) : atmosphereUniforms;
  const initialPreset = staticPreset ?? useAppStore.getState().weatherPreset;
  const uTime = { value: 0 };
  const uCloudMaps = { value: CLOUD_ORDER.map(() => BLACK_TEXEL) };
  const uCloudBlend = {
    value: new Vector4(0, 0, 0, 0).setComponent(CLOUD_ORDER.indexOf(initialPreset), 1),
  };
  /** One flag per weather, zero until its panorama is bound. */
  const uCloudLoaded = { value: new Vector4(0, 0, 0, 0) };
  const uCloudDrift = { value: 0 };
  const material = new ShaderMaterial({
    uniforms: {
      ...atmosphere.uniforms,
      uTime,
      uCloudMaps,
      uCloudBlend,
      uCloudLoaded,
      uCloudDrift,
    },
    vertexShader: VERTEX,
    fragmentShader: SKY_FRAGMENT_GLSL,
    side: BackSide,
    depthWrite: false,
  });
  return {
    material,
    /** Returns the undo, which goes back to the bare sky. */
    bindCloudMap(preset: WeatherPresetId, texture: Texture): () => void {
      const index = CLOUD_ORDER.indexOf(preset);
      uCloudMaps.value[index] = texture;
      uCloudLoaded.value.setComponent(index, 1);
      return () => {
        uCloudMaps.value[index] = BLACK_TEXEL;
        uCloudLoaded.value.setComponent(index, 0);
      };
    },
    /** Moves stars and clouds on by one frame, in place. */
    advance(preset: WeatherPresetId, deltaSec: number) {
      const dt = Number.isFinite(deltaSec) && deltaSec > 0 ? Math.min(deltaSec, 0.1) : 0;
      uTime.value = (uTime.value + dt) % STAR_TIME_WRAP_SEC;
      uCloudDrift.value = (uCloudDrift.value + dt * CLOUD_DRIFT_TURNS_PER_SEC) % 1;
      computeCloudBlendWeights(uCloudBlend.value, preset, deltaSec);
    },
    dispose() {
      material.dispose();
    },
  };
}

type SkyAssets = ReturnType<typeof createSkyAssets>;

function AtmosphereDriver({ sky }: { readonly sky: SkyAssets }) {
  // Priority -1 updates shared atmosphere uniforms right before ocean, sails, rain, and lights render.
  useFrame((_, delta) => {
    const { weatherPreset } = useAppStore.getState();
    atmosphereUniforms.update(weatherPreset, delta);
    sky.advance(weatherPreset, delta);
  }, -1);
  return null;
}

function prepareCloudTexture(texture: Texture): void {
  // The loader cache hands the same texture to the live and the baked dome; upload it only once.
  if (texture.colorSpace === SRGBColorSpace) return;
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
}

interface CloudMapProps {
  readonly preset: WeatherPresetId;
  readonly sky: SkyAssets;
  readonly onBound: () => void;
}

function CloudMap({ preset, sky, onBound }: CloudMapProps) {
  const texture = useTexture(SKY_CLOUD_TEXTURE_URLS[preset], prepareCloudTexture);
  // A layout effect, because <Environment> bakes in its own, right after its children's.
  useLayoutEffect(() => {
    const unbind = sky.bindCloudMap(preset, texture);
    onBound();
    return unbind;
  }, [preset, sky, texture, onBound]);
  return null;
}

interface SkyDomeProps {
  readonly staticPreset?: WeatherPresetId;
  /**
   * Called when a panorama arrives after the dome was first committed without it. A cached one is
   * bound within that first commit, so whoever baked the dome then has nothing to redo.
   */
  readonly onCloudTextureReady?: () => void;
}

export function SkyDome({ staticPreset, onCloudTextureReady }: SkyDomeProps) {
  const sky = useDisposable(() => createSkyAssets(staticPreset), [staticPreset]);
  const committedRef = useRef(false);
  useLayoutEffect(() => {
    committedRef.current = true;
    return () => {
      committedRef.current = false;
    };
  }, []);
  const handleBound = useCallback(() => {
    if (committedRef.current) onCloudTextureReady?.();
  }, [onCloudTextureReady]);

  return (
    <>
      {staticPreset === undefined && <AtmosphereDriver sky={sky} />}
      <mesh material={sky.material} frustumCulled={false} renderOrder={-1}>
        <sphereGeometry args={[100, 32, 24]} />
      </mesh>
      {(staticPreset ? [staticPreset] : CLOUD_ORDER).map((preset) => (
        <ErrorBoundary key={preset} fallback={null}>
          <Suspense fallback={null}>
            <CloudMap preset={preset} sky={sky} onBound={handleBound} />
          </Suspense>
        </ErrorBoundary>
      ))}
    </>
  );
}
