import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  BufferAttribute,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
  Vector3,
} from "three";
import type { GraphicsQuality } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { SKY_GLSL, atmosphereUniforms } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";

/** Rain falls in a box that travels with the camera and wraps at its walls. */
const BOX_XZ_M = 34;
const BOX_Y_M = 24;
const RAIN_FALL_SPEED_MPS = 15;
const MIN_VISIBLE_RAIN = 0.02;

export function rainCountForQuality(quality: GraphicsQuality): number {
  switch (quality) {
    case "low":
      return 900;
    case "medium":
      return 2400;
    case "high":
      return 4800;
  }
}

/** Drops to draw: none in dry weather, so the pass costs nothing yet never has to recompile. */
export function visibleRainCount(quality: GraphicsQuality, rain: number): number {
  return rain < MIN_VISIBLE_RAIN ? 0 : Math.round(rainCountForQuality(quality) * Math.min(1, rain));
}

function deterministicUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

const VERTEX = /* glsl */ `
attribute vec4 aDrop;
uniform vec3 uShift;
uniform vec3 uVelocity;
uniform float uPixelM;
varying float vAlpha;
varying float vAcross;
varying vec3 vWorld;
void main() {
  vec3 box = vec3(${BOX_XZ_M.toFixed(1)}, ${BOX_Y_M.toFixed(1)}, ${BOX_XZ_M.toFixed(1)});
  float pace = 0.85 + 0.3 * aDrop.w;
  vec3 local = mod(aDrop.xyz * box + uShift * vec3(1.0, pace, 1.0) - cameraPosition, box) - 0.5 * box;
  vec3 along = normalize(vec3(uVelocity.x, uVelocity.y * pace, uVelocity.z));
  float dist = length(local);
  // One exposure's worth of travel.
  float streakM = 0.45 + 0.35 * aDrop.w;
  vec3 across = normalize(cross(along, local / max(dist, 0.1)) + vec3(1e-5));
  float halfWidthM = max(0.0022, 0.75 * uPixelM * dist);
  vWorld = cameraPosition + local + along * (position.y - 0.5) * streakM + across * position.x * halfWidthM;
  vAcross = position.x;
  // Nothing passes right in front of the lens, and the box has no visible walls.
  float nearFade = smoothstep(1.6, 5.0, dist);
  float farFade = 1.0 - smoothstep(0.30, 0.5, max(max(abs(local.x), abs(local.z)) / box.x, abs(local.y) / box.y));
  vAlpha = nearFade * farFade * min(1.0, 0.0060 / halfWidthM + 0.45);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform float uRain;
varying float vAlpha;
varying float vAcross;
varying vec3 vWorld;
${SKY_GLSL}
void main() {
  // A drop bends the bright sky behind and above it towards the eye.
  vec3 dir = normalize(vWorld - cameraPosition);
  vec3 light = 1.9 * skyRadiance(normalize(vec3(dir.x, abs(dir.y) + 0.05, dir.z))) + 0.16 * SUN_TINT;
  gl_FragColor = vec4(light, 0.46 * uRain * vAlpha * (1.0 - vAcross * vAcross));
}
`;

function createRain(capacity: number) {
  const geometry = new InstancedBufferGeometry();
  const quad = new Float32Array([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0]);
  geometry.setAttribute("position", new BufferAttribute(quad, 3));
  geometry.setIndex([0, 1, 2, 2, 1, 3]);
  const drops = Float32Array.from({ length: capacity * 4 }, (_, i) => deterministicUnit(i + 1));
  geometry.setAttribute("aDrop", new InstancedBufferAttribute(drops, 4));
  geometry.instanceCount = 0;
  const material = new ShaderMaterial({
    uniforms: {
      ...atmosphereUniforms.uniforms,
      uShift: { value: new Vector3() },
      uVelocity: { value: new Vector3(0, -RAIN_FALL_SPEED_MPS, 0) },
      uPixelM: { value: 0.001 },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.name = "WeatherRain";
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return {
    mesh,
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

type RainMesh = ReturnType<typeof createRain>["mesh"];

/** Wind-slanted rain, simulated in the vertex shader. Always mounted; it draws only in a squall. */
export function WeatherRain() {
  const meshRef = useRef<RainMesh>(null);
  const { mesh } = useDisposable(() => createRain(rainCountForQuality("high")));

  useFrame(({ camera, size, viewport }, delta) => {
    const rain = meshRef.current;
    if (!rain) return;
    const count = visibleRainCount(
      useAppStore.getState().graphicsQuality,
      atmosphereUniforms.uniforms.uRain.value,
    );
    rain.geometry.instanceCount = count;
    if (count === 0) return;

    const dt = Math.min(Math.max(delta, 0), 0.1);
    const { trueWindSpeedMps, trueWindDirRad } = telemetryChannel.getLiveFrame();
    // The bearing says where the wind comes from, so drops are carried the opposite way.
    const drift = 0.5 * Math.max(4, trueWindSpeedMps);
    const velocity = rain.material.uniforms.uVelocity!.value as Vector3;
    const shift = rain.material.uniforms.uShift!.value as Vector3;
    velocity.set(
      -Math.sin(trueWindDirRad) * drift,
      -RAIN_FALL_SPEED_MPS,
      Math.cos(trueWindDirRad) * drift,
    );
    shift.addScaledVector(velocity, dt);
    // Wrapping at whole boxes keeps precision; the vertical pace varies, so it wraps far later.
    shift.x %= BOX_XZ_M;
    shift.z %= BOX_XZ_M;
    if (shift.y < -BOX_Y_M * 400) shift.y = 0;
    const heightPx = Math.max(1, size.height * viewport.dpr);
    rain.material.uniforms.uPixelM!.value = 2 / (camera.projectionMatrix.elements[5]! * heightPx);
  });

  return <primitive ref={meshRef} object={mesh} />;
}
