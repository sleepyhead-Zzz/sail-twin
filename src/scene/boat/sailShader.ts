import {
  Color,
  DoubleSide,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector2,
  type Texture,
} from "three";
import {
  DEG_TO_RAD,
  type CanonicalTelemetryFrame,
  type ReefLevel,
  type VesselProfileId,
} from "@/contracts";
import { computeRigSailState, type MutableSailAerodynamicState } from "@/domain";
import { WHITE_TEXEL } from "../TextureUniform";
import { SKY_GLSL, atmosphereUniforms } from "../sky/atmosphere";
import { sailChords, type SailPlan } from "./sailGeometry";

/** Luffing starts here and is complete at LUFF_FULL_RAD, close to head to wind. */
export const LUFF_ONSET_RAD = 36 * DEG_TO_RAD;
const LUFF_FULL_RAD = 14 * DEG_TO_RAD;
/** Longer than one clamped 4x replay step, so only seeks and resets skip the easing. */
const SEEK_GAP_SEC = 0.6;
const CAMBER_TIME_SEC = 0.4;
const LUFF_RATE_RAD_PER_SEC = 17;
const TAU = 2 * Math.PI;

export interface SailVisualState {
  /** Fullness towards +X_local, in [-1, 1]. */
  camberSigned: number;
  /** Flogging of the free leech, in [0, 1]. */
  luffIntensity: number;
}

export interface VesselSailStyle {
  readonly textureUrl: string;
  readonly weaveScaleM: number;
  readonly sailTint: string;
  readonly draftStripeColor: string;
  readonly headAccentColor: string;
  readonly headAccentMix: number;
  /** Backlit warm translucency scale in [0, 1.2]. */
  readonly translucency: number;
  /** Controls how sharply weave luminance gates backlit light (lower lets carbon film glow softly). */
  readonly translucencyGamma: number;
}

/**
 * Distinct sailcloth materials & draft-stripe palettes across all 3 vessel classes:
 * - `racer-11m`: photorealistic 3Di charcoal carbon laminate with glowing warm backlit membrane & cyan stripes
 * - `trainer-7m`: crisp white sport Dacron with bold cyan-blue head panel & navy stripes
 * - `cruiser-13m`: warm off-white offshore Dacron with understated dark-slate stripes
 */
export const VESSEL_SAIL_STYLES: Readonly<Record<VesselProfileId, VesselSailStyle>> = {
  "trainer-7m": {
    textureUrl: "/textures/sail_weave.webp",
    weaveScaleM: 0.8,
    sailTint: "#f5f9fc",
    draftStripeColor: "#0284c7",
    headAccentColor: "#0284c7",
    headAccentMix: 0.88,
    translucency: 1.0,
    translucencyGamma: 4.5,
  },
  "racer-11m": {
    textureUrl: "/textures/sail_carbon.webp",
    weaveScaleM: 0.95,
    sailTint: "#9aa5b2",
    draftStripeColor: "#22d3ee",
    headAccentColor: "#0f172a",
    headAccentMix: 0.35,
    translucency: 0.68,
    translucencyGamma: 2.1,
  },
  "cruiser-13m": {
    textureUrl: "/textures/sail_weave.webp",
    weaveScaleM: 0.8,
    sailTint: "#f6efe2",
    draftStripeColor: "#334155",
    headAccentColor: "#1e3a5f",
    headAccentMix: 0.22,
    translucency: 0.92,
    translucencyGamma: 4.8,
  },
};

export function getVesselSailStyle(vesselId: VesselProfileId): VesselSailStyle {
  return VESSEL_SAIL_STYLES[vesselId];
}

/** Visual hoist scale applied to the mainsail per reefing level (0=Full, 1=Reef 1, 2=Reef 2). */
export const REEF_HOIST_SCALES: Readonly<Record<ReefLevel, number>> = {
  0: 1.0,
  1: 0.78,
  2: 0.58,
};

