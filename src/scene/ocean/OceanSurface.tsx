import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, ShaderMaterial, Vector4, type Mesh } from "three";
import { BOAT_RIG_DIMENSIONS } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { SEA_COLOR, SKY_GLSL, glslColor } from "../sky/atmosphere";
import { FLAT_NORMAL_TEXEL, TextureUniform } from "../TextureUniform";
import { useDisposable } from "../useDisposable";
import { OCEAN_CELL_M, OCEAN_HALF_SIZE_M, WAVE_GLSL, oceanWaves } from "./waveUniforms";

/** The outermost flat ring reaches far enough for haze to hide its edge. */
const HORIZON_HALF_SIZE_M = 1300;

const VERTEX = /* glsl */ `
varying vec2 vLocal;
varying vec3 vWorld;
varying float vElevation;
${WAVE_GLSL}
void main() {
  vLocal = position.xz;
  vElevation = waveElevation(vLocal);
  vec4 world = modelMatrix * vec4(position.x, vElevation, position.z, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
varying vec2 vLocal;
varying vec3 vWorld;
varying float vElevation;
uniform float uTime;
uniform float uWaveTotalAmplitude;
uniform vec4 uBoat;
uniform sampler2D uDetailNormals;
${WAVE_GLSL}
${SKY_GLSL}

const vec3 DEEP = ${glslColor(SEA_COLOR)};
const vec3 SHALLOW = vec3(0.012, 0.175, 0.235);
const float HALF_LENGTH = ${(BOAT_RIG_DIMENSIONS.loaM / 2).toFixed(3)};
const float HALF_BEAM = ${(BOAT_RIG_DIMENSIONS.beamM / 2).toFixed(3)};

vec2 hash2(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy) * 2.0 - 1.0;
}

// Gradient of 2D gradient noise: the slope of small wind ripples.
vec2 rippleSlope(vec2 p) {
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = hash2(i);
  vec2 gb = hash2(i + vec2(1.0, 0.0));
  vec2 gc = hash2(i + vec2(0.0, 1.0));
  vec2 gd = hash2(i + vec2(1.0, 1.0));
  float va = dot(ga, f);
  float vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0));
  float vd = dot(gd, f - vec2(1.0, 1.0));
  return ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd)
    + du * (u.yx * (va - vb - vc + vd) + vec2(vb, vc) - va);
}

vec2 detailSlope(vec2 uv) {
  vec3 n = texture2D(uDetailNormals, uv).xyz * 2.0 - 1.0;
  return -n.xy / max(n.z, 0.2);
}

/** Soft contact shade that seats the hull in the water. */
float hullShade(vec2 world) {
  vec2 d = world - uBoat.xy;
  float along = dot(d, vec2(uBoat.z, -uBoat.w)) / HALF_LENGTH;
  float across = dot(d, vec2(uBoat.w, uBoat.z)) / HALF_BEAM;
  return smoothstep(0.7, 1.7, length(vec2(along, across)));
}

void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = length(toEye);
  vec3 view = toEye / dist;

  // Fine normals fall below a pixel with distance and would otherwise shimmer.
  vec2 drift = uWaves[0].yz * uTime;
  vec2 slope = waveSlope(vLocal) * mix(0.35, 1.0, exp(-dist * 0.006));
  slope += 0.075 * exp(-dist * 0.010) * rippleSlope(vWorld.xz * 0.55 - drift * 0.45);
  slope += 0.065 * exp(-dist * 0.022) * rippleSlope(vWorld.zx * 1.45 + drift.yx * 0.5);
  slope += 0.045 * exp(-dist * 0.055) * rippleSlope(vWorld.xz * 4.1 - drift * 1.3);
  slope += 0.045 * exp(-dist * 0.09) * rippleSlope(vWorld.zx * 9.7 - drift.yx * 2.1);
  // Two scales sliding against each other never read as one scrolling sheet.
  slope += 0.30 * exp(-dist * 0.012) * detailSlope(vWorld.xz / 13.0 - drift * 0.021);
  slope += 0.24 * exp(-dist * 0.035) * detailSlope(vWorld.zx / 4.7 + drift.yx * 0.034);
  vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));

  float facing = clamp(dot(normal, view), 0.0, 1.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);
  // Unresolved roughness keeps distant water darker than a perfect mirror.
  fresnel *= mix(1.0, 0.72, smoothstep(20.0, 220.0, dist));
  vec3 reflected = reflect(-view, normal);
  reflected.y = abs(reflected.y);

  float height = vElevation / max(uWaveTotalAmplitude, 0.05);
  float crest = smoothstep(0.2, 0.95, height);
  vec3 body = mix(DEEP, SHALLOW, 0.22 + 0.3 * smoothstep(-0.8, 0.9, height) + 0.25 * facing);
  body += SHALLOW * crest * (0.2 + 0.5 * pow(max(dot(-view, SUN_DIR), 0.0), 2.0));

  float highlight = max(dot(normal, normalize(view + SUN_DIR)), 0.0);
  float glint = 4.0 * pow(highlight, 1000.0) + 0.09 * pow(highlight, 80.0);

  vec3 color = mix(body, skyRadiance(reflected), fresnel) + SUN_TINT * glint;
  color *= mix(0.3, 1.0, hullShade(vWorld.xz));

  gl_FragColor = vec4(applyHaze(color, view, dist), 1.0);
}
`;

/** A uniform grid, plus one stretched ring that carries flat water to the horizon. */
function createOceanGeometry(): BufferGeometry {
  const ticks = [-HORIZON_HALF_SIZE_M];
  for (let m = -OCEAN_HALF_SIZE_M; m <= OCEAN_HALF_SIZE_M; m += OCEAN_CELL_M) ticks.push(m);
  ticks.push(HORIZON_HALF_SIZE_M);

  const n = ticks.length;
  const positions = new Float32Array(n * n * 3);
  const indices: number[] = [];
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const a = row * n + col;
      positions[a * 3] = ticks[col]!;
      positions[a * 3 + 2] = ticks[row]!;
      if (row < n - 1 && col < n - 1) indices.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return geometry;
}

function createOceanMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    // Boat x, z, then the sine and cosine of its heading.
    uniforms: {
      ...oceanWaves.uniforms,
      uBoat: { value: new Vector4(0, 0, 0, 1) },
      uDetailNormals: { value: FLAT_NORMAL_TEXEL },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
  });
}

export function OceanSurface() {
  const meshRef = useRef<Mesh<BufferGeometry, ShaderMaterial>>(null);
  const geometry = useDisposable(createOceanGeometry);
  const material = useDisposable(createOceanMaterial);

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    // The telemetry clock drives the sea, so it matches the recorded heave and freezes on pause.
    const { x, z, headingRad, timestampSec } = telemetryChannel.getLiveFrame();
    oceanWaves.update(x, z, timestampSec, useAppStore.getState().seaState);
    const center = oceanWaves.uniforms.uWaveCenter.value;
    mesh.position.set(center.x, 0, center.y);
    const boat = mesh.material.uniforms.uBoat!.value as Vector4;
    boat.set(x, z, Math.sin(headingRad), Math.cos(headingRad));
  });

  return (
    <>
      <mesh ref={meshRef} geometry={geometry} material={material} frustumCulled={false} />
      <TextureUniform
        url="/textures/water_normal.webp"
        uniform={material.uniforms.uDetailNormals!}
      />
    </>
  );
}
