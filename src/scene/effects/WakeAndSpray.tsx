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
import type { CanonicalTelemetryFrame } from "@/contracts";
import { createWaveFieldSampler, type WaveSlopeTarget } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { TEXTURE_ASSETS } from "../assets";
import { BLACK_TEXEL, TextureUniform } from "../TextureUniform";
import { useDisposable } from "../useDisposable";
import { applyBoatPose } from "../boat/boatPose";
import { getVesselVisual, type HullFootprint } from "../boat/vesselVisuals";
import { boatMirror } from "../ocean/boatMirror";
import { WAVE_GLSL, oceanWaves, resolveEffectiveSeaState } from "../ocean/waveUniforms";
import { SKY_GLSL, atmosphereUniforms } from "../sky/atmosphere";
import { SprayPool, WakeRibbon } from "./wakeBuffers";
import { computeSprayEmissionRate } from "./wakeMath";

const WAKE_ROWS = 256;
const WAKE_LIFE_SEC = 13;
const SPRAY_CAPACITY = 640;
/** Fine droplets thrown for each unit of the emission rate. */
const DROPLETS_PER_EMISSION = 3;
/** Matches the wake: anything longer is a seek or a reset, not a step. */
const SEEK_GAP_SEC = 0.6;

/** Sunlit foam stays below the bloom threshold, so the wake never glows. */
const FOAM_LIGHT_GLSL = /* glsl */ `
vec3 foamLight() {
  return 0.85 * (skyIrradiance(vec3(0.0, 1.0, 0.0)) + SUN_TINT * 0.4);
}
`;

/** Every ship's wake fans out inside the same half angle of 19.5 degrees. */
const KELVIN_SPREAD = 0.354;