export function getReefHoistScale(reefLevel: ReefLevel): number {
  return REEF_HOIST_SCALES[reefLevel];
}

/**
 * Fullness grows with apparent wind speed and angle, always to leeward: wind from starboard
 * (AWA > 0) fills the sail to port, the side the boom swings to.
 */
export function computeSailVisualState(
  frame: CanonicalTelemetryFrame,
  prevCamber: number,
  dtSec: number,
  out: SailVisualState = { camberSigned: 0, luffIntensity: 0 },
): SailVisualState {
  const angle = Math.abs(frame.apparentWindAngleRad);
  const pressure = 1 - Math.exp(-frame.apparentWindSpeedMps / 3);
  const fullness = 0.55 * (1 - Math.exp(-angle / 0.2)) + 0.45 * Math.sin(angle / 2) ** 2;
  const target = -Math.sign(frame.apparentWindAngleRad) * pressure * fullness;
  const settles = dtSec < 0 || dtSec > SEEK_GAP_SEC;
  const blend = settles ? 1 : 1 - Math.exp(-dtSec / CAMBER_TIME_SEC);
  out.camberSigned = prevCamber + (target - prevCamber) * blend;

  const t = Math.min(1, Math.max(0, (LUFF_ONSET_RAD - angle) / (LUFF_ONSET_RAD - LUFF_FULL_RAD)));
  out.luffIntensity = t * t * (3 - 2 * t);
  return out;
}

/**
 * Eases one sail's visual camber & luff from its independent aerodynamic fill/luff targets
 * computed from actual trim angle vs apparent wind (`computeRigSailState`).
 */
export function computeIndependentSailVisualState(
  fillTarget: number,
  luffTarget: number,
  prevCamber: number,
  dtSec: number,
  out: SailVisualState = { camberSigned: 0, luffIntensity: 0 },
): SailVisualState {
  const target = Math.max(-1, Math.min(1, fillTarget));
  const settles = dtSec < 0 || dtSec > SEEK_GAP_SEC;
  const blend = settles ? 1 : 1 - Math.exp(-dtSec / CAMBER_TIME_SEC);
  out.camberSigned = prevCamber + (target - prevCamber) * blend;
  out.luffIntensity = Math.max(0, Math.min(1, luffTarget));
  return out;
}

export interface IndependentRigSailMotion {
  readonly main: SailVisualState;
  readonly jib: SailVisualState;
  readonly aero: MutableSailAerodynamicState;
}

export function createIndependentRigSailMotion(): IndependentRigSailMotion {
  return {
    main: { camberSigned: 0, luffIntensity: 0 },
    jib: { camberSigned: 0, luffIntensity: 0 },
    aero: { mainFill: 0, mainLuff: 0, jibFill: 0, jibLuff: 0 },
  };
}

/**
 * Updates independent mainsail and jib uniforms directly from actual main/jib trim angles vs AWA
 * (zero allocations per frame).
 */
export function updateRigSailUniforms(
  frame: CanonicalTelemetryFrame,
  noGoRad: number,
  motion: IndependentRigSailMotion,
  mainUniforms: SailUniforms,
  jibUniforms: SailUniforms,
  dtSec: number,
): void {
  computeRigSailState(
    frame.apparentWindAngleRad,
    frame.apparentWindSpeedMps,
    frame.mainSailAngleRad,
    frame.jibSailAngleRad,
    noGoRad,
    motion.aero,
  );
  computeIndependentSailVisualState(
    motion.aero.mainFill,
    motion.aero.mainLuff,
    motion.main.camberSigned,
    dtSec,
    motion.main,
  );
  computeIndependentSailVisualState(
    motion.aero.jibFill,
    motion.aero.jibLuff,
    motion.jib.camberSigned,
    dtSec,
    motion.jib,
  );
  assembleSailUniforms(motion.main, frame.timestampSec, mainUniforms);
  assembleSailUniforms(motion.jib, frame.timestampSec, jibUniforms);
}

