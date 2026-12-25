import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  MathUtils,
  PlaneGeometry,
  ShaderMaterial,
  SphereGeometry,
  type Group,
  type Mesh,
} from "three";
import { DEG_TO_RAD } from "@/contracts";
import { normalizeAnglePi, shortestAngleDelta } from "@/domain";
import { telemetryChannel } from "@/store";
import { SKY_GLSL, atmosphereUniforms } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";
import { createHardwareMaterial, finishPart, mergeParts } from "./hardware";
import type { Point } from "./sailGeometry";

const CARBON = "#1e293b";
const STEEL = "#d4dce2";
const WINDEX_DAMP_RATE = 10;
const ENSIGN_DAMP_RATE = 5.5;
const ENSIGN_TIME_WRAP_SEC = Math.PI * 2000;
const REFERENCE_TAB_ANGLE_RAD = 35 * DEG_TO_RAD;

/**
 * Converts apparent wind angle (AWA > 0 = wind coming from starboard +X, 0 = head-to-wind -Z)
 * into right-handed Y rotation so a vane pointing along -Z aims directly INTO the apparent wind.
 */
export function computeWindexTargetYawRad(apparentWindAngleRad: number): number {
  if (!Number.isFinite(apparentWindAngleRad)) return 0;
  return normalizeAnglePi(-apparentWindAngleRad);
}

/**
 * Converts apparent wind angle into right-handed Y rotation so a stern flag streaming along +Z
 * trails cleanly DOWNWIND away from the apparent wind source.
 */
export function computeEnsignTargetYawRad(apparentWindAngleRad: number): number {
  if (!Number.isFinite(apparentWindAngleRad)) return 0;
  return normalizeAnglePi(-apparentWindAngleRad);
}

function createWindexAssets() {
  const referenceTab = (side: 1 | -1) =>
    finishPart(
      new BoxGeometry(0.01, 0.012, 0.24)
        .translate(0, 0, 0.12)
        .rotateY(side * REFERENCE_TAB_ANGLE_RAD)
        .translate(0, 0.34, 0),
      "#ef4444",
      "paint",
    );
  const stand = mergeParts([
    finishPart(new CylinderGeometry(0.006, 0.009, 0.44, 8).translate(0, 0.22, 0), CARBON, "carbon"),
    referenceTab(1),
    referenceTab(-1),
  ]);
  const vane = mergeParts([
    finishPart(new BoxGeometry(0.012, 0.012, 0.34).translate(0, 0, 0.04), CARBON, "carbon"),
    finishPart(
      new ConeGeometry(0.034, 0.12, 8).rotateX(-Math.PI / 2).translate(0, 0, -0.18),
      "#f97316",
      "paint",
    ),
    finishPart(new BoxGeometry(0.008, 0.085, 0.16).translate(0, 0.01, 0.22), "#f97316", "paint"),
  ]);
  const material = createHardwareMaterial();
  return {
    stand,
    vane,
    material,
    dispose() {
      stand.dispose();
      vane.dispose();
      material.dispose();
    },
  };
}

/**
 * Masthead Windex wind vane with classic ±35° close-hauled reference tabs.
 * Pivots smoothly into the live apparent wind with zero per-frame allocations.
 */
export function MastheadWindex({ position }: { readonly position: Point }) {
  const vaneRef = useRef<Mesh>(null);
  const yawRef = useRef(0);
  const assets = useDisposable(createWindexAssets);

  useFrame((_, delta) => {
    const vane = vaneRef.current;
    if (!vane) return;
    const dt = Number.isFinite(delta) && delta > 0 ? Math.min(delta, 0.1) : 0;
    const target = computeWindexTargetYawRad(telemetryChannel.getLiveFrame().apparentWindAngleRad);
    const step = shortestAngleDelta(yawRef.current, target);
    yawRef.current = normalizeAnglePi(
      yawRef.current + step * (1 - Math.exp(-WINDEX_DAMP_RATE * dt)),
    );
    vane.rotation.y = yawRef.current;
  });

  return (
    <group name="MastheadWindex" position={[...position]}>
      <mesh geometry={assets.stand} material={assets.material} />
      <mesh
        ref={vaneRef}
        position={[0, 0.43, 0]}
        geometry={assets.vane}
        material={assets.material}
      />
    </group>
  );
}

