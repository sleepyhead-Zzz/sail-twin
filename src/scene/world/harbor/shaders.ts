import { Color } from "three";
import type { WeatherPresetId } from "@/contracts";
import { WAVE_GLSL } from "../../ocean/waveUniforms";
import { SKY_GLSL, glslColor } from "../../sky/atmosphere";
import { BEAM_LENGTH_M, BEAM_TIP_RADIUS_M, LENS_RADIUS_M } from "./geometries";

const LIGHTHOUSE_BEAM_STRENGTH: Readonly<Record<WeatherPresetId, number>> = {
  midday: 0,
  golden: 0.1,
  squall: 0.7,
  dusk: 1,
};

/** Beam level in [0, 1]: a sweep through dusk and squall, a glint at golden hour, off at midday. */
export function computeLighthouseBeamStrength(weather: WeatherPresetId): number {
  return LIGHTHOUSE_BEAM_STRENGTH[weather];
}

/** Linear colour of the lamp. */
export const LAMP_COLOR = new Color(1, 0.84, 0.58);
export const BEAM_SWEEP_RAD_PER_SEC = (2 * Math.PI) / 11;
export const BEAM_FADE_TAU_SEC = 0.45;

export const FOAM_SKIRT_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorld;
${WAVE_GLSL}
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4(position, 1.0);
  world.y = waveElevation(world.xz - uWaveCenter) + 0.08;
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const FOAM_SKIRT_FRAGMENT = /* glsl */ `
uniform sampler2D uFoam;
uniform float uTime;
varying vec2 vUv;
varying vec3 vWorld;
${SKY_GLSL}
void main() {
  vec2 drift = vec2(0.021, -0.016) * uTime;
  float coarse = texture2D(uFoam, vWorld.xz / 4.3 + drift).r;
  float lace = 0.6 * coarse + 0.4 * texture2D(uFoam, vWorld.zx / 1.7 - drift).r;
  // Densest against the structure, with the lace itself fraying the outer edge.
  float offshore = length(max(vUv, 0.0)) - 0.55 * max(coarse - 0.45, 0.0);
  float collar = 1.0 - smoothstep(0.0, 0.85, offshore);
  float alpha = collar * (0.25 + 0.6 * smoothstep(0.52, 0.8, lace));
  vec3 foam = 0.75 * (skyIrradiance(vec3(0.0, 1.0, 0.0)) + SUN_TINT * 0.25);
  vec3 toEye = cameraPosition - vWorld;
  float d = max(length(toEye), 1e-4);
  gl_FragColor = vec4(applyHaze(foam, toEye / d, d), alpha);
}
`;

export const BEAM_VERTEX = /* glsl */ `
varying vec3 vWorld;
varying vec3 vLamp;
varying vec3 vAxis;
varying float vAlong;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vLamp = modelMatrix[3].xyz;
  vAxis = modelMatrix[2].xyz;
  vAlong = uv.y;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const BEAM_FRAGMENT = /* glsl */ `
uniform float uBeamStrength;
varying vec3 vWorld;
varying vec3 vLamp;
varying vec3 vAxis;
varying float vAlong;
${SKY_GLSL}
const vec3 LAMP = ${glslColor(LAMP_COLOR)};
const float SPREAD = ${((BEAM_TIP_RADIUS_M - LENS_RADIUS_M) / BEAM_LENGTH_M).toFixed(6)};
void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = max(length(toEye), 1e-4);
  vec3 view = toEye / dist;
  // The true cone's normal at this very pixel, as interpolated ones would show the mesh's facets.
  vec3 fromLamp = vWorld - vLamp;
  vec3 axis = vAxis * sign(dot(fromLamp, vAxis));
  vec3 radial = normalize(fromLamp - axis * dot(fromLamp, axis));
  vec3 normal = normalize(radial - axis * SPREAD);
  // An inverted Fresnel term: lit haze is deepest along the axis and thins to nothing at the edges.
  // A sight line that follows the beam crosses more of it than one that cuts straight across.
  float across = max(length(cross(view, axis)), 0.5);
  float facing = min(abs(dot(normal, view)) / across, 1.0);
  float depth = facing * facing / across;
  float reach = (1.0 - vAlong) * (1.0 - vAlong) / (1.0 + 4.0 * vAlong);
  // Haze also hides the beam, but its own glow is already in the picture behind.
  vec3 light = applyHaze(LAMP, view, dist) - applyHaze(vec3(0.0), view, dist);
  gl_FragColor = vec4(light * 0.24 * uBeamStrength * depth * reach, 1.0);
}
`;