/** Per-sail shader uniforms shared between a sail's colour and shadow-depth passes. */
export function createSailUniforms() {
  const defaultStyle = VESSEL_SAIL_STYLES["racer-11m"];
  return {
    uCamber: { value: 0 },
    uLuff: { value: 0 },
    /** Wrapped, so the flutter keeps its precision on long voyages. */
    uLuffPhase: { value: 0 },
    uWeave: { value: WHITE_TEXEL as Texture },
    uWeaveScale: { value: defaultStyle.weaveScaleM },
    uSailTint: { value: new Color(defaultStyle.sailTint) },
    uDraftStripeColor: { value: new Color(defaultStyle.draftStripeColor) },
    uHeadAccentColor: { value: new Color(defaultStyle.headAccentColor) },
    uHeadAccentMix: { value: defaultStyle.headAccentMix },
    uTranslucency: { value: defaultStyle.translucency },
    uTranslucencyGamma: { value: defaultStyle.translucencyGamma },
    uInsignia: { value: WHITE_TEXEL as Texture },
    uHasInsignia: { value: 0 },
  };
}

export type SailUniforms = ReturnType<typeof createSailUniforms>;

/** Applies vessel-class sailcloth styling in-place with finite validation (zero allocations). */
export function applyVesselSailStyle(
  vesselId: VesselProfileId,
  isMainsail: boolean,
  uniforms: SailUniforms,
): void {
  const style = VESSEL_SAIL_STYLES[vesselId];
  if (
    !Number.isFinite(
      style.weaveScaleM + style.headAccentMix + style.translucency + style.translucencyGamma,
    ) ||
    style.weaveScaleM <= 0
  ) {
    throw new RangeError(`Invalid sail style metrics for ${vesselId}`);
  }
  uniforms.uWeaveScale.value = style.weaveScaleM;
  uniforms.uSailTint.value.set(style.sailTint);
  uniforms.uDraftStripeColor.value.set(style.draftStripeColor);
  uniforms.uHeadAccentColor.value.set(style.headAccentColor);
  uniforms.uHeadAccentMix.value = style.headAccentMix;
  uniforms.uTranslucency.value = style.translucency;
  uniforms.uTranslucencyGamma.value = style.translucencyGamma;
  uniforms.uHasInsignia.value = isMainsail ? 1 : 0;
}

export function assembleSailUniforms(
  { camberSigned, luffIntensity }: SailVisualState,
  timeSec: number,
  uniforms: SailUniforms,
): void {
  const phase = (timeSec * LUFF_RATE_RAD_PER_SEC) % TAU;
  if (!Number.isFinite(camberSigned + luffIntensity + phase))
    throw new RangeError("Non-finite sail uniform");
  uniforms.uCamber.value = camberSigned;
  uniforms.uLuff.value = luffIntensity;
  uniforms.uLuffPhase.value = phase;
}

export const SAIL_SHAPE_GLSL = /* glsl */ `
uniform float uCamber;
uniform float uLuff;
uniform float uLuffPhase;
uniform vec2 uChord;

/** Leeward offset of the cloth. Exactly zero on the luff, foot and head, which stay on their spars. */
float sailOffset(vec2 s) {
  float u = s.x;
  float v = s.y;
  float hold = smoothstep(0.0, 0.26, v) * (1.0 - v * v * v * v);
  // A parabola with its deepest draft pulled forward of mid-chord.
  float draft = 4.0 * u * (1.0 - u) * (1.35 - 0.7 * u);
  float shape = uCamber * (0.19 * (1.0 - 0.7 * uLuff) * draft + 0.10 * u * u);
  float flog = uLuff * u * u * (0.045 * sin(6.2832 * (1.5 * u + 1.1 * v) - uLuffPhase)
    + 0.02 * sin(6.2832 * (3.0 * u - 2.2 * v) - 2.0 * uLuffPhase));
  return mix(uChord.x, uChord.y, v) * hold * (shape + flog);
}
`;

