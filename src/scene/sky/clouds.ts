import { Vector4, type Texture } from "three";
import type { WeatherPresetId } from "@/contracts";
import { BLACK_TEXEL } from "../TextureUniform";

/** Component order of the per-weather cloud uniforms. */
export const CLOUD_ORDER = ["midday", "golden", "squall", "dusk"] as const;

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
  // Most of the photograph: its lit undersides and blue gaps are what makes the hour golden.
  golden: { exposure: 0.98, cover: [0.55, 0.94], matte: [0.3, 0.95] },
  // One closed canopy that hides the sun, darker overhead than the bare squall sky.
  squall: { exposure: 0.46, cover: [1, 1], matte: [0.25, 0.6] },
  // Only the wisps. The night sky between them stays dark enough for stars.
  dusk: { exposure: 0.55, cover: [0, 0.7], matte: [0.36, 0.6] },
};

export function createCloudUniforms(initial: WeatherPresetId) {
  return {
    uCloudMaps: { value: CLOUD_ORDER.map((): Texture => BLACK_TEXEL) },
    uCloudBlend: { value: new Vector4(0, 0, 0, 0).setComponent(CLOUD_ORDER.indexOf(initial), 1) },
    /** One flag per weather, zero until its panorama is bound. */
    uCloudLoaded: { value: new Vector4(0, 0, 0, 0) },
    uCloudDrift: { value: 0 },
  };
}

export type CloudUniforms = ReturnType<typeof createCloudUniforms>;

/** The live sky's clouds, shared by the dome and by the sea that mirrors them. */
export const skyClouds = createCloudUniforms("golden");

function glslCloudLook(preset: WeatherPresetId): string {
  const { exposure, cover, matte } = SKY_CLOUD_LOOKS[preset];
  const vec2 = (pair: readonly [number, number]) =>
    `vec2(${pair.map((v) => v.toFixed(3)).join(", ")})`;
  return `${exposure.toFixed(3)}, ${vec2(cover)}, ${vec2(matte)}`;
}

/** Needs SKY_GLSL first. `fetch` samples a map, so the dome and the sea can filter differently. */
export function cloudCompositeGlsl(fetch: (map: string) => string): string {
  const layer = (index: number, component: string) =>
    `cloudLayer(${fetch(`uCloudMaps[${index}]`)}, weight.${component}, ${glslCloudLook(CLOUD_ORDER[index]!)})`;
  return /* glsl */ `vec4 clouds = vec4(0.0);
    if (weight.x > 0.0) clouds += ${layer(0, "x")};
    if (weight.y > 0.0) clouds += ${layer(1, "y")};
    if (weight.z > 0.0) clouds += ${layer(2, "z")};
    if (weight.w > 0.0) clouds += ${layer(3, "w")};
    // Cloud scatters sunlight forward, so it glows around the sun. In fair weather the boat is always
    // in full sun, so right at the disc the glare burns through whatever drifts before it.
    float towardSun = max(dot(dir, SUN_DIR), 0.0);
    float glare = 0.8 * (1.0 - smoothstep(0.0, 0.8, uOvercast));
    clouds.rgb *= 1.0 + glare * SUN_TINT * pow(towardSun, 6.0);
    clouds *= 1.0 - glare * pow(towardSun, 60.0);`;
}

export const CLOUD_GLSL = /* glsl */ `
uniform sampler2D uCloudMaps[4];
uniform vec4 uCloudBlend;
uniform vec4 uCloudLoaded;
uniform float uCloudDrift;

const float PI = 3.141592654;
const float TAU = 6.283185307;

vec2 cloudUv(vec3 dir) {
  float u = fract(atan(dir.x, -dir.z) / TAU + 0.5 + uCloudDrift);
  float v = clamp(asin(clamp(dir.y, 0.0, 1.0)) / (PI * 0.5), 0.0, 1.0);
  return vec2(u, v);
}

// Premultiplied colour and cover of one photograph.
vec4 cloudLayer(vec4 texel, float weight, float exposure, vec2 cover, vec2 matte) {
  vec3 photo = texel.rgb;
  float cloud = smoothstep(matte.x, matte.y, photo.r / max(photo.b, 1e-3));
  return vec4(photo * exposure, 1.0) * weight * mix(cover.x, cover.y, cloud);
}

// Clouds leave the horizon to the skyRadiance that sea haze uses, and dusk wisps stay low.
vec4 cloudWeights(vec3 dir) {
  float cloudFade = smoothstep(0.015, 0.14, dir.y);
  vec4 weight = uCloudBlend * uCloudLoaded * cloudFade;
  float wispFade = 1.0 - smoothstep(0.12, 0.35, dir.y);
  weight.w *= wispFade;
  return weight;
}
`;
