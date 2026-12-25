import { Matrix3, Matrix4, Vector3, Vector4, type Object3D } from "three";
import type { VesselProfileId } from "@/contracts";
import type { Point, SailPlan } from "../boat/sailGeometry";
import { getVesselVisual } from "../boat/vesselVisuals";

/** How each class looks from the water: cloth albedo, light through the cloth, topside colour. */
const MIRROR_TINTS: Readonly<
  Record<VesselProfileId, { readonly cloth: Point; readonly glow: Point; readonly hull: Point }>
> = {
  "trainer-7m": { cloth: [0.74, 0.77, 0.8], glow: [0.5, 0.42, 0.3], hull: [0.84, 0.86, 0.87] },
  "racer-11m": { cloth: [0.022, 0.027, 0.036], glow: [0.05, 0.036, 0.02], hull: [0.8, 0.81, 0.82] },
  "cruiser-13m": { cloth: [0.75, 0.7, 0.62], glow: [0.46, 0.37, 0.25], hull: [0.02, 0.045, 0.095] },
};

function createMirrorUniforms() {
  return {
    /** World to BoatRoot axes, and BoatRoot's origin. */
    uMirrorAxes: { value: new Matrix3() },
    uMirrorOrigin: { value: new Vector3() },
    /** Tack, clew and head of the main, then of the jib, in BoatRoot space. */
    uMirrorSails: { value: Array.from({ length: 6 }, () => new Vector3()) },
    uMirrorCloth: { value: new Vector3() },
    uMirrorGlow: { value: new Vector3() },
    uMirrorHullColor: { value: new Vector3() },
    /** Half length, half beam, freeboard and transom half beam. */
    uHull: { value: new Vector4(5.5, 1.56, 1.15, 0.95) },
  };
}

/** The boat as the sea sees it. The rig writes it; the ocean reads it for reflections and shade. */
export const boatMirror = {
  uniforms: createMirrorUniforms(),

  setVessel(id: VesselProfileId): void {
    const { cloth, glow, hull } = MIRROR_TINTS[id];
    const { halfLengthM, halfBeamM, freeboardM, transomHalfBeamM } = getVesselVisual(id).hull;
    const u = this.uniforms;
    u.uMirrorCloth.value.set(...cloth);
    u.uMirrorGlow.value.set(...glow);
    u.uMirrorHullColor.value.set(...hull);
    u.uHull.value.set(halfLengthM, halfBeamM, freeboardM, transomHalfBeamM);
  },
};

const rotation = new Matrix4();

/** Allocation-free. Call after the rig has posed the boat for this frame. */
export function updateMirrorPose(boatRoot: Object3D): void {
  boatRoot.updateMatrix();
  rotation.extractRotation(boatRoot.matrix);
  // Orthogonal rotation inverse is its transpose: stays orthonormal even when boatRoot is scaled.
  boatMirror.uniforms.uMirrorAxes.value.setFromMatrix4(rotation).transpose();
  boatMirror.uniforms.uMirrorOrigin.value.copy(boatRoot.position);
}

/** Lifts a sail's three corners from its own group into unscaled BoatRoot metre space. Allocation-free. */
export function updateMirrorSail(
  slot: 0 | 1,
  { tack, clew, head, headChordM }: SailPlan,
  sailGroup: Object3D,
  boatRoot: Object3D,
): void {
  const corners = boatMirror.uniforms.uMirrorSails.value;
  const first = slot * 3;
  corners[first]!.set(tack[0], tack[1], tack[2]);
  corners[first + 1]!.set(clew[0], clew[1], clew[2]);
  corners[first + 2]!.set(head[0], head[1], head[2] + 0.5 * headChordM);
  for (let node: Object3D | null = sailGroup; node && node !== boatRoot; node = node.parent) {
    node.updateMatrix();
    for (let i = first; i < first + 3; i++) corners[i]!.applyMatrix4(node.matrix);
  }
  const { scale } = boatRoot;
  if (scale.x !== 1 || scale.y !== 1 || scale.z !== 1) {
    for (let i = first; i < first + 3; i++) corners[i]!.multiply(scale);
  }
}