const VERTEX = /* glsl */ `
#include <common>
#include <shadowmap_pars_vertex>
attribute vec4 aTangents;
varying vec2 vUv;
varying vec2 vCloth;
varying vec3 vWorld;
varying vec3 vClothNormal;
${SAIL_SHAPE_GLSL}
${SKY_GLSL}
void main() {
  const float STEP = 0.01;
  float offset = sailOffset(uv);
  float du = (sailOffset(uv + vec2(STEP, 0.0)) - offset) / STEP;
  float dv = (sailOffset(uv + vec2(0.0, STEP)) - offset) / STEP;
  vec3 normal = cross(vec3(dv, aTangents.zw), vec3(du, aTangents.xy));

  vUv = uv;
  vCloth = position.zy;
  vClothNormal = normalize(mat3(modelMatrix) * normal);
  vec4 world = modelMatrix * vec4(position + vec3(offset, 0.0, 0.0), 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;

  // Look the shadow up a little sunward, so thin cloth never shades its own lee side.
  vec4 worldPosition = world + vec4(SUN_DIR * 0.3, 0.0);
  #include <shadowmap_vertex>
}
`;

export const SAIL_FRAGMENT_GLSL = /* glsl */ `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
#include <shadowmask_pars_fragment>
uniform sampler2D uWeave;
uniform float uWeaveScale;
uniform vec3 uSailTint;
uniform vec3 uDraftStripeColor;
uniform vec3 uHeadAccentColor;
uniform float uHeadAccentMix;
uniform float uTranslucency;
uniform float uTranslucencyGamma;
uniform sampler2D uInsignia;
uniform float uHasInsignia;
uniform float uBattens;
varying vec2 vUv;
varying vec2 vCloth;
varying vec3 vWorld;
varying vec3 vClothNormal;
${SKY_GLSL}

/** Antialiased lines at every whole multiple of the spacing. */
float stripes(float coordM, float spacingM, float halfWidthM) {
  float offsetM = (fract(coordM / spacingM + 0.5) - 0.5) * spacingM;
  return 1.0 - smoothstep(halfWidthM, halfWidthM + fwidth(coordM), abs(offsetM));
}

/** Antialiased horizontal camber draft stripe centered at normalized span vCenter. */
float draftBand(float v, float vCenter, float halfWidth) {
  float aa = max(fwidth(v) * 1.15, 0.0012);
  return 1.0 - smoothstep(halfWidth, halfWidth + aa, abs(v - vCenter));
}

void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = max(length(toEye), 1e-4);
  vec3 view = toEye / dist;
  vec3 normal = normalize(vClothNormal);
  if (dot(normal, view) < 0.0) normal = -normal;

  vec3 weave = texture2D(uWeave, vCloth / max(uWeaveScale, 0.1)).rgb;
  // Sewn panels, full-length battens and the doubled cloth along each edge.
  float seam = stripes(vCloth.y + 0.12 * vCloth.x, 1.05, 0.012);
  float batten = uBattens * stripes(vUv.y, 0.2, 0.0018) * step(0.1, vUv.y) * step(vUv.y, 0.9);
  float edge = max(smoothstep(0.965, 0.975, vUv.x), 1.0 - smoothstep(0.012, 0.018, vUv.y));
  float layers = 0.10 * seam + 0.22 * batten + 0.10 * edge;
  vec3 cloth = weave * uSailTint * 0.84 * (1.0 - layers);

  // Head accent reinforcement panel (e.g. cyan head on trainer-7m, dark carbon corner on racer-11m)
  float headPanel = smoothstep(0.835, 0.845, vUv.y) * uHeadAccentMix;
  cloth = mix(cloth, uHeadAccentColor * (0.65 + 0.35 * weave.g), headPanel);

  // 3 horizontal camber Draft Stripes (v = 0.28 / 0.52 / 0.74) strictly inside luff/leech tapes
  float chordMask = smoothstep(0.04, 0.06, vUv.x) * (1.0 - smoothstep(0.94, 0.96, vUv.x));
  float draftStripe = max(
    draftBand(vUv.y, 0.28, 0.0042),
    max(draftBand(vUv.y, 0.52, 0.0042), draftBand(vUv.y, 0.74, 0.0042))
  ) * chordMask;
  cloth = mix(cloth, uDraftStripeColor, draftStripe * 0.9);

  // Crisp readable racing sail numbers & class insignia on upper-mid mainsail (forward on BOTH sides)
  float insigniaOpacity = 0.0;
  if (uHasInsignia > 0.5) {
    vec2 boxMin = vec2(0.16, 0.555);
    vec2 boxMax = vec2(0.76, 0.715);
    vec2 localUv = (vUv - boxMin) / (boxMax - boxMin);
    if (localUv.x >= 0.0 && localUv.x <= 1.0 && localUv.y >= 0.0 && localUv.y <= 1.0) {
      // Front face (+X starboard) has screen-right along -Z (u=0), so mirror u on front face and keep u on port (-X) face.
      float readU = gl_FrontFacing ? (1.0 - localUv.x) : localUv.x;
      vec4 badge = texture2D(uInsignia, vec2(readU, localUv.y));
      insigniaOpacity = badge.a * 0.92;
      cloth = mix(cloth, badge.rgb, insigniaOpacity);
    }
  }

  float opacityBlock = clamp(2.4 * layers + 0.65 * draftStripe + 0.7 * insigniaOpacity, 0.0, 0.92);
  float facing = dot(normal, SUN_DIR);
  vec3 sun = SUN_TINT * (uSunIntensity / 3.14159265) * getShadowMask();
  vec3 front = cloth * max(facing, 0.0);
  // Backlit cloth glows warm; carbon X-ply filaments stay dark while smoky film passes golden rim glow.
  float weaveTransmission = pow(max(weave.g, 0.001), uTranslucencyGamma);
  vec3 through = vec3(1.0, 0.80, 0.55) * uTranslucency * weaveTransmission * (1.0 - opacityBlock)
    * max(-facing, 0.0) * (0.75 + 0.9 * pow(max(dot(-view, SUN_DIR), 0.0), 4.0));
  // Some skylight always arrives through the cloth from its other side.
  vec3 ambient = cloth * mix(skyIrradiance(normal), skyIrradiance(-normal), 0.3);

  gl_FragColor = vec4(applyHaze(sun * (front + through) + ambient, view, dist), 1.0);
}
`;

