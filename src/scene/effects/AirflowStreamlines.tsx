import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  ShaderMaterial,
  Vector2,
  type Group,
} from "three";
import type { GraphicsQuality } from "@/contracts";
import { computeRigSailState, getVesselProfile, type MutableSailAerodynamicState } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { applyBoatPose } from "../boat/boatPose";
import { useDisposable } from "../useDisposable";

const SEGMENTS_PER_RIBBON = 36;
const RIBBON_HALF_WIDTH_M = 0.068;
const TIME_WRAP_SEC = 1000;

export function airflowRibbonCountForQuality(quality: GraphicsQuality): number {
  switch (quality) {
    case "low":
      return 4;
    case "medium":
      return 8;
    case "high":
      return 12;
  }
}

export const AIRFLOW_VERTEX_GLSL = /* glsl */ `
attribute vec4 aRibbon; // (s in [0,1], side in {-1,+1}, heightFrac in [0,1], laneIndex)
attribute float aSeed;

uniform float uTime;
uniform vec2 uFlowDir;
uniform float uWindSpeed;
uniform float uCamber;
uniform float uLuff;
uniform float uMainAngle;

varying float vS;
varying float vAcross;
varying float vSeed;
varying float vLeeSide;
varying float vLuff;

void main() {
  float s = aRibbon.x;
  float side = aRibbon.y;
  float heightFrac = aRibbon.z;
  float lane = aRibbon.w;

  // Alternate ribbons between leeward suction side (+1) and windward pressure side (-1).
  float leeSide = mod(lane, 2.0) < 0.5 ? 1.0 : -1.0;
  float leeSign = uCamber >= 0.0 ? 1.0 : -1.0;

  // Stream runs from upstream (-5.4m) past jib & mainsail to downstream wake (+6.4m).
  float alongM = mix(-5.4, 6.4, s);

  // Perpendicular horizontal axis pointing toward leeward side of the flow.
  vec2 perp = vec2(-uFlowDir.y, uFlowDir.x);
  if (dot(perp, vec2(leeSign, 0.0)) < 0.0) {
    perp = -perp;
  }

  // Smooth laminar arch wrapping past the curved sail foil; tighter near mid-mast.
  float foilEnvelope = exp(-pow((s - 0.46) / 0.22, 2.0));
  float heightEnvelope = sin(mix(0.25, 2.85, heightFrac));
  float baseOffset = leeSide > 0.0 ? 0.52 : -0.62;
  float camberDeflect = abs(uCamber) * (leeSide > 0.0 ? 1.05 : 0.35) * foilEnvelope * heightEnvelope;
  float wakeDeflect = smoothstep(0.45, 1.0, s) * sin(uMainAngle) * 0.95 * leeSide;

  // When luffing/pinching in the no-go zone, trailing airflow detaches into wavy turbulence.
  float turbulence =
    uLuff *
    smoothstep(0.32, 0.88, s) *
    (0.24 * sin(s * 22.0 - uTime * 11.0 + aSeed * 6.2831) +
      0.11 * cos(s * 37.0 - uTime * 16.0 - aSeed * 4.0));

  // Taper slightly toward masthead following the triangular sail planform.
  float yBase = mix(2.5, 12.1, heightFrac);
  float verticalWave = 0.12 * sin(s * 6.2831 + aSeed * 6.2831) * heightEnvelope;

  // Anchor around the sail plan center (between jib and main CE in BoatRoot local coords).
  vec2 anchorXZ = vec2(0.0, -0.35 + (heightFrac - 0.5) * 0.6);
  vec2 centerXZ = anchorXZ + uFlowDir * alongM + perp * (baseOffset + camberDeflect + wakeDeflect + turbulence);

  float widthTaper = sin(clamp(s, 0.0, 1.0) * 3.14159265);
  float halfWidth = ${RIBBON_HALF_WIDTH_M.toFixed(4)} * mix(0.45, 1.15, widthTaper);
  vec3 pos = vec3(centerXZ.x, yBase + verticalWave + side * halfWidth, centerXZ.y);

  vS = s;
  vAcross = side;
  vSeed = aSeed;
  vLeeSide = leeSide;
  vLuff = uLuff;

  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

export const AIRFLOW_FRAGMENT_GLSL = /* glsl */ `
uniform float uTime;
uniform float uWindSpeed;
uniform float uOpacity;