/** Needs SKY_GLSL first. Traces one ray from the water against the two sails and the topsides. */
export const BOAT_MIRROR_GLSL = /* glsl */ `
uniform mat3 uMirrorAxes;
uniform vec3 uMirrorOrigin;
uniform vec3 uMirrorSails[6];
uniform vec3 uMirrorCloth;
uniform vec3 uMirrorGlow;
uniform vec3 uMirrorHullColor;
uniform vec4 uHull;

/** Soft-edged hit on a sail: returns its coverage and unit normal. */
float sailCover(vec3 ro, vec3 rd, vec3 a, vec3 b, vec3 c, float blur, out vec3 n) {
  vec3 area = cross(b - a, c - a);
  float areaLen = length(area);
  if (areaLen < 1e-5) {
    n = vec3(0.0, 1.0, 0.0);
    return 0.0;
  }
  n = area / areaLen;
  float slope = dot(rd, n);
  if (abs(slope) < 1e-3) return 0.0;
  float t = dot(a - ro, n) / slope;
  if (t <= 0.0) return 0.0;
  vec3 p = ro + rd * t;
  float inside = min(dot(cross(n, normalize(b - a)), p - a),
    min(dot(cross(n, normalize(c - b)), p - b), dot(cross(n, normalize(a - c)), p - c)));
  float soft = 0.04 + blur * t;
  return smoothstep(-soft, soft, inside);
}

/** Topsides as an ellipsoid with the hull's own length, beam and freeboard. */
float hullCover(vec3 ro, vec3 rd, float blur, out vec3 n) {
  vec3 radii = vec3(uHull.y * 1.04, uHull.z * 1.12, uHull.x * 1.02);
  vec3 o = ro / radii;
  vec3 d = rd / radii;
  float a = dot(d, d);
  float b = dot(o, d);
  float c = dot(o, o) - 1.0;
  float t = -b / a;
  n = vec3(0.0, 1.0, 0.0);
  if (t <= 0.0 && c > 0.0) return 0.0;
  float nearest = length(o + d * max(t, 0.0));
  float h = sqrt(max(b * b - a * c, 0.0));
  vec3 hit = (o + d * max((-b - h) / a, 0.0)) / radii;
  float hitLen = length(hit);
  n = hitLen > 1e-5 ? hit / hitLen : vec3(0.0, 1.0, 0.0);
  float soft = 0.05 + blur * 1.6;
  return 1.0 - smoothstep(1.0 - soft, 1.0 + soft, nearest);
}

vec3 clothLight(vec3 nBoat, vec3 rdBoat) {
  vec3 n = (dot(nBoat, rdBoat) > 0.0 ? -nBoat : nBoat) * uMirrorAxes;
  float facing = dot(n, SUN_DIR);
  vec3 sun = SUN_TINT * (uSunIntensity / 3.14159265);
  return uMirrorCloth * (skyIrradiance(n) + sun * max(facing, 0.0)) + uMirrorGlow * sun * max(-facing, 0.0);
}

/** Lays the boat's reflection over the sky that this ray would otherwise see. */
vec3 mirrorBoat(vec3 sky, vec3 worldPos, vec3 worldDir, float blur) {
  vec3 ro = uMirrorAxes * (worldPos - uMirrorOrigin);
  vec3 rd = uMirrorAxes * worldDir;
  vec3 n;
  float jib = sailCover(ro, rd, uMirrorSails[3], uMirrorSails[4], uMirrorSails[5], blur, n);
  if (jib > 0.0) sky = mix(sky, clothLight(n, rd), jib);
  float main = sailCover(ro, rd, uMirrorSails[0], uMirrorSails[1], uMirrorSails[2], blur, n);
  if (main > 0.0) sky = mix(sky, clothLight(n, rd), main);
  float hull = hullCover(ro, rd, blur, n);
  if (hull > 0.0) {
    vec3 nWorld = n * uMirrorAxes;
    vec3 light = skyIrradiance(nWorld) + SUN_TINT * (uSunIntensity / 3.14159265) * max(dot(nWorld, SUN_DIR), 0.0);
    sky = mix(sky, uMirrorHullColor * light, hull);
  }
  return sky;
}

/** Share of sunlight that the sails and topsides leave on the water. */
float boatSunlight(vec3 worldPos) {
  vec3 ro = uMirrorAxes * (worldPos - uMirrorOrigin);
  vec3 rd = uMirrorAxes * SUN_DIR;
  vec3 n;
  float blocked = sailCover(ro, rd, uMirrorSails[0], uMirrorSails[1], uMirrorSails[2], 0.03, n);
  blocked = max(blocked, sailCover(ro, rd, uMirrorSails[3], uMirrorSails[4], uMirrorSails[5], 0.03, n));
  // Pale cloth lets some of the light through.
  blocked *= 1.0 - 0.6 * uMirrorGlow.r;
  return 1.0 - max(blocked, hullCover(ro, rd, 0.02, n));
}
`;
