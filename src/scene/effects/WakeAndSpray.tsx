import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  Object3D,
  ShaderMaterial,
  Vector3,
  type BufferGeometry,
  type IUniform,
  type Points,
  type Texture,
} from "three";
import { BOAT_RIG_DIMENSIONS, type CanonicalTelemetryFrame } from "@/contracts";
import { createWaveFieldSampler, type WaveSlopeTarget } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { TEXTURE_ASSETS } from "../assets";
import { BLACK_TEXEL, TextureUniform } from "../TextureUniform";
import { useDisposable } from "../useDisposable";
import { applyBoatPose } from "../boat/boatPose";
import { WAVE_GLSL, oceanWaves, resolveEffectiveSeaState } from "../ocean/waveUniforms";
import { SKY_GLSL, atmosphereUniforms } from "../sky/atmosphere";
import { SprayPool, WakeRibbon } from "./wakeBuffers";
import { computeSprayEmissionRate } from "./wakeMath";

const WAKE_ROWS = 256;
const WAKE_LIFE_SEC = 13;
const SPRAY_CAPACITY = 280;
/** Matches the wake: anything longer is a seek or a reset, not a step. */
const SEEK_GAP_SEC = 0.6;
const BOW_SAMPLE_Z_M = BOAT_RIG_DIMENSIONS.bowZ + 0.35;

/** Sunlit foam stays below the bloom threshold, so the wake never glows. */
const FOAM_LIGHT_GLSL = /* glsl */ `
vec3 foamLight() {
  return 0.85 * (skyIrradiance(vec3(0.0, 1.0, 0.0)) + SUN_TINT * 0.4);
}
`;

