import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, DoubleSide, ShaderMaterial, Vector2 } from "three";
import type { VesselProfile } from "@/contracts";
import {
  computeOptimalVmgAngles,
  getVesselProfile,
  normalizeAngle2Pi,
  shortestAngleDelta,
} from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { WAVE_GLSL, oceanWaves } from "../ocean/waveUniforms";
import { atmosphereUniforms } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";

export const BOW_ARC_INNER_RADIUS_M = 8.4;
export const BOW_ARC_RING_RADIUS_M = 11.8;
export const BOW_ARC_OUTER_RADIUS_M = 13.6;
const RING_SEGMENTS = 128;

export interface TacticalArcBearings {
  noGoCenterRad: number;
  noGoHalfRad: number;
  upwindTwaRad: number;
  downwindTwaRad: number;
  upwindPortRad: number;
  upwindStbdRad: number;
  downwindPortRad: number;
  downwindStbdRad: number;
  headingRad: number;
  inNoGoZone: boolean;
  cachedVesselId: string;
  cachedTwsBucket: number;
}

export function createTacticalArcBearings(): TacticalArcBearings {
  return {
    noGoCenterRad: 0,
    noGoHalfRad: 0,
    upwindTwaRad: 0,
    downwindTwaRad: 0,
    upwindPortRad: 0,
    upwindStbdRad: 0,
    downwindPortRad: 0,
    downwindStbdRad: 0,
    headingRad: 0,
    inNoGoZone: false,
    cachedVesselId: "",
    cachedTwsBucket: -1,
  };
}

/**
 * Computes exact tactical bow-arc sector & optimal VMG target bearings in-place.
 * Caches `(upwindTwaRad, downwindTwaRad)` by `(vessel.id, Math.round(clampedTws * 4))` so
 * steady-state 60fps `useFrame` execution is strictly O(1) with zero heap allocations.
 */
export function computeTacticalArcBearingsInto(
  out: TacticalArcBearings,
  trueWindDirRad: number,
  headingRad: number,
  vessel: VesselProfile,
  trueWindSpeedMps: number,
): TacticalArcBearings {
  const windDir = normalizeAngle2Pi(Number.isFinite(trueWindDirRad) ? trueWindDirRad : 0);
  const heading = normalizeAngle2Pi(Number.isFinite(headingRad) ? headingRad : 0);
  const clampedTws = Math.max(2, Number.isFinite(trueWindSpeedMps) ? trueWindSpeedMps : 2);
  const twsBucket = Math.round(clampedTws * 4);
  if (out.cachedVesselId !== vessel.id || out.cachedTwsBucket !== twsBucket) {
    const optimal = computeOptimalVmgAngles(vessel, twsBucket / 4);
    out.upwindTwaRad = optimal.upwindTwaRad;
    out.downwindTwaRad = optimal.downwindTwaRad;
    out.cachedVesselId = vessel.id;
    out.cachedTwsBucket = twsBucket;
  }
  const noGoHalf = Math.max(0.1, vessel.noGoRad);

  out.noGoCenterRad = windDir;
  out.noGoHalfRad = noGoHalf;
  out.upwindPortRad = normalizeAngle2Pi(windDir - out.upwindTwaRad);
  out.upwindStbdRad = normalizeAngle2Pi(windDir + out.upwindTwaRad);
  out.downwindPortRad = normalizeAngle2Pi(windDir - out.downwindTwaRad);
  out.downwindStbdRad = normalizeAngle2Pi(windDir + out.downwindTwaRad);
  out.headingRad = heading;
  out.inNoGoZone = Math.abs(shortestAngleDelta(windDir, heading)) < noGoHalf;
  return out;
}

const BOW_ARC_VERTEX = /* glsl */ `
uniform vec2 uBoatXZ;
uniform float uLift;

varying vec2 vLocalXZ;
varying float vDistance;

${WAVE_GLSL}

void main() {
  vLocalXZ = position.xz;
  vec2 worldXZ = position.xz + uBoatXZ;
  float y = waveElevation(worldXZ - uWaveCenter) + uLift;
  vec4 eye = viewMatrix * vec4(worldXZ.x, y, worldXZ.y, 1.0);
  vDistance = length(eye.xyz);
  gl_Position = projectionMatrix * eye;
}
`;