const WAKE_VERTEX = /* glsl */ `
attribute vec3 aSide;
attribute vec2 aBirth;
attribute float aAcross;
uniform float uTime;
uniform vec4 uHull;
varying vec3 vWorld;
varying vec2 vSide;
varying float vAcross;
varying float vHalfWidth;
varying float vAge;
varying float vAstern;
varying float vSpeed;
varying float vStrength;
${WAVE_GLSL}
void main() {
  float ageSec = max(uTime - aBirth.x, 0.0);
  vAge = min(ageSec / ${WAKE_LIFE_SEC.toFixed(1)}, 1.0);
  vAcross = aAcross;
  vStrength = aBirth.y;
  vSpeed = aSide.z;
  vSide = aSide.xy;
  // The arms spring from the bow, so at the transom they already stand well clear of the hull.
  vAstern = aSide.z * ageSec + 1.7 * uHull.x;
  vHalfWidth = 0.55 * uHull.y + ${KELVIN_SPREAD} * vAstern;
  vec2 xz = position.xz + aSide.xy * aAcross * vHalfWidth;
  vWorld = vec3(xz.x, waveElevation(xz - uWaveCenter) + 0.06, xz.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

const WAKE_FRAGMENT = /* glsl */ `
uniform sampler2D uFoam;
uniform float uTime;
uniform vec4 uHull;
varying vec3 vWorld;
varying vec2 vSide;
varying float vAcross;
varying float vHalfWidth;
varying float vAge;
varying float vAstern;
varying float vSpeed;
varying float vStrength;
${SKY_GLSL}
${FOAM_LIGHT_GLSL}
void main() {
  vec2 drift = vec2(0.018, -0.013) * uTime;
  vec3 broad = texture2D(uFoam, vWorld.xz / 6.1 + drift).rgb;
  vec3 fine = texture2D(uFoam, vWorld.zx / 2.3 - drift).rgb;
  float field = 0.60 * broad.r + 0.40 * fine.r;

  float across = abs(vAcross);
  float metresOut = across * vHalfWidth;
  float distAft = vAstern - 1.7 * uHull.x;

  // Churned lane: boils up under the transom, widens slowly and dissolves into lace.
  float laneHalf = 0.86 * uHull.w + 0.045 * distAft;
  float lane = 1.0 - smoothstep(0.55 * laneHalf, 1.25 * laneHalf, metresOut + 0.5 * (broad.g - 0.5));
  float churn = lane * (0.92 * exp(-5.2 * vAge) + 0.20 * exp(-1.7 * vAge));

  // Diverging arms: one steep outer ridge, with shorter waves stepped along its inner side.
  float waveNumber = 1.5 * 9.81 / max(vSpeed * vSpeed, 2.2);
  float phase = waveNumber * (0.816 * vAstern + 0.577 * metresOut);
  float crest = sin(phase + 2.4 * (broad.g - 0.5));
  float ridgeWidth = 0.34 + 0.040 * vAstern;
  float offRidge = (metresOut - 0.86 * vHalfWidth + 0.5 * (broad.g - 0.5)) / ridgeWidth;
  float ridgeLine = exp(-offRidge * offRidge);
  float armFade = exp(-2.1 * vAge);
  float feather = smoothstep(0.42, 0.72, across) * (1.0 - smoothstep(0.78, 0.96, across)) * armFade;
  float breaking = ridgeLine * (0.62 + 0.38 * crest) * exp(-5.0 * vAge);

  float ends = 1.0 - smoothstep(0.82, 1.0, vAge);
  float cover = vStrength * ends * clamp(churn + 0.78 * breaking, 0.0, 0.95);
  float foam = smoothstep(1.0 - cover, 1.14 - cover, field) * smoothstep(0.0, 0.05, cover);

  // Under the foam, aerated water shows as a pale green veil.
  float veil = 0.50 * vStrength * ends * lane * exp(-3.4 * vAge);

  // The arms are real waves: tilt the mirror and let the sky and sun draw them.
  vec3 toEye = cameraPosition - vWorld;
  float dist = max(length(toEye), 1e-4);
  vec3 view = toEye / dist;
  vec2 outward = vSide * sign(vAcross);
  vec2 aft = vec2(-vSide.y, vSide.x);
  float calm = vStrength * ends;
  // Falling away on both flanks of the ridge, rolling across the feathers.
  // The crest is ragged: it swells with each following wave and chop eats into it.
  float ragged = (0.45 + 0.55 * smoothstep(-0.7, 0.9, crest)) * (0.55 + 0.9 * fine.g);
  float ridgeSlope = -0.78 * offRidge * ridgeLine * armFade * ragged;
  float featherSlope = 0.16 * feather * cos(phase);
  vec2 slope = calm * (ridgeSlope * outward + featherSlope * (0.577 * outward + 0.816 * aft));
  vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));
  vec3 mirrored = reflect(-view, normal);
  mirrored.y = abs(mirrored.y);
  float grazing = pow(1.0 - max(dot(normal, view), 0.0), 5.0);
  vec3 water = mix(uSeaColor * 1.4, skyRadiance(mirrored), 0.02 + 0.8 * grazing);
  float highlight = max(dot(normal, normalize(view + SUN_DIR)), 1e-4);
  water += SUN_TINT * 0.9 * pow(highlight, 160.0) * (1.0 - 0.82 * uOvercast) * mix(1.0, 0.35, uNightMix);
  float ridge = clamp(2.0 * length(slope), 0.0, 0.54);

  vec3 white = foamLight() * (0.80 + 0.26 * fine.b);
  vec3 aerated = foamLight() * vec3(0.24, 0.50, 0.53);
  vec3 color = mix(water, aerated, veil / max(veil + ridge, 1e-3));
  color = mix(color, white, foam);
  float alpha = max(foam, 1.0 - (1.0 - veil) * (1.0 - ridge));
  gl_FragColor = vec4(applyHaze(color, view, dist), alpha);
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
  float sizeM = aState.y * (0.6 + 1.5 * vAge);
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
  float lace = texture2D(uFoam, gl_PointCoord * 0.16 + vec2(vSeed, vSeed * 7.3)).r;
  // The noise eats into the rim, so droplets tear apart instead of fading as discs.
  float radius = length(gl_PointCoord - 0.5) * 2.0;
  float body = 1.0 - smoothstep(0.30, 1.0, radius + 0.75 * (0.6 - lace) + 0.35 * vAge);
  float alpha = body * (0.85 - 0.35 * vAge) * (1.0 - vAge * vAge);
  gl_FragColor = vec4(foamLight(), alpha);
}
`;

function createEffects() {
  const uFoam: IUniform<Texture> = { value: BLACK_TEXEL };
  const wake = new WakeRibbon(WAKE_ROWS);
  const spray = new SprayPool(SPRAY_CAPACITY);
  const wakeMaterial = new ShaderMaterial({
    uniforms: {
      ...oceanWaves.uniforms,
      ...atmosphereUniforms.uniforms,
      uHull: boatMirror.uniforms.uHull,
      uFoam,
    },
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
  hull: HullFootprint,
): void {
  const { boat, point, bowWave } = motion;
  const sizeRatio = hull.halfLengthM / 5.5;
  const slamBoost = Math.min(1, bowSlamMps / 2.2);
  const energy = 0.45 + 0.55 * Math.min(1, frame.sogMps / 4) + 0.65 * slamBoost;
  const starboardX = Math.cos(frame.headingRad);
  const starboardZ = Math.sin(frame.headingRad);
  const minEmitY = bowWave.elevationM + 0.08;
  for (; motion.owed >= 1; motion.owed -= 1 / DROPLETS_PER_EMISSION) {
    const side = Math.random() < 0.5 ? -1 : 1;
    const aft = Math.random() ** 1.5 * (1.5 + 0.6 * slamBoost) * sizeRatio;
    boat.localToWorld(point.set(side * (0.05 + 0.27 * aft), 0.1, hull.stemZM + aft));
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
      (0.022 + (0.2 + 0.18 * slamBoost) * Math.random() ** 5) * (0.5 + 0.5 * sizeRatio),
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
    const { mode, seaState, activeDataset, vesselProfileId } = useAppStore.getState();
    const { hull } = getVesselVisual(vesselProfileId);
    wake.update(frame, hull.transomZM - 0.25);
    if (dtSec < 0 || dtSec > SEEK_GAP_SEC) {
      motion.owed = 0;
      motion.hasPrevBowY = false;
      spray.clear();
      return;
    }
    spray.advance(dtSec);
    applyBoatPose(motion.boat, frame);
    motion.boat.updateMatrixWorld();
    motion.boat.localToWorld(motion.bowPoint.set(0, 0, hull.stemZM + 0.15));

    const bowVy =
      motion.hasPrevBowY && dtSec > 1e-4 ? (motion.bowPoint.y - motion.prevBowY) / dtSec : frame.vy;
    motion.prevBowY = motion.bowPoint.y;
    motion.hasPrevBowY = true;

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
    throwSpray(spray, motion, frame, bowSlamMps, hull);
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
      <TextureUniform url={TEXTURE_ASSETS.seaFoam} uniform={effects.uFoam} />
    </>
  );
}