const WAKE_VERTEX = /* glsl */ `
attribute vec3 aSide;
attribute vec2 aBirth;
attribute float aAcross;
uniform float uTime;
varying vec3 vWorld;
varying float vAcross;
varying float vAge;
varying float vStrength;
${WAVE_GLSL}
void main() {
  float ageSec = max(uTime - aBirth.x, 0.0);
  vAge = min(ageSec / ${WAKE_LIFE_SEC.toFixed(1)}, 1.0);
  vAcross = aAcross;
  vStrength = aBirth.y;
  vec2 xz = position.xz + aSide.xy * aAcross * (1.25 + aSide.z * ageSec);
  vWorld = vec3(xz.x, waveElevation(xz - uWaveCenter) + 0.075, xz.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

const WAKE_FRAGMENT = /* glsl */ `
uniform sampler2D uFoam;
uniform float uTime;
varying vec3 vWorld;
varying float vAcross;
varying float vAge;
varying float vStrength;
${SKY_GLSL}
${FOAM_LIGHT_GLSL}
void main() {
  vec2 drift = vec2(0.021, -0.016) * uTime;
  float coarse = texture2D(uFoam, vWorld.xz / 4.3 + drift).r;
  float fine = texture2D(uFoam, vWorld.zx / 1.7 - drift).r;
  float lace = coarse + 0.7 * fine + 0.45 * texture2D(uFoam, vWorld.xz / 0.83 + drift.yx).r;

  // Ragged edges: the lace itself pushes the outline in and out.
  float across = abs(vAcross) + 0.16 - 0.3 * coarse;
  float rim = 1.0 - smoothstep(0.72, 1.0, across);
  // Churned water behind the transom dies quickly; the two diverging arms carry on.
  float churn = (1.0 - smoothstep(0.1, 0.9, across)) * exp(-9.0 * vAge);
  float arms = smoothstep(0.3, 0.76, across) * exp(-2.2 * vAge);
  float cover = vStrength * rim * (1.0 - vAge) * (1.25 * churn + 0.85 * arms + 0.16);

  float foam = smoothstep(0.95 - cover, 1.75 - cover, lace + 0.42);
  // Under the lace, aerated water shows as a pale green veil.
  float veil = 0.42 * smoothstep(0.0, 0.9, cover);
  float alpha = max(foam * smoothstep(0.0, 0.12, cover), veil);
  vec3 color = mix(foamLight() * vec3(0.30, 0.52, 0.55), foamLight(), foam);

  vec3 toEye = cameraPosition - vWorld;
  float dist = length(toEye);
  gl_FragColor = vec4(applyHaze(color, toEye / dist, dist), alpha);
}
`;

const SPRAY_VERTEX = /* glsl */ `
attribute vec2 aState;
uniform float uViewportHeight;
varying float vAge;
varying float vSeed;
void main() {
  vAge = aState.x;
  vSeed = fract(aState.y * 97.0);
  vec4 eye = viewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * eye;
  // Droplets spread into mist as they fly; spent ones are thrown outside the clip volume.
  float sizeM = aState.y * (0.7 + 0.9 * vAge);
  gl_PointSize = min(0.5 * uViewportHeight * projectionMatrix[1][1] * sizeM / -eye.z, 96.0);
  if (vAge >= 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;

const SPRAY_FRAGMENT = /* glsl */ `
uniform sampler2D uFoam;
varying float vAge;
varying float vSeed;
${SKY_GLSL}
${FOAM_LIGHT_GLSL}
void main() {
  float lace = texture2D(uFoam, gl_PointCoord * 0.3 + vec2(vSeed, vSeed * 7.3)).r;
  // The noise eats into the rim, so droplets tear apart instead of fading as discs.
  float radius = length(gl_PointCoord - 0.5) * 2.0;
  float body = 1.0 - smoothstep(0.25, 0.8, radius + 0.45 * vAge - 0.5 * lace);
  float alpha = body * (0.6 + lace) * (1.0 - vAge * vAge);
  gl_FragColor = vec4(foamLight(), min(alpha, 0.9));
}
`;

function createEffects() {
  const uFoam: IUniform<Texture> = { value: BLACK_TEXEL };
  const wake = new WakeRibbon(WAKE_ROWS);
  const spray = new SprayPool(SPRAY_CAPACITY);
  const wakeMaterial = new ShaderMaterial({
    uniforms: { ...oceanWaves.uniforms, ...atmosphereUniforms.uniforms, uFoam },
    vertexShader: WAKE_VERTEX,
    fragmentShader: WAKE_FRAGMENT,
    transparent: true,
    depthWrite: false,
  });
  const sprayMaterial = new ShaderMaterial({
    uniforms: { ...atmosphereUniforms.uniforms, uFoam, uViewportHeight: { value: 1 } },
    vertexShader: SPRAY_VERTEX,
    fragmentShader: SPRAY_FRAGMENT,
    transparent: true,
    depthWrite: false,
  });
  return {
    uFoam,
    wake,
    spray,
    wakeMaterial,
    sprayMaterial,
    dispose() {
      for (const resource of [wake, spray, wakeMaterial, sprayMaterial]) resource.dispose();
    },
  };
}

function createSprayMotion() {
  const bowWave: Required<WaveSlopeTarget> = {
    elevationM: 0,
    slopeX: 0,
    slopeZ: 0,
    orbitalVelocity: { x: 0, y: 0, z: 0 },
    crestFactor: 0,
  };
  return {
    boat: new Object3D(),
    point: new Vector3(),
    bowPoint: new Vector3(),
    waves: createWaveFieldSampler(),
    bowWave,
    prevBowY: 0,
    hasPrevBowY: false,
    lastTimeSec: 0,
    /** Fraction of a droplet owed to the next frame. */
    owed: 0,
  };
}

type SprayMotion = ReturnType<typeof createSprayMotion>;

/** Throws droplets out and up from both sides of the stem, boosted by bow wave slamming. */
function throwSpray(
  pool: SprayPool,
  motion: SprayMotion,
  frame: CanonicalTelemetryFrame,
  bowSlamMps: number,
): void {
  const { boat, point, bowWave } = motion;
  const slamBoost = Math.min(1, bowSlamMps / 2.2);
  const energy = 0.45 + 0.55 * Math.min(1, frame.sogMps / 4) + 0.65 * slamBoost;
  const starboardX = Math.cos(frame.headingRad);
  const starboardZ = Math.sin(frame.headingRad);
  const minEmitY = bowWave.elevationM + 0.08;
  for (; motion.owed >= 1; motion.owed--) {
    const side = Math.random() < 0.5 ? -1 : 1;
    const aft = Math.random() ** 1.5 * (1.3 + 0.55 * slamBoost);
    boat.localToWorld(point.set(side * (0.06 + 0.3 * aft), 0.18, -5.45 + aft));
    const emitY = Math.max(point.y, minEmitY);
    const outward = side * energy * (0.55 + 1.35 * Math.random());
    pool.emit(
      point.x,
      emitY,
      point.z,
      frame.vx * 0.7 + starboardX * outward,
      energy * (1.3 + 2.15 * Math.random()),
      frame.vz * 0.7 + starboardZ * outward,
      0.42 + (0.45 + 0.32 * slamBoost) * Math.random(),
      0.06 + (0.16 + 0.11 * slamBoost) * Math.random() ** 2,
    );
  }
}

/** Foam trailing from the transom and droplets breaking off the bow. */
export function WakeAndSpray() {
  const effects = useDisposable(createEffects);
  const motionRef = useRef<SprayMotion | null>(null);
  const sprayRef = useRef<Points<BufferGeometry, ShaderMaterial>>(null);
  const { wake, spray, wakeMaterial, sprayMaterial } = effects;

  useFrame(({ gl }) => {
    const motion = (motionRef.current ??= createSprayMotion());
    const frame = telemetryChannel.getLiveFrame();
    const points = sprayRef.current;
    if (points) points.material.uniforms.uViewportHeight!.value = gl.domElement.height;

    // The telemetry clock drives both, so they freeze on pause and keep up at 4x.
    const dtSec = frame.timestampSec - motion.lastTimeSec;
    if (dtSec === 0) return;
    motion.lastTimeSec = frame.timestampSec;
    wake.update(frame);
    if (dtSec < 0 || dtSec > SEEK_GAP_SEC) {
      motion.owed = 0;
      motion.hasPrevBowY = false;
      spray.clear();
      return;
    }
    spray.advance(dtSec);
    applyBoatPose(motion.boat, frame);
    motion.boat.updateMatrixWorld();
    motion.boat.localToWorld(motion.bowPoint.set(0, 0, BOW_SAMPLE_Z_M));

    const bowVy =
      motion.hasPrevBowY && dtSec > 1e-4 ? (motion.bowPoint.y - motion.prevBowY) / dtSec : frame.vy;
    motion.prevBowY = motion.bowPoint.y;
    motion.hasPrevBowY = true;

    const { mode, seaState, activeDataset } = useAppStore.getState();
    motion.waves.sampleInto(
      motion.bowWave,
      motion.bowPoint.x,
      motion.bowPoint.z,
      frame.timestampSec,
      resolveEffectiveSeaState(mode, seaState, activeDataset),
    );
    const bowImmersion = motion.bowWave.elevationM - motion.bowPoint.y;
    const wetContact = Math.max(0, Math.min(1, (bowImmersion + 0.35) / 0.55));
    const bowSlamMps = Math.max(0, motion.bowWave.orbitalVelocity.y - bowVy) * wetContact;

    motion.owed +=
      dtSec * computeSprayEmissionRate(frame.sogMps, frame.waveHeightM, frame.pitchRad, bowSlamMps);
    throwSpray(spray, motion, frame, bowSlamMps);
  });

  return (
    <>
      <mesh
        geometry={wake.geometry}
        material={wakeMaterial}
        frustumCulled={false}
        renderOrder={1}
      />
      <points
        ref={sprayRef}
        geometry={spray.geometry}
        material={sprayMaterial}
        frustumCulled={false}
        renderOrder={3}
      />
      <TextureUniform url={TEXTURE_ASSETS.foamNoise} uniform={effects.uFoam} />
    </>
  );
}