varying float vS;
varying float vAcross;
varying float vSeed;
varying float vLeeSide;
varying float vLuff;

void main() {
  if (uOpacity <= 0.005) discard;

  // Animated luminous comet pulses traveling smoothly downstream with apparent wind speed.
  float flowRate = mix(0.55, 2.35, clamp(uWindSpeed / 16.0, 0.0, 1.0));
  float phase = fract(vS * 1.85 - uTime * flowRate + vSeed);
  // Crisp bright leading head with soft fading laminar tail.
  float tail = smoothstep(0.05, 0.78, phase) * (1.0 - smoothstep(0.78, 0.99, phase));
  float head = smoothstep(0.72, 0.86, phase) * (1.0 - smoothstep(0.86, 0.97, phase));

  // Soft ribbon cross-section and smooth upstream/downstream fade.
  float acrossCore = 1.0 - smoothstep(0.0, 1.0, abs(vAcross));
  float endsFade = smoothstep(0.0, 0.16, vS) * (1.0 - smoothstep(0.80, 1.0, vS));

  // Leeward accelerated flow glows crisp cyan; windward pressure flow is softer ice-white; heavy luff warms subtly.
  vec3 laminarColor = vLeeSide > 0.0 ? vec3(0.28, 0.86, 1.08) : vec3(0.78, 0.92, 1.04);
  vec3 stallTint = vec3(1.0, 0.68, 0.42);
  vec3 baseColor = mix(laminarColor, stallTint, smoothstep(0.45, 0.95, vLuff) * 0.55);
  vec3 color = mix(baseColor, vec3(0.96, 0.99, 1.08), head * 0.65);

  float alpha = (0.14 + 0.58 * tail + 0.34 * head) * acrossCore * endsFade * uOpacity;
  if (alpha < 0.01) discard;

  gl_FragColor = vec4(color, clamp(alpha, 0.0, 0.82));
  #include <colorspace_fragment>
}
`;

function createAirflowGeometry(ribbonCount: number): BufferGeometry {
  const vertsPerRibbon = (SEGMENTS_PER_RIBBON + 1) * 2;
  const totalVerts = ribbonCount * vertsPerRibbon;
  const positions = new Float32Array(totalVerts * 3);
  const ribbons = new Float32Array(totalVerts * 4);
  const seeds = new Float32Array(totalVerts);
  const indices: number[] = [];

  for (let r = 0; r < ribbonCount; r++) {
    const heightFrac = (r + 0.5) / ribbonCount;
    const seed = (((r * 0.61803398875 + 0.17) % 1) + 1) % 1;
    const baseVert = r * vertsPerRibbon;

    for (let i = 0; i <= SEGMENTS_PER_RIBBON; i++) {
      const s = i / SEGMENTS_PER_RIBBON;
      const v0 = baseVert + i * 2;
      const v1 = v0 + 1;

      ribbons[v0 * 4] = s;
      ribbons[v0 * 4 + 1] = -1;
      ribbons[v0 * 4 + 2] = heightFrac;
      ribbons[v0 * 4 + 3] = r;

      ribbons[v1 * 4] = s;
      ribbons[v1 * 4 + 1] = 1;
      ribbons[v1 * 4 + 2] = heightFrac;
      ribbons[v1 * 4 + 3] = r;

      seeds[v0] = seed;
      seeds[v1] = seed;

      if (i < SEGMENTS_PER_RIBBON) {
        indices.push(v0, v1, v0 + 2, v1, v1 + 2, v0 + 2);
      }
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aRibbon", new BufferAttribute(ribbons, 4));
  geometry.setAttribute("aSeed", new BufferAttribute(seeds, 1));
  geometry.setIndex(indices);
  return geometry;
}

function createAirflowMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFlowDir: { value: new Vector2(0, 1) },
      uWindSpeed: { value: 0 },
      uCamber: { value: 0 },
      uLuff: { value: 0 },
      uMainAngle: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: AIRFLOW_VERTEX_GLSL,
    fragmentShader: AIRFLOW_FRAGMENT_GLSL,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
  });
}

function createAirflowAssets(count: number) {
  const geometry = createAirflowGeometry(count);
  const material = createAirflowMaterial();
  return {
    geometry,
    material,
    syncUniforms(
      timeSec: number,
      awaRad: number,
      windSpeedMps: number,
      camber: number,
      luff: number,
      mainAngleRad: number,
      opacity: number,
    ) {
      const u = material.uniforms;
      u.uTime!.value = timeSec;
      // Wind coming from (+sin(AWA), -cos(AWA)) blows airflow toward (-sin(AWA), +cos(AWA)).
      (u.uFlowDir!.value as Vector2).set(-Math.sin(awaRad), Math.cos(awaRad));
      u.uWindSpeed!.value = Math.min(windSpeedMps, 30);
      u.uCamber!.value = camber;
      u.uLuff!.value = luff;
      u.uMainAngle!.value = mainAngleRad;
      u.uOpacity!.value = opacity;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

function AirflowRibbons({ count }: { readonly count: number }) {
  const rootRef = useRef<Group>(null);
  const assets = useDisposable(() => createAirflowAssets(count), [count]);

  const scratchRef = useRef<{
    timeSec: number;
    camberSmooth: number;
    luffSmooth: number;
    aero: MutableSailAerodynamicState;
  }>({
    timeSec: 0,
    camberSmooth: 0,
    luffSmooth: 0,
    aero: { mainFill: 0, mainLuff: 0, jibFill: 0, jibLuff: 0 },
  });

  useFrame((_, delta) => {
    const root = rootRef.current;
    if (!root) return;

    const dt = Number.isFinite(delta) && delta > 0 ? Math.min(delta, 0.1) : 0;
    const frame = telemetryChannel.getLiveFrame();
    const { vesselProfileId } = useAppStore.getState();
    const vessel = getVesselProfile(vesselProfileId);
    const scratch = scratchRef.current;

    applyBoatPose(root, frame);
    root.scale.setScalar(vessel.visualScale);

    const aws = Number.isFinite(frame.apparentWindSpeedMps)
      ? Math.max(0, frame.apparentWindSpeedMps)
      : 0;
    const awa = Number.isFinite(frame.apparentWindAngleRad) ? frame.apparentWindAngleRad : 0;

    computeRigSailState(
      awa,
      aws,
      frame.mainSailAngleRad,
      frame.jibSailAngleRad,
      vessel.noGoRad,
      scratch.aero,
    );

    const smooth = 1 - Math.exp(-dt / 0.25);
    scratch.camberSmooth += (scratch.aero.mainFill - scratch.camberSmooth) * smooth;
    scratch.luffSmooth += (scratch.aero.mainLuff - scratch.luffSmooth) * smooth;
    scratch.timeSec = (scratch.timeSec + dt) % TIME_WRAP_SEC;

    const mainAngle = Number.isFinite(frame.mainSailAngleRad) ? frame.mainSailAngleRad : 0;
    // Fade smoothly out in dead calm (< 0.8 m/s) so streamlines never hover over still air.
    const windFade = aws <= 0.6 ? 0 : Math.min(1, (aws - 0.6) / 3.0);
    assets.syncUniforms(
      scratch.timeSec,
      awa,
      aws,
      scratch.camberSmooth,
      scratch.luffSmooth,
      mainAngle,
      windFade * 0.88,
    );
  });

  return (
    <group ref={rootRef} name="AirflowStreamlinesRoot">
      <mesh
        geometry={assets.geometry}
        material={assets.material}
        frustumCulled={false}
        renderOrder={6}
      />
    </group>
  );
}

/**
 * Dynamic GPU-animated luminous airflow streamlines curving past the mainsail and jib
 * along live apparent wind, sail camber, and luff state. Scaled by graphicsQuality.
 */
export function AirflowStreamlines() {
  const visible = useAppStore((state) => state.layers.airflow);
  const quality = useAppStore((state) => state.graphicsQuality);
  if (!visible) return null;
  return <AirflowRibbons key={quality} count={airflowRibbonCountForQuality(quality)} />;
}
