import { Color, Vector3 } from "three";
import { DEG_TO_RAD } from "@/contracts";

const SUN_ELEVATION_RAD = 20 * DEG_TO_RAD;
const SUN_BEARING_RAD = 112 * DEG_TO_RAD;
/** Where the sun sits in ocean_golden.hdr, measured from its brightest texel. */
const HDRI_SUN_BEARING_RAD = 130.6 * DEG_TO_RAD;

/** World-frame unit vector pointing from the scene towards the sun. */
export const SUN_DIRECTION = new Vector3(
  Math.cos(SUN_ELEVATION_RAD) * Math.sin(SUN_BEARING_RAD),
  Math.sin(SUN_ELEVATION_RAD),
  -Math.cos(SUN_ELEVATION_RAD) * Math.cos(SUN_BEARING_RAD),
);

/** Turns the HDRI about vertical so its glow lines up with the directional sun. */
export const HDRI_YAW_RAD = HDRI_SUN_BEARING_RAD - SUN_BEARING_RAD;

export const HORIZON_COLOR = new Color("#e9be8d");
export const ZENITH_COLOR = new Color("#1d4b82");
export const SUN_COLOR = new Color("#ffd89e");
export const SEA_COLOR = new Color("#052238");
export const SUN_INTENSITY = 3.6;
export const ENVIRONMENT_INTENSITY = 0.85;
export const FOG_DENSITY = 0.0023;

function glslVec3(x: number, y: number, z: number): string {
  return `vec3(${x.toFixed(6)}, ${y.toFixed(6)}, ${z.toFixed(6)})`;
}

export function glslColor({ r, g, b }: Color): string {
  return glslVec3(r, g, b);
}

/**
 * Linear HDR radiance, shared by the dome, sea, sails and foam so the horizon has no visible seam.
 * The effect composer is the only place that tone maps.
 */
export const SKY_GLSL = /* glsl */ `
const vec3 SUN_DIR = ${glslVec3(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z)};
const vec3 SUN_TINT = ${glslColor(SUN_COLOR)};

vec3 skyRadiance(vec3 dir) {
  float height = max(dir.y, 0.0);
  float towardSun = max(dot(dir, SUN_DIR), 0.0);
  // Amber gathers under the sun and thins to a cool haze on the far side of the sky.
  float azimuth = dot(dir.xz, normalize(SUN_DIR.xz)) / max(length(dir.xz), 0.001);
  // Rounding can push azimuth past -1, and pow() of a negative base is NaN on many GPUs.
  float warmth = 0.45 + 0.55 * pow(max(0.5 + 0.5 * azimuth, 0.0), 1.2);
  vec3 horizon = mix(vec3(0.52, 0.55, 0.60), ${glslColor(HORIZON_COLOR)} * 1.3, warmth);
  vec3 sky = mix(horizon, vec3(0.60, 0.65, 0.68), 1.0 - exp(-5.0 * height));
  sky = mix(sky, ${glslColor(ZENITH_COLOR)} * 1.15, 1.0 - exp(-2.9 * height));
  return sky + SUN_TINT * (0.34 * pow(towardSun, 6.0) + 0.6 * pow(towardSun, 120.0));
}

/** Diffuse skylight on a surface: a first-order fit to ocean_golden.hdr, turned to face the sun. */
vec3 skyIrradiance(vec3 normal) {
  return ${ENVIRONMENT_INTENSITY.toFixed(3)} * (vec3(0.634, 0.729, 0.887)
    + vec3(0.375, 0.296, 0.190) * normal.x
    + vec3(0.180, 0.231, 0.317) * normal.y
    + vec3(0.056, 0.047, 0.041) * normal.z);
}

/** Exponential-squared haze towards the sky colour behind the point. */
vec3 applyHaze(vec3 color, vec3 view, float dist) {
  float haze = 1.0 - exp(-pow(${FOG_DENSITY.toFixed(6)} * dist, 2.0));
  return mix(color, skyRadiance(normalize(vec3(-view.x, 0.0001, -view.z))), haze);
}
`;
