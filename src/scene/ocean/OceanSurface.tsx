import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry, ShaderMaterial, Vector4, type Mesh } from "three";
import { BOAT_RIG_DIMENSIONS, type GraphicsQuality, type Vec3 } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { SKY_GLSL, atmosphereUniforms } from "../sky/atmosphere";
import { BLACK_TEXEL, FLAT_NORMAL_TEXEL, TextureUniform } from "../TextureUniform";
import { useDisposable } from "../useDisposable";
import { OCEAN_HALF_SIZE_M, WAVE_GLSL, oceanWaves, resolveEffectiveSeaState } from "./waveUniforms";

/** Maps graphics quality tier to fragment shader detail octave count (0=low, 1=medium, 2=high). */
export function detailQualityLevel(quality: GraphicsQuality): 0 | 1 | 2 {
  switch (quality) {
    case "low":
      return 0;
    case "medium":
      return 1;
    case "high":
      return 2;
  }
}

/**
 * Horizontal XZ offset of a shadow cast onto y=0 by a rig point at `heightM` above the waterline.
 * Matches `boatWaterShadow()` in the ocean fragment shader (clamped at low grazing elevations).
 */
export function computeProjectedShadowOffsetXZ(
  sunDir: Vec3,
  heightM: number,
): { readonly dx: number; readonly dz: number } {
  const horiz = Math.hypot(sunDir.x, sunDir.z);
  const elev = Math.max(sunDir.y, 0.22);
  const ratio = Math.min(3.6, horiz / elev);
  if (horiz < 1e-6 || heightM <= 0) return { dx: 0, dz: 0 };
  const scale = (-heightM * ratio) / horiz;
  return { dx: sunDir.x * scale, dz: sunDir.z * scale };
}

/** The outermost flat skirt reaches far enough for haze to hide its edge. */
const HORIZON_HALF_SIZE_M = 1300;
const SKIRT_MID_HALF_SIZE_M = 520;