const ENSIGN_VERTEX = /* glsl */ `
uniform float uPhase;
uniform float uWindStrength;
varying vec2 vUv;
varying vec3 vWorld;
varying vec3 vNormalWorld;
void main() {
  vUv = uv;
  float u = uv.x; // 0 at hoist staff -> 1 at fly edge
  float amp = mix(0.015, 0.085, uWindStrength) * u * (0.4 + 0.6 * u);
  float wave = sin(u * 9.5 - uPhase) * amp
    + 0.35 * sin(u * 17.0 + uv.y * 4.5 - uPhase * 1.45) * amp;
  // Subtle gravity droop when wind is very light
  float droop = -(1.0 - uWindStrength) * 0.14 * u * u;
  vec3 pos = position + vec3(wave, droop, 0.0);
  // Analytic tangent derivative for soft cloth shading
  float dwdx = cos(u * 9.5 - uPhase) * 9.5 * amp;
  vec3 localNormal = normalize(vec3(1.0, 0.0, -dwdx * 0.55));
  vec4 world = modelMatrix * vec4(pos, 1.0);
  vWorld = world.xyz;
  vNormalWorld = normalize(mat3(modelMatrix) * localNormal);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const ENSIGN_FRAGMENT = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorld;
varying vec3 vNormalWorld;
${SKY_GLSL}
void main() {
  // Classic nautical yacht burgee / ensign: deep navy field, crimson fly trim, warm gold bar.
  vec3 navy = vec3(0.055, 0.145, 0.30);
  vec3 crimson = vec3(0.74, 0.13, 0.15);
  vec3 gold = vec3(0.92, 0.72, 0.24);
  vec3 cloth = navy;
  float centerBand = smoothstep(0.38, 0.41, vUv.y) * (1.0 - smoothstep(0.59, 0.62, vUv.y));
  float canton = step(vUv.x, 0.36) * step(0.52, vUv.y);
  cloth = mix(cloth, crimson, centerBand);
  cloth = mix(cloth, gold, smoothstep(0.35, 0.37, vUv.y) * (1.0 - smoothstep(0.40, 0.42, vUv.y)));
  cloth = mix(cloth, gold, smoothstep(0.58, 0.60, vUv.y) * (1.0 - smoothstep(0.63, 0.65, vUv.y)));
  cloth = mix(cloth, crimson, canton * 0.85);
  // Subtle white canton star-cross accent
  float crossH = canton * step(0.72, vUv.y) * step(vUv.y, 0.79);
  float crossV = canton * step(0.15, vUv.x) * step(vUv.x, 0.21);
  cloth = mix(cloth, vec3(0.95, 0.96, 0.98), clamp(crossH + crossV, 0.0, 1.0));

  vec3 toEye = cameraPosition - vWorld;
  float dist = max(length(toEye), 1e-4);
  vec3 view = toEye / dist;
  vec3 normal = normalize(vNormalWorld);
  if (dot(normal, view) < 0.0) normal = -normal;

  float ndotl = max(dot(normal, SUN_DIR), 0.0);
  float backlit = max(-dot(normal, SUN_DIR), 0.0) * 0.42;
  vec3 sun = SUN_TINT * (uSunIntensity / 3.14159265);
  vec3 lit = cloth * (sun * (ndotl + backlit) + skyIrradiance(normal));
  gl_FragColor = vec4(applyHaze(lit, view, dist), 1.0);
}
`;

function createEnsignAssets() {
  const staff = mergeParts([
    finishPart(new CylinderGeometry(0.011, 0.014, 1.08, 10).translate(0, 0.54, 0), STEEL, "steel"),
    finishPart(new SphereGeometry(0.02, 10, 8).translate(0, 1.09, 0), STEEL, "steel"),
  ]);
  const staffMat = createHardwareMaterial();

  // Plane lies in x = 0 extending from z = 0 (hoist) to z = +0.62 (fly edge)
  const flag = new PlaneGeometry(0.62, 0.38, 12, 4);
  flag.rotateY(-Math.PI / 2);
  flag.translate(0, 0, 0.31);

  const uPhase = { value: 0 };
  const uWindStrength = { value: 0.5 };
  const flagMat = new ShaderMaterial({
    uniforms: {
      ...atmosphereUniforms.uniforms,
      uPhase,
      uWindStrength,
    },
    vertexShader: ENSIGN_VERTEX,
    fragmentShader: ENSIGN_FRAGMENT,
    side: DoubleSide,
  });

  const all = [staff, staffMat, flag, flagMat];
  return {
    staff,
    staffMat,
    flag,
    flagMat,
    advance(windStrength: number, dt: number) {
      uWindStrength.value = windStrength;
      const freq = 5.0 + 10.5 * windStrength;
      uPhase.value = (uPhase.value + dt * freq) % ENSIGN_TIME_WRAP_SEC;
    },
    dispose() {
      for (const item of all) item.dispose();
    },
  };
}

/**
 * Animated stern yacht ensign mounted on a raked stainless pushpit staff.
 * Streams downwind with wind-speed-modulated vertex ripple and zero per-frame allocations.
 */
export function SternEnsign({
  position,
  scale,
}: {
  readonly position: Point;
  readonly scale: number;
}) {
  const flagPivotRef = useRef<Group>(null);
  const yawRef = useRef(0);
  const strengthRef = useRef(0.5);
  const assets = useDisposable(createEnsignAssets);

  useFrame((_, delta) => {
    const dt = Number.isFinite(delta) && delta > 0 ? Math.min(delta, 0.1) : 0;
    const frame = telemetryChannel.getLiveFrame();
    const targetStrength = MathUtils.clamp(frame.apparentWindSpeedMps / 12, 0.08, 1);
    strengthRef.current = MathUtils.damp(strengthRef.current, targetStrength, 4, dt);
    assets.advance(strengthRef.current, dt);

    const pivot = flagPivotRef.current;
    if (!pivot) return;
    const targetYaw = computeEnsignTargetYawRad(frame.apparentWindAngleRad);
    const step = shortestAngleDelta(yawRef.current, targetYaw);
    yawRef.current = normalizeAnglePi(
      yawRef.current + step * (1 - Math.exp(-ENSIGN_DAMP_RATE * dt)),
    );
    pivot.rotation.y = yawRef.current;
  });

  return (
    <group name="SternEnsign" position={[...position]} rotation={[0.26, 0, 0]} scale={scale}>
      <mesh geometry={assets.staff} material={assets.staffMat} castShadow />
      <group ref={flagPivotRef} position={[0, 0.86, 0]} rotation={[-0.26, 0, 0]}>
        <mesh geometry={assets.flag} material={assets.flagMat} />
      </group>
    </group>
  );
}