const BOW_ARC_FRAGMENT = /* glsl */ `
uniform float uWindDir;
uniform float uHeading;
uniform float uNoGoHalf;
uniform float uUpwindTwa;
uniform float uDownwindTwa;
uniform float uInNoGo;
uniform float uOpacity;
uniform float uTime;
uniform float uFogDensity;

varying vec2 vLocalXZ;
varying float vDistance;

float wrapSignedAngle(float a) {
  return atan(sin(a), cos(a));
}

void main() {
  if (uOpacity <= 0.005) discard;

  float r = length(vLocalXZ);
  if (r < ${BOW_ARC_INNER_RADIUS_M.toFixed(2)} || r > ${BOW_ARC_OUTER_RADIUS_M.toFixed(2)}) discard;

  // Bearing clockwise from North (-Z): matches vela-sim locked world coordinates.
  float bearing = atan(vLocalXZ.x, -vLocalXZ.y);
  float relWind = wrapSignedAngle(bearing - uWindDir);
  float absWind = abs(relWind);
  float relHeading = wrapSignedAngle(bearing - uHeading);
  float absHeading = abs(relHeading);

  float ringR = ${BOW_ARC_RING_RADIUS_M.toFixed(2)};
  vec3 color = vec3(0.0);
  float alpha = 0.0;

  // 1. Subtle 360° glass compass rail ring with 30° degree ticks.
  float railMask = 1.0 - smoothstep(0.04, 0.14, abs(r - ringR));
  float degStep = abs(wrapSignedAngle(relWind * 12.0)) / 12.0;
  float minorTick = (1.0 - smoothstep(0.008, 0.016, degStep)) *
    smoothstep(ringR - 0.32, ringR - 0.24, r) * (1.0 - smoothstep(ringR + 0.18, ringR + 0.28, r));
  vec3 railColor = vec3(0.58, 0.78, 0.92);
  float railAlpha = max(railMask * 0.24, minorTick * 0.28);
  color = railColor;
  alpha = railAlpha;

  // 2. Crimson translucent No-Go Zone sector (±vessel.noGoRad around trueWindDirRad).
  float noGoInner = 9.0;
  float noGoRadial = smoothstep(noGoInner, noGoInner + 0.4, r) * (1.0 - smoothstep(ringR - 0.05, ringR + 0.08, r));
  float noGoAngular = 1.0 - smoothstep(uNoGoHalf - 0.015, uNoGoHalf + 0.015, absWind);
  float noGoEdge = (1.0 - smoothstep(0.008, 0.022, abs(absWind - uNoGoHalf))) * noGoRadial;
  float noGoArcRim = (1.0 - smoothstep(0.04, 0.16, abs(r - ringR))) * noGoAngular;
  // Subtle diagonal tactical hatching inside the no-go zone.
  float hatch = 0.78 + 0.22 * smoothstep(0.45, 0.65, fract((relWind * 18.0 + r * 1.15) - uTime * 0.25));
  float noGoPulse = mix(1.0, 1.18 + 0.14 * sin(uTime * 5.0), uInNoGo);
  float radialGrad = mix(0.28, 1.0, clamp((r - noGoInner) / (ringR - noGoInner), 0.0, 1.0));
  float noGoFillAlpha = noGoRadial * noGoAngular * radialGrad * hatch * 0.26 * noGoPulse;
  float noGoAccentAlpha = max(noGoEdge * 0.65, noGoArcRim * 0.72) * noGoPulse;
  float noGoAlpha = max(noGoFillAlpha, noGoAccentAlpha);
  vec3 crimson = vec3(0.96, 0.25, 0.37);
  if (noGoAlpha > 0.001) {
    color = mix(color, crimson, clamp(noGoAlpha * 1.6, 0.0, 1.0));
    alpha = max(alpha, noGoAlpha);
  }

  // 3. Bright Cyan Optimal Upwind Target VMG angle ticks (±uUpwindTwa from trueWindDirRad).
  float upwindDist = abs(absWind - uUpwindTwa);
  float upwindTick =
    (1.0 - smoothstep(0.012, 0.028, upwindDist)) *
    smoothstep(ringR - 0.75, ringR - 0.55, r) *
    (1.0 - smoothstep(ringR + 0.85, ringR + 1.05, r));
  float upwindWing =
    (1.0 - smoothstep(0.018, 0.045, abs(upwindDist - max(0.0, (ringR + 0.75 - r) * 0.035)))) *
    smoothstep(ringR + 0.1, ringR + 0.2, r) *
    (1.0 - smoothstep(ringR + 0.75, ringR + 0.9, r));
  float upwindAlpha = max(upwindTick * 0.92, upwindWing * 0.68);
  vec3 cyan = vec3(0.14, 0.88, 0.98);
  if (upwindAlpha > 0.001) {
    color = mix(color, cyan, clamp(upwindAlpha * 1.4, 0.0, 1.0));
    alpha = max(alpha, upwindAlpha);
  }

  // 4. Soft Aqua Optimal Downwind Target VMG angle ticks (±uDownwindTwa from trueWindDirRad).
  float downwindDist = abs(absWind - uDownwindTwa);
  float downwindTick =
    (1.0 - smoothstep(0.010, 0.024, downwindDist)) *
    smoothstep(ringR - 0.45, ringR - 0.28, r) *
    (1.0 - smoothstep(ringR + 0.58, ringR + 0.74, r));
  vec3 aqua = vec3(0.28, 0.76, 0.98);
  if (downwindTick > 0.001) {
    float dwAlpha = downwindTick * 0.78;
    color = mix(color, aqua, clamp(dwAlpha * 1.4, 0.0, 1.0));
    alpha = max(alpha, dwAlpha);
  }

  // 5. Crisp White Current Boat Heading Pointer (chevron at bearing == uHeading).
  float ptrStart = ringR - 0.45;
  float ptrEnd = ringR + 1.45;
  float ptrT = clamp((r - ptrStart) / (ptrEnd - ptrStart), 0.0, 1.0);
  float ptrHalfWidth = mix(0.052, 0.004, ptrT);
  float headingPointer =
    (1.0 - smoothstep(ptrHalfWidth, ptrHalfWidth + 0.012, absHeading)) *
    smoothstep(ptrStart - 0.08, ptrStart + 0.08, r) *
    (1.0 - smoothstep(ptrEnd - 0.08, ptrEnd + 0.08, r));
  if (headingPointer > 0.001) {
    color = mix(color, vec3(0.98, 0.99, 1.0), headingPointer);
    alpha = max(alpha, headingPointer * 0.96);
  }

  float haze = exp(-pow(uFogDensity * vDistance, 2.0));
  float finalAlpha = alpha * uOpacity * haze;
  if (finalAlpha < 0.01) discard;

  gl_FragColor = vec4(color, clamp(finalAlpha, 0.0, 0.92));
  #include <colorspace_fragment>
}
`;