const DEPTH_VERTEX = /* glsl */ `
${SAIL_SHAPE_GLSL}
void main() {
  gl_Position = projectionMatrix * modelViewMatrix
    * vec4(position + vec3(sailOffset(uv), 0.0, 0.0), 1.0);
}
`;

const DEPTH_FRAGMENT = /* glsl */ `
void main() {
  gl_FragColor = vec4(1.0);
}
`;

export function createSailMaterial(plan: SailPlan, shared: SailUniforms, battens: boolean) {
  return new ShaderMaterial({
    uniforms: {
      ...UniformsUtils.clone(UniformsLib.lights),
      ...atmosphereUniforms.uniforms,
      ...shared,
      uChord: { value: new Vector2(...sailChords(plan)) },
      uBattens: { value: battens ? 1 : 0 },
    },
    vertexShader: VERTEX,
    fragmentShader: SAIL_FRAGMENT_GLSL,
    side: DoubleSide,
    lights: true,
  });
}

/** Casts the filled shape, not the flat sheet, into the shadow map. */
export function createSailDepthMaterial(plan: SailPlan, shared: SailUniforms) {
  return new ShaderMaterial({
    uniforms: { ...shared, uChord: { value: new Vector2(...sailChords(plan)) } },
    vertexShader: DEPTH_VERTEX,
    fragmentShader: DEPTH_FRAGMENT,
    side: DoubleSide,
  });
}
