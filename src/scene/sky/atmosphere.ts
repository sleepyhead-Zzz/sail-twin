import { Color, Vector3 } from "three";
import { DEG_TO_RAD, type WeatherPresetId } from "@/contracts";

const SUN_ELEVATION_RAD = 10.5 * DEG_TO_RAD;
const SUN_BEARING_RAD = 268 * DEG_TO_RAD;
/** Where the sun sits in ocean_golden.hdr, measured from its brightest texel. */
const HDRI_SUN_BEARING_RAD = 130.6 * DEG_TO_RAD;

function sunDirectionFromAngles(elevationDeg: number, bearingDeg: number): Vector3 {
  const elev = elevationDeg * DEG_TO_RAD;
  const bearing = bearingDeg * DEG_TO_RAD;
  return new Vector3(
    Math.cos(elev) * Math.sin(bearing),
    Math.sin(elev),
    -Math.cos(elev) * Math.cos(bearing),
  ).normalize();
}

/** World-frame unit vector pointing from the scene towards the golden-hour sun. */
export const SUN_DIRECTION = new Vector3(
  Math.cos(SUN_ELEVATION_RAD) * Math.sin(SUN_BEARING_RAD),
  Math.sin(SUN_ELEVATION_RAD),
  -Math.cos(SUN_ELEVATION_RAD) * Math.cos(SUN_BEARING_RAD),
);

/** Turns the HDRI about vertical so its glow lines up with the directional sun. */
export const HDRI_YAW_RAD = HDRI_SUN_BEARING_RAD - SUN_BEARING_RAD;

export const HORIZON_COLOR = new Color("#eeae72");
export const ZENITH_COLOR = new Color("#1f4f8f");
export const SUN_COLOR = new Color("#ffcd8a");
export const SEA_COLOR = new Color("#052238");
export const SUN_INTENSITY = 3.6;
export const ENVIRONMENT_INTENSITY = 0.85;
export const FOG_DENSITY = 0.0023;

export interface WeatherAtmosphereSpec {
  readonly id: WeatherPresetId;
  readonly sunElevationDeg: number;
  readonly sunBearingDeg: number;
  readonly sunDirection: Vector3;
  readonly horizonColor: Color;
  readonly zenithColor: Color;
  readonly sunColor: Color;
  readonly seaColor: Color;
  readonly hemiSkyColor: Color;
  readonly hemiGroundColor: Color;
  readonly hemiIntensity: number;
  readonly sunIntensity: number;
  readonly environmentIntensity: number;
  readonly fogDensity: number;
  /** 0 = clear sky, 1 = heavy storm overcast. */
  readonly overcast: number;
  /** 0 = daytime, 1 = night/twilight. */
  readonly nightMix: number;
  /** 0 = dry, 1 = heavy squall rain. */
  readonly rainIntensity: number;
  /** Sun/moon disc radiance boost in SkyDome. */
  readonly sunDiscIntensity: number;
  readonly navLightsActive: boolean;
  /** Navigation light intensity scale in [0, 1]. */
  readonly navLightStrength: number;
}

export const WEATHER_PRESETS: Readonly<Record<WeatherPresetId, WeatherAtmosphereSpec>> = {
  midday: {
    id: "midday",
    sunElevationDeg: 58,
    sunBearingDeg: 145,
    sunDirection: sunDirectionFromAngles(58, 145),
    horizonColor: new Color("#bdddf4"),
    zenithColor: new Color("#1658a6"),
    sunColor: new Color("#fff8eb"),
    seaColor: new Color("#042945"),
    hemiSkyColor: new Color("#d9eeff"),
    hemiGroundColor: new Color("#1a5875"),
    hemiIntensity: 0.36,
    sunIntensity: 4.2,
    environmentIntensity: 1.05,
    fogDensity: 0.0014,
    overcast: 0,
    nightMix: 0,
    rainIntensity: 0,
    sunDiscIntensity: 5.0,
    navLightsActive: false,
    navLightStrength: 0,
  },
  golden: {
    id: "golden",
    sunElevationDeg: 10.5,
    sunBearingDeg: 268,
    sunDirection: SUN_DIRECTION.clone(),
    horizonColor: HORIZON_COLOR.clone(),
    zenithColor: ZENITH_COLOR.clone(),
    sunColor: SUN_COLOR.clone(),
    seaColor: SEA_COLOR.clone(),
    hemiSkyColor: new Color("#cfe6f7"),
    hemiGroundColor: new Color("#1c5166"),
    hemiIntensity: 0.2,
    sunIntensity: SUN_INTENSITY,
    environmentIntensity: ENVIRONMENT_INTENSITY,
    fogDensity: FOG_DENSITY,
    overcast: 0,
    nightMix: 0,
    rainIntensity: 0,
    sunDiscIntensity: 6.0,
    navLightsActive: false,
    navLightStrength: 0,
  },
  squall: {
    id: "squall",
    sunElevationDeg: 28,
    sunBearingDeg: 120,
    sunDirection: sunDirectionFromAngles(28, 120),
    horizonColor: new Color("#657684"),
    zenithColor: new Color("#283542"),
    sunColor: new Color("#b5c5d4"),
    seaColor: new Color("#091c29"),
    hemiSkyColor: new Color("#8ba0b0"),
    hemiGroundColor: new Color("#162833"),
    hemiIntensity: 0.42,
    sunIntensity: 1.15,
    environmentIntensity: 0.62,
    fogDensity: 0.0052,
    overcast: 0.85,
    nightMix: 0.14,
    rainIntensity: 1.0,
    sunDiscIntensity: 0.55,
    navLightsActive: true,
    navLightStrength: 0.45,
  },
  dusk: {
    id: "dusk",
    sunElevationDeg: 9,
    sunBearingDeg: 225,
    sunDirection: sunDirectionFromAngles(9, 225),
    horizonColor: new Color("#20304f"),
    zenithColor: new Color("#050c1d"),
    sunColor: new Color("#84ade6"),
    seaColor: new Color("#020a15"),
    hemiSkyColor: new Color("#314975"),
    hemiGroundColor: new Color("#091624"),
    hemiIntensity: 0.16,
    sunIntensity: 0.72,
    environmentIntensity: 0.4,
    fogDensity: 0.0031,
    overcast: 0.12,
    nightMix: 0.92,
    rainIntensity: 0,
    sunDiscIntensity: 2.2,
    navLightsActive: true,
    navLightStrength: 1.0,
  },
};