function createBowArcGeometry(): BufferGeometry {
  const radialRings = 3; // inner, mid-rail, outer for smooth wave draping across the 5.2m band
  const cols = RING_SEGMENTS + 1;
  const radii = [BOW_ARC_INNER_RADIUS_M, BOW_ARC_RING_RADIUS_M, BOW_ARC_OUTER_RADIUS_M];
  const positions = new Float32Array(radialRings * cols * 3);
  const indices: number[] = [];

  for (let row = 0; row < radialRings; row++) {
    const r = radii[row]!;
    for (let col = 0; col < cols; col++) {
      const angle = (col / RING_SEGMENTS) * Math.PI * 2;
      const idx = (row * cols + col) * 3;
      positions[idx] = Math.sin(angle) * r;
      positions[idx + 1] = 0;
      positions[idx + 2] = -Math.cos(angle) * r;
      if (row < radialRings - 1 && col < RING_SEGMENTS) {
        const a = row * cols + col;
        const b = a + cols;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  return geometry;
}

function createBowArcMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      ...oceanWaves.uniforms,
      uFogDensity: atmosphereUniforms.uniforms.uFogDensity,
      uBoatXZ: { value: new Vector2(0, 0) },
      uLift: { value: 0.16 },
      uWindDir: { value: 0 },
      uHeading: { value: 0 },
      uNoGoHalf: { value: 0.65 },
      uUpwindTwa: { value: 0.78 },
      uDownwindTwa: { value: 2.55 },
      uInNoGo: { value: 0 },
      uOpacity: { value: 0.88 },
    },
    vertexShader: BOW_ARC_VERTEX,
    fragmentShader: BOW_ARC_FRAGMENT,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
}

function createBowArcAssets() {
  const geometry = createBowArcGeometry();
  const material = createBowArcMaterial();
  return {
    geometry,
    material,
    syncUniforms(boatX: number, boatZ: number, bearings: TacticalArcBearings, opacity: number) {
      const u = material.uniforms;
      (u.uBoatXZ!.value as Vector2).set(boatX, boatZ);
      u.uWindDir!.value = bearings.noGoCenterRad;
      u.uHeading!.value = bearings.headingRad;
      u.uNoGoHalf!.value = bearings.noGoHalfRad;
      u.uUpwindTwa!.value = bearings.upwindTwaRad;
      u.uDownwindTwa!.value = bearings.downwindTwaRad;
      u.uInNoGo!.value = bearings.inNoGoZone ? 1 : 0;
      u.uOpacity!.value = opacity;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

function TacticalBowArcMesh() {
  const assets = useDisposable(createBowArcAssets);

  const bearingsRef = useRef<ReturnType<typeof createTacticalArcBearings> | null>(null);

  useFrame(() => {
    const bearingsBuf = (bearingsRef.current ??= createTacticalArcBearings());
    const frame = telemetryChannel.getLiveFrame();
    const state = useAppStore.getState();
    const vessel = getVesselProfile(state.vesselProfileId);
    const windDirRad =
      state.mode === "simulation" || state.mode === "training"
        ? state.wind.trueWindDirRad
        : frame.trueWindDirRad;
    const windSpeedMps =
      state.mode === "simulation" || state.mode === "training"
        ? state.wind.trueWindSpeedMps
        : frame.trueWindSpeedMps;

    const bearings = computeTacticalArcBearingsInto(
      bearingsBuf,
      windDirRad,
      frame.headingRad,
      vessel,
      windSpeedMps,
    );

    assets.syncUniforms(frame.x, frame.z, bearings, windSpeedMps < 0.35 ? 0.35 : 0.9);
  });

  return (
    <mesh
      name="TacticalBowArcMesh"
      geometry={assets.geometry}
      material={assets.material}
      frustumCulled={false}
      renderOrder={3}
    />
  );
}

/**
 * Wave-draped translucent AR bow arc showing the crimson No-Go Zone sector,
 * optimal upwind/downwind VMG target angle ticks, and live boat heading pointer.
 */
export function TacticalBowArc() {
  const visible = useAppStore((state) => state.layers.bowArc);
  return visible ? <TacticalBowArcMesh /> : null;
}