const VERTEX = /* glsl */ `
varying vec2 vLocal;
varying vec3 vWorld;
${WAVE_GLSL}
void main() {
  vLocal = position.xz;
  vec3 disp;
  vec3 waveNormal;
  float fold;
  gerstnerSurface(vLocal, disp, waveNormal, fold);
  vec4 world = modelMatrix * vec4(position.x + disp.x, disp.y, position.z + disp.z, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
varying vec2 vLocal;
varying vec3 vWorld;
uniform float uTime;
uniform float uWaveTotalAmplitude;
uniform float uSeaEnergy;
uniform float uDetailQuality;
uniform vec4 uBoat;
uniform vec4 uBoatMotion;
uniform sampler2D uDetailNormals;
uniform sampler2D uFoam;
${WAVE_GLSL}
${SKY_GLSL}

const vec3 SHALLOW = vec3(0.012, 0.175, 0.235);
const vec3 SSS_COLOR = vec3(0.035, 0.42, 0.38);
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

/** Contact shade plus directional sun-projected hull & sail shadow across the ocean surface. */
float boatWaterShadow(vec2 world) {
  vec2 fwd = vec2(uBoat.z, -uBoat.w);
  vec2 stbd = vec2(uBoat.w, uBoat.z);
  vec2 d0 = world - uBoat.xy;
  float along0 = dot(d0, fwd) / HALF_LENGTH;
  float across0 = dot(d0, stbd) / HALF_BEAM;
  float contact = smoothstep(0.65, 1.45, length(vec2(along0, across0)));

  // Project shadow opposite SUN_DIR.xz, clamped at low elevations so twilight stays bounded.
  float horiz = max(length(SUN_DIR.xz), 1e-5);
  float ratio = min(3.6, horiz / max(SUN_DIR.y, 0.22));
  vec2 shadowStep = -(SUN_DIR.xz / horiz) * ratio;

  // Projected hull freeboard shadow (height ~1.1m).
  vec2 dh = world - (uBoat.xy + shadowStep * 1.1);
  float alongH = dot(dh, fwd) / (HALF_LENGTH * 1.05);
  float acrossH = dot(dh, stbd) / (HALF_BEAM * 1.12);
  float hullCast = smoothstep(0.62, 1.38, length(vec2(alongH, acrossH)));

  // Projected mast & sail plan shadow sampled at lower, mid, and upper rig heights.
  vec2 ds1 = world - (uBoat.xy + shadowStep * 4.2);
  vec2 ds2 = world - (uBoat.xy + shadowStep * 8.2);
  vec2 ds3 = world - (uBoat.xy + shadowStep * 12.2);
  float sail1 = smoothstep(1.3, 3.6, length(ds1));
  float sail2 = smoothstep(1.1, 3.3, length(ds2));
  float sail3 = smoothstep(0.75, 2.7, length(ds3));
  float rigCast = min(sail1, min(sail2, sail3));

  float castStrength = (1.0 - 0.80 * uOvercast) * (1.0 - 0.72 * uNightMix);
  float projected = mix(1.0, min(hullCast, mix(0.45, 1.0, rigCast)), castStrength);
  return min(mix(0.55, 1.0, contact), projected);
}

/** Waterline contact foam collar and bow wave shoulder foam right on the displaced surface. */
float hullWaterlineFoam(vec2 world, float foamCoarse, float foamMid, float foamFine) {
  vec2 d = world - uBoat.xy;
  vec2 fwd = vec2(uBoat.z, -uBoat.w);
  vec2 stbd = vec2(uBoat.w, uBoat.z);
  float alongM = dot(d, fwd);
  if (abs(alongM) > HALF_LENGTH + 3.5) return 0.0;
  float acrossM = dot(d, stbd) - 0.22 * sin(uBoatMotion.z);
  if (abs(acrossM) > HALF_BEAM + 4.0) return 0.0;

  float u = clamp(alongM / HALF_LENGTH, -1.0, 1.0);
  float tFwd = clamp((u + 0.15) / 1.15, 0.0, 1.0);
  float tAft = clamp((-0.15 - u) / 0.85, 0.0, 1.0);
  float profile = u >= -0.15
    ? (1.0 - tFwd * sqrt(tFwd))
    : (1.0 - 0.34 * tAft * tAft);
  float halfW = HALF_BEAM * 0.90 * profile;

  float dxOut = abs(acrossM) - halfW;
  float dzOut = max(alongM - HALF_LENGTH * 0.98, -HALF_LENGTH * 0.96 - alongM);
  float hullSdf = max(dxOut, dzOut) < 0.0
    ? max(dxOut, dzOut)
    : length(max(vec2(dxOut, dzOut), vec2(0.0)));

  float speedFactor = smoothstep(0.25, 4.5, uBoatMotion.x);
  float plungeFactor = clamp(uBoatMotion.w, 0.0, 1.0);
  float waveLap = 0.22 * smoothstep(0.15, 0.75, uSeaEnergy);
  float drive = max(waveLap, max(speedFactor, plungeFactor * (0.4 + 0.6 * speedFactor)));
  if (drive <= 0.001) return 0.0;

  float flowSpeed = max(uBoatMotion.x, 0.6) * 0.45;
  vec2 hullUv = vec2(alongM - uTime * flowSpeed, acrossM);
  float hullNoise = texture2D(uFoam, hullUv / 2.2).r * 0.55
    + foamMid * 0.30
    + foamFine * 0.15;

  // Tight waterline contact collar hugging the tapered hull outline.
  float collarWidth = 0.38 + 0.48 * speedFactor + 0.45 * plungeFactor;
  float collarOuter = 1.0 - smoothstep(-0.08, collarWidth, hullSdf + (0.45 - foamCoarse) * 0.28);
  float collarInner = smoothstep(-0.35, -0.02, hullSdf);
  float foreBias = smoothstep(-1.05, 0.35, u);
  float collar = collarOuter * collarInner * (0.45 + 0.55 * foreBias) * (0.55 * drive + 0.45 * speedFactor);

  // Sweeping V-shaped bow wave shoulder foam breaking off the forequarters.
  float bowZone = smoothstep(0.05, 0.55, u) * (1.0 - smoothstep(0.95, 1.18, alongM / HALF_LENGTH));
  float aftFromBow = max(HALF_LENGTH - alongM, 0.0);
  float shoulderCenter = halfW + 0.18 + 0.28 * aftFromBow * (0.65 + 0.35 * speedFactor);
  float shoulderHalfThick = 0.42 + 0.55 * speedFactor + 0.65 * plungeFactor;
  float shoulderDist = abs(abs(acrossM) - shoulderCenter);
  float shoulder = bowZone
    * (1.0 - smoothstep(0.05, shoulderHalfThick, shoulderDist + (0.45 - hullNoise) * 0.38))
    * smoothstep(-0.05, 0.12, hullSdf)
    * (0.65 * speedFactor + 0.75 * plungeFactor * (0.35 + 0.65 * speedFactor));

  // Cutwater impact foam blooming ahead of the stem on bow plunges.
  float stemDist = length(vec2(acrossM * 1.15, (alongM - HALF_LENGTH * 0.94) * 0.9));
  float stemBurst = (1.0 - smoothstep(0.25, 1.35 + 0.85 * plungeFactor, stemDist + (0.45 - hullNoise) * 0.4))
    * (0.35 * speedFactor + 0.85 * plungeFactor)
    * smoothstep(0.1, 0.6, uBoatMotion.x + plungeFactor);

  float rawHullFoam = clamp(max(collar, max(shoulder, stemBurst)), 0.0, 1.0);
  return rawHullFoam * smoothstep(0.22, 0.68, hullNoise + 0.42 * rawHullFoam);
}

void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = max(length(toEye), 1e-4);
  vec3 view = toEye / dist;

  // Pixel-crisp analytical Gerstner normal, elevation, and Jacobian crest folding.
  vec3 fragDisp;
  vec3 waveNormal;
  float fold;
  gerstnerSurface(vLocal, fragDisp, waveNormal, fold);
  float fade = waveFade(vLocal);

  vec2 waveDir = normalize(uWaves[0].yz + vec2(1e-6, 0.0));
  vec2 wavePerp = vec2(-waveDir.y, waveDir.x);
  vec2 drift = waveDir * uTime;

  // Fine normals fall below a pixel with distance and would otherwise shimmer.
  vec2 baseSlope = -waveNormal.xz / max(waveNormal.y, 0.18);
  vec2 slope = baseSlope * mix(0.42, 1.0, exp(-dist * 0.0055));
  float rippleAmp = 0.75 + 0.45 * uSeaEnergy;
  slope += rippleAmp * 0.070 * exp(-dist * 0.010) * rippleSlope(vWorld.xz * 0.55 - drift * 0.45);
  if (uDetailQuality >= 0.5) {
    slope += rippleAmp * 0.060 * exp(-dist * 0.022) * rippleSlope(vWorld.zx * 1.45 + drift.yx * 0.50);
    slope += 0.28 * exp(-dist * 0.012) * detailSlope(vWorld.xz / 13.0 - drift * 0.021);
  }
  if (uDetailQuality >= 1.5) {
    slope += rippleAmp * 0.042 * exp(-dist * 0.052) * rippleSlope(vWorld.xz * 4.10 - drift * 1.30);
    slope += rippleAmp * 0.040 * exp(-dist * 0.088) * rippleSlope(vWorld.zx * 9.70 - drift.yx * 2.10);
    slope += 0.22 * exp(-dist * 0.035) * detailSlope(vWorld.zx / 4.70 + drift.yx * 0.034);
  }
  vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));

  float facing = clamp(dot(normal, view), 0.0, 1.0);
  float oneMinusFacing = 1.0 - facing;
  float omf2 = oneMinusFacing * oneMinusFacing;
  float fresnel = 0.02 + 0.98 * omf2 * omf2 * oneMinusFacing;
  // Unresolved roughness keeps distant water darker than a perfect mirror.
  fresnel *= mix(1.0, 0.72, smoothstep(20.0, 220.0, dist));
  vec3 reflected = reflect(-view, normal);
  reflected.y = abs(reflected.y);

  // Golden-hour backlit Subsurface Scattering through raised, thin wave crests.
  float wavePresent = smoothstep(0.0, 0.12, uWaveTotalAmplitude);
  float height = fragDisp.y / max(uWaveTotalAmplitude, 0.05);
  float crest = smoothstep(0.18, 0.92, height) * wavePresent;
  vec3 scatterDir = normalize(SUN_DIR + normal * 0.35);
  float backDot = max(dot(-view, scatterDir), 0.0);
  float backLight = backDot * backDot * backDot;
  float rimThrough = 0.30 + 0.70 * omf2;
  float sssStrength = (crest * 0.85 + fold * 0.45 * wavePresent) * (0.22 + 0.95 * backLight * rimThrough);

  vec3 shallowTint = SHALLOW * mix(1.0, 0.28, uNightMix);
  vec3 body = mix(uSeaColor, shallowTint, 0.20 + 0.28 * smoothstep(-0.8, 0.9, height) + 0.22 * facing);
  float sssWeather = (1.0 - 0.75 * uOvercast) * (1.0 - 0.85 * uNightMix);
  body += SSS_COLOR * sssStrength * sssWeather * (0.45 + 0.55 * uSeaEnergy);

  // Layered scrolling foam texture shared by whitecaps, wind streaks, and hull collar.
  float foamCoarse = texture2D(uFoam, vWorld.xz / 11.0 - drift * 0.045).r;
  float foamMid = texture2D(uFoam, vWorld.zx / 4.2 + drift.yx * 0.065).r;
  float foamFine = texture2D(uFoam, vWorld.xz / 1.45 - drift * 0.09).r;
  float foamLace = 0.48 * foamCoarse + 0.34 * foamMid + 0.18 * mix(0.5, foamFine, exp(-dist * 0.018));

  // Whitecap foam along breaking crests (strictly zero on flat water).
  float energyMask = smoothstep(0.14, 0.35, uSeaEnergy) * wavePresent * fade;
  float crestDrive = fold * 1.85 + crest * (0.28 + 0.42 * uSeaEnergy);
  float breakThreshold = mix(0.92, 0.44, uSeaEnergy);
  float crestMask = smoothstep(breakThreshold, breakThreshold + 0.32, crestDrive + (foamCoarse - 0.5) * 0.26);
  float whitecap = energyMask * crestMask * smoothstep(0.32, 0.72, foamLace + 0.28 * crestMask);

  // Subtle wind-aligned foam streaks in fresh and storm seas.
  vec2 streakCoord = vec2(dot(vWorld.xz, waveDir) / 26.0, dot(vWorld.xz, wavePerp) / 3.4);
  float streakNoise = texture2D(uFoam, streakCoord - vec2(uTime * 0.035, 0.0)).r;
  float streakBreak = texture2D(uFoam, streakCoord * vec2(2.3, 1.7) + vec2(0.0, uTime * 0.01)).r;
  float streakMask = smoothstep(0.55, 0.95, uSeaEnergy) * wavePresent * fade
    * smoothstep(0.64, 0.88, streakNoise * 0.70 + streakBreak * 0.35) * foamMid;
  float windStreaks = 0.38 * streakMask * exp(-dist * 0.006);

  float hullFoam = hullWaterlineFoam(vWorld.xz, foamCoarse, foamMid, foamFine);
  float totalFoam = clamp(max(max(whitecap, windStreaks), hullFoam), 0.0, 1.0);

  vec3 halfVec = normalize(view + SUN_DIR + vec3(0.0, 1e-5, 0.0));
  float highlight = max(dot(normal, halfVec), 1e-5);
  float glintWeather = (1.0 - 0.82 * uOvercast) * mix(1.0, 0.35, uNightMix);
  float glint = (4.0 * pow(highlight, 1000.0) + 0.09 * pow(highlight, 80.0)) * glintWeather * (1.0 - totalFoam);

  vec3 waterColor = mix(body, skyRadiance(reflected), fresnel) + SUN_TINT * glint;
  waterColor *= mix(0.32, 1.0, boatWaterShadow(vWorld.xz));

  // Sunlit foam stays strictly below the 1.15 bloom threshold so whitecaps never glow.
  float foamSun = max(dot(normal, SUN_DIR), 0.0);
  vec3 foamColor = 0.72 * (skyIrradiance(normal) + SUN_TINT * (0.15 + 0.38 * foamSun));
  vec3 aeratedColor = mix(foamColor * vec3(0.36, 0.62, 0.64), foamColor, smoothstep(0.12, 0.62, totalFoam));
  vec3 color = mix(waterColor, aeratedColor, totalFoam);

  gl_FragColor = vec4(applyHaze(color, view, dist), 1.0);
}
`;

