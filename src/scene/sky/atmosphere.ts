import { Color, Vector3 } from "three";
import { DEG_TO_RAD } from "@/contracts";

const SUN_ELEVATION_RAD = 34 * DEG_TO_RAD;
const SUN_BEARING_RAD = 118 * DEG_TO_RAD;

/** World-frame unit vector pointing from the scene towards the sun. */
export const SUN_DIRECTION = new Vector3(
  Math.cos(SUN_ELEVATION_RAD) * Math.sin(SUN_BEARING_RAD),
  Math.sin(SUN_ELEVATION_RAD),
  -Math.cos(SUN_ELEVATION_RAD) * Math.cos(SUN_BEARING_RAD),
);

export const HORIZON_COLOR = new Color("#c4e2f7");
export const ZENITH_COLOR = new Color("#1a63bd");
export const SUN_COLOR = new Color("#fff1d6");
export const SEA_COLOR = new Color("#062c47");
export const FOG_DENSITY = 0.0025;

function glslVec3(x: number, y: number, z: number): string {
  return `vec3(${x.toFixed(6)}, ${y.toFixed(6)}, ${z.toFixed(6)})`;
}

export function glslColor({ r, g, b }: Color): string {
  return glslVec3(r, g, b);
}

/** Shared by the dome, sea reflections and sea haze, so the horizon has no visible seam. */
export const SKY_GLSL = /* glsl */ `
const vec3 SUN_DIR = ${glslVec3(SUN_DIRECTION.x, SUN_DIRECTION.y, SUN_DIRECTION.z)};
const vec3 SUN_TINT = ${glslColor(SUN_COLOR)};

vec3 skyRadiance(vec3 dir) {
  float height = max(dir.y, 0.0);
  vec3 sky = mix(${glslColor(HORIZON_COLOR)} * 1.3, ${glslColor(ZENITH_COLOR)} * 1.15, 1.0 - exp(-4.6 * height));
  float towardSun = max(dot(dir, SUN_DIR), 0.0);
  return sky + SUN_TINT * (0.12 * pow(towardSun, 8.0) + 0.3 * pow(towardSun, 140.0));
}
`;