export function getWeatherAtmosphere(preset: WeatherPresetId): WeatherAtmosphereSpec {
  return WEATHER_PRESETS[preset];
}

function glslVec3(x: number, y: number, z: number): string {
  return `vec3(${x.toFixed(6)}, ${y.toFixed(6)}, ${z.toFixed(6)})`;
}

export function glslColor({ r, g, b }: Color): string {
  return glslVec3(r, g, b);
}

const ATMOSPHERE_TRANSITION_TAU_SEC = 0.45;

/** Shared dynamic atmosphere uniforms consumed simultaneously by sky, sea, sails, foam, and harbor. */
export function createAtmosphereUniforms(initial: WeatherPresetId = "golden") {
  const spec = WEATHER_PRESETS[initial];
  const uniforms = {
    uSunDir: { value: spec.sunDirection.clone() },
    uSunColor: { value: spec.sunColor.clone() },
    uHorizonColor: { value: spec.horizonColor.clone() },
    uZenithColor: { value: spec.zenithColor.clone() },
    uSeaColor: { value: spec.seaColor.clone() },
    uSunIntensity: { value: spec.sunIntensity },
    uEnvIntensity: { value: spec.environmentIntensity },
    uFogDensity: { value: spec.fogDensity },
    uOvercast: { value: spec.overcast },
    uNightMix: { value: spec.nightMix },
    uSunDiscIntensity: { value: spec.sunDiscIntensity },
    uRain: { value: spec.rainIntensity },
  };

  function snap(preset: WeatherPresetId): void {
    const target = WEATHER_PRESETS[preset];
    uniforms.uSunDir.value.copy(target.sunDirection);
    uniforms.uSunColor.value.copy(target.sunColor);
    uniforms.uHorizonColor.value.copy(target.horizonColor);
    uniforms.uZenithColor.value.copy(target.zenithColor);
    uniforms.uSeaColor.value.copy(target.seaColor);
    uniforms.uSunIntensity.value = target.sunIntensity;
    uniforms.uEnvIntensity.value = target.environmentIntensity;
    uniforms.uFogDensity.value = target.fogDensity;
    uniforms.uOvercast.value = target.overcast;
    uniforms.uNightMix.value = target.nightMix;
    uniforms.uSunDiscIntensity.value = target.sunDiscIntensity;
    uniforms.uRain.value = target.rainIntensity;
  }

  /** Smoothly blends atmosphere uniforms in place (zero allocations per frame). */
  function update(preset: WeatherPresetId, deltaSec: number): void {
    const target = WEATHER_PRESETS[preset];
    const dt = Number.isFinite(deltaSec) && deltaSec > 0 ? Math.min(deltaSec, 0.25) : 0;
    if (dt === 0) return;
    const blend = 1 - Math.exp(-dt / ATMOSPHERE_TRANSITION_TAU_SEC);

    uniforms.uSunDir.value.lerp(target.sunDirection, blend).normalize();
    uniforms.uSunColor.value.lerp(target.sunColor, blend);
    uniforms.uHorizonColor.value.lerp(target.horizonColor, blend);
    uniforms.uZenithColor.value.lerp(target.zenithColor, blend);
    uniforms.uSeaColor.value.lerp(target.seaColor, blend);
    uniforms.uSunIntensity.value += (target.sunIntensity - uniforms.uSunIntensity.value) * blend;
    uniforms.uEnvIntensity.value +=
      (target.environmentIntensity - uniforms.uEnvIntensity.value) * blend;
    uniforms.uFogDensity.value += (target.fogDensity - uniforms.uFogDensity.value) * blend;
    uniforms.uOvercast.value += (target.overcast - uniforms.uOvercast.value) * blend;
    uniforms.uNightMix.value += (target.nightMix - uniforms.uNightMix.value) * blend;
    uniforms.uSunDiscIntensity.value +=
      (target.sunDiscIntensity - uniforms.uSunDiscIntensity.value) * blend;
    uniforms.uRain.value += (target.rainIntensity - uniforms.uRain.value) * blend;
  }

  return { uniforms, snap, update };
}