interface OceanTier {
  readonly innerHalf: number;
  readonly outerHalf: number;
  readonly step: number;
}

/**
 * Watertight concentric square tiers:
 * - Core [-28, 28] at 0.5m spacing (4x finer around the boat & cockpit)
 * - Mid rings 28..60m at 1m and 60..92m at 2m (all divide OCEAN_CELL_M = 2)
 * - Outer rings 92..152m at 4m and 152..224m at 8m
 */
const OCEAN_TIERS: readonly OceanTier[] = [
  { innerHalf: 0, outerHalf: 28, step: 0.5 },
  { innerHalf: 28, outerHalf: 60, step: 1 },
  { innerHalf: 60, outerHalf: 92, step: 2 },
  { innerHalf: 92, outerHalf: 152, step: 4 },
  { innerHalf: 152, outerHalf: OCEAN_HALF_SIZE_M, step: 8 },
];

/** Watertight multi-tier ocean mesh with stitched 2:1 transitions and horizon skirt. */
export function createOceanGeometry(): BufferGeometry {
  const coords: number[] = [];
  const indices: number[] = [];
  const vertexMap = new Map<number, number>();

  const gridVertex = (x: number, z: number): number => {
    const key = (Math.round(x * 2) + 4096) * 8192 + (Math.round(z * 2) + 4096);
    const existing = vertexMap.get(key);
    if (existing !== undefined) return existing;
    const index = coords.length / 3;
    coords.push(x, 0, z);
    vertexMap.set(key, index);
    return index;
  };

  const pushQuad = (v00: number, v10: number, v01: number, v11: number): void => {
    indices.push(v00, v01, v10, v10, v01, v11);
  };

  for (const { innerHalf: r, outerHalf: r2, step: s } of OCEAN_TIERS) {
    const halfStep = s * 0.5;
    for (let z = -r2; z < r2; z += s) {
      for (let x = -r2; x < r2; x += s) {
        if (r > 0 && x >= -r && x + s <= r && z >= -r && z + s <= r) continue;
        const v00 = gridVertex(x, z);
        const v10 = gridVertex(x + s, z);
        const v01 = gridVertex(x, z + s);
        const v11 = gridVertex(x + s, z + s);
        if (r === 0) {
          pushQuad(v00, v10, v01, v11);
          continue;
        }
        // Stitch the 4 sides bordering the 2x finer inner tier with 3-triangle fans (zero T-junctions).
        if (z + s === -r && x >= -r && x + s <= r) {
          const m = gridVertex(x + halfStep, z + s);
          indices.push(v00, v01, m, v00, m, v10, v10, m, v11);
        } else if (z === r && x >= -r && x + s <= r) {
          const m = gridVertex(x + halfStep, z);
          indices.push(v00, v01, m, m, v01, v11, m, v11, v10);
        } else if (x + s === -r && z >= -r && z + s <= r) {
          const m = gridVertex(x + s, z + halfStep);
          indices.push(v00, v01, m, v00, m, v10, v01, v11, m);
        } else if (x === r && z >= -r && z + s <= r) {
          const m = gridVertex(x, z + halfStep);
          indices.push(v00, m, v10, m, v11, v10, m, v01, v11);
        } else {
          pushQuad(v00, v10, v01, v11);
        }
      }
    }
  }

  // Horizon skirt: extend the outer perimeter radially to SKIRT_MID_HALF_SIZE_M and HORIZON_HALF_SIZE_M.
  const outerTier = OCEAN_TIERS[OCEAN_TIERS.length - 1]!;
  const rMax = outerTier.outerHalf;
  const sMax = outerTier.step;
  const perimeter: number[] = [];
  for (let x = -rMax; x < rMax; x += sMax) perimeter.push(gridVertex(x, -rMax));
  for (let z = -rMax; z < rMax; z += sMax) perimeter.push(gridVertex(rMax, z));
  for (let x = rMax; x > -rMax; x -= sMax) perimeter.push(gridVertex(x, rMax));
  for (let z = rMax; z > -rMax; z -= sMax) perimeter.push(gridVertex(-rMax, z));

  let innerRing = perimeter;
  for (const targetHalf of [SKIRT_MID_HALF_SIZE_M, HORIZON_HALF_SIZE_M]) {
    const scale = targetHalf / rMax;
    const outerRing: number[] = [];
    for (let i = 0; i < perimeter.length; i++) {
      const pIdx = perimeter[i]!;
      const idx = coords.length / 3;
      coords.push(coords[pIdx * 3]! * scale, 0, coords[pIdx * 3 + 2]! * scale);
      outerRing.push(idx);
    }
    const count = innerRing.length;
    for (let i = 0; i < count; i++) {
      const next = (i + 1) % count;
      indices.push(
        innerRing[i]!,
        innerRing[next]!,
        outerRing[i]!,
        innerRing[next]!,
        outerRing[next]!,
        outerRing[i]!,
      );
    }
    innerRing = outerRing;
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(coords), 3));
  geometry.setIndex(indices);
  return geometry;
}

function createOceanMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      ...oceanWaves.uniforms,
      ...atmosphereUniforms.uniforms,
      uDetailQuality: { value: 2 },
      // Boat x, z, then the sine and cosine of its heading.
      uBoat: { value: new Vector4(0, 0, 0, 1) },
      // Boat sogMps, pitchRad, rollRad, normalized bowPlunge.
      uBoatMotion: { value: new Vector4(0, 0, 0, 0) },
      uDetailNormals: { value: FLAT_NORMAL_TEXEL },
      uFoam: { value: BLACK_TEXEL },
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
    const { x, y, z, headingRad, pitchRad, rollRad, sogMps, waveHeightM, timestampSec } =
      telemetryChannel.getLiveFrame();
    const { mode, seaState, activeDataset, graphicsQuality } = useAppStore.getState();
    oceanWaves.update(x, z, timestampSec, resolveEffectiveSeaState(mode, seaState, activeDataset));
    const center = oceanWaves.uniforms.uWaveCenter.value;
    mesh.position.set(center.x, 0, center.y);
    mesh.material.uniforms.uDetailQuality!.value = detailQualityLevel(graphicsQuality);
    const boat = mesh.material.uniforms.uBoat!.value as Vector4;
    boat.set(x, z, Math.sin(headingRad), Math.cos(headingRad));
    const bowY = y + 4.75 * Math.sin(pitchRad);
    const bowPlunge = Math.min(
      1,
      (Math.max(0, -pitchRad) / 0.12) * 0.6 + (Math.max(0, waveHeightM - bowY) / 1.1) * 0.6,
    );
    const boatMotion = mesh.material.uniforms.uBoatMotion!.value as Vector4;
    boatMotion.set(sogMps, pitchRad, rollRad, bowPlunge);
  });

  return (
    <>
      <mesh ref={meshRef} geometry={geometry} material={material} frustumCulled={false} />
      <TextureUniform
        url="/textures/water_normal.webp"
        uniform={material.uniforms.uDetailNormals!}
      />
      <TextureUniform url="/textures/foam_noise.webp" uniform={material.uniforms.uFoam!} />
    </>
  );
}