export const atmosphereUniforms = createAtmosphereUniforms("golden");

/**
 * Linear HDR radiance, shared by the dome, sea, sails and foam so the horizon has no visible seam.
 * Driven live by `atmosphereUniforms` across all 4 weather presets with zero recompilation.
 * The effect composer is the only place that tone maps.
 */
export const SKY_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uHorizonColor;
uniform vec3 uZenithColor;
uniform vec3 uSeaColor;
uniform float uSunIntensity;
uniform float uEnvIntensity;
uniform float uFogDensity;
uniform float uOvercast;
uniform float uNightMix;
uniform float uSunDiscIntensity;
#define SUN_DIR uSunDir
#define SUN_TINT uSunColor

/** Where the sun went down, for the last light on the dusk horizon. */
const vec2 SUNSET_XZ = vec2(${SUN_DIRECTION.x.toFixed(6)}, ${SUN_DIRECTION.z.toFixed(6)}) / ${Math.hypot(SUN_DIRECTION.x, SUN_DIRECTION.z).toFixed(6)};

vec3 skyRadiance(vec3 dir) {
  float height = max(dir.y, 0.0);
  float towardSun = max(dot(dir, SUN_DIR), 0.0);
  float level = max(length(dir.xz), 0.001);
  vec2 sunHoriz = normalize(SUN_DIR.xz + vec2(1e-5, 0.0));
  // Amber gathers under the sun and thins to a cool haze on the far side of the sky.
  float azimuth = dot(dir.xz, sunHoriz) / level;
  // Rounding can push azimuth past -1, and pow() of a negative base is NaN on many GPUs.
  float warmth = 0.45 + 0.55 * pow(max(0.5 + 0.5 * azimuth, 0.0), 1.2);
  float gloom = max(uOvercast, uNightMix);
  // 1 while a clear sun stands near the horizon, 0 by midday.
  float lowSun = (1.0 - smoothstep(0.20, 0.62, SUN_DIR.y)) * (1.0 - gloom);

  vec3 coolSide = mix(mix(vec3(0.50, 0.62, 0.74), vec3(0.56, 0.50, 0.58), lowSun), uHorizonColor * 0.9, gloom);
  vec3 warmSide = uHorizonColor * mix(1.16, 1.0, gloom);
  vec3 horizon = mix(coolSide, warmSide, warmth);
  vec3 midBand = mix(mix(vec3(0.30, 0.50, 0.74), vec3(0.42, 0.47, 0.60), lowSun), mix(uHorizonColor, uZenithColor, 0.45), gloom);
  vec3 sky = mix(horizon, midBand, 1.0 - exp(-mix(5.0, 3.6, lowSun) * height));
  sky = mix(sky, uZenithColor * mix(1.15, 0.95, uOvercast), 1.0 - exp(-2.7 * height));

  // The band of deep orange that a low sun lays along the water.
  sky += vec3(0.62, 0.20, 0.03) * lowSun * exp(-8.0 * height) * pow(max(0.5 + 0.5 * azimuth, 0.0), 5.0);
  // At dusk the same quarter still holds an ember, under a green-blue veil.
  float ember = uNightMix * uNightMix * (1.0 - uOvercast) * pow(max(0.5 + 0.5 * dot(dir.xz, SUNSET_XZ) / level, 0.0), 3.0);
  sky += ember * (vec3(0.50, 0.17, 0.055) * exp(-10.5 * height) + vec3(0.045, 0.085, 0.12) * exp(-3.4 * height));

  float sunGlowScale = (1.0 - 0.85 * uOvercast) * (1.0 - 0.65 * uNightMix);
  return sky + SUN_TINT * sunGlowScale * (0.30 * pow(towardSun, 8.0) + 0.6 * pow(towardSun, 140.0));
}

/** Diffuse skylight on a surface, scaled smoothly by active weather environment intensity. */
vec3 skyIrradiance(vec3 normal) {
  // Fitted to ocean_golden.hdr: brighter towards the sun's quarter of the sky.
  vec3 goldenFit = vec3(0.634, 0.729, 0.887)
    + vec3(0.379, 0.300, 0.194) * dot(normal.xz, normalize(SUN_DIR.xz + vec2(1e-5, 0.0)))
    + vec3(0.180, 0.231, 0.317) * normal.y;
  vec3 ambientTint = mix(goldenFit, mix(uHorizonColor, uZenithColor, 0.5) * 1.4, max(uOvercast * 0.75, uNightMix * 0.85));
  return uEnvIntensity * ambientTint;
}

/** Exponential-squared haze towards the sky colour behind the point. */
vec3 applyHaze(vec3 color, vec3 view, float dist) {
  float haze = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
  return mix(color, skyRadiance(normalize(vec3(-view.x, 0.0001, -view.z))), haze);
}
`;
