import { BufferAttribute, BufferGeometry, DoubleSide, ShaderMaterial, Vector2 } from "three";
import { SKY_GLSL, atmosphereUniforms } from "../sky/atmosphere";
import { useDisposable } from "../useDisposable";
import { sailChords, sailPoint, type SailPlan } from "./sailGeometry";
import { SAIL_SHAPE_GLSL, type SailUniforms } from "./sailShader";

export interface YarnSpec {
  readonly u: number;
  readonly v: number;
  /** Which face of the cloth the yarn lies on; 0 trails off the leech. */
  readonly side: -1 | 0 | 1;
  readonly color: readonly [number, number, number];
}

const RED = [0.84, 0.05, 0.08] as const;
const GREEN = [0.01, 0.52, 0.2] as const;
const ORANGE = [0.95, 0.24, 0.03] as const;
const LEVELS = [0.28, 0.54, 0.78] as const;

export const LEECH_YARNS: readonly YarnSpec[] = LEVELS.map((v) => ({
  u: 1,
  v,
  side: 0,
  color: ORANGE,
}));
export const LUFF_YARNS: readonly YarnSpec[] = LEVELS.flatMap((v) => [
  { u: 0.2, v, side: -1 as const, color: RED },
  { u: 0.2, v, side: 1 as const, color: GREEN },
]);

const SEGMENTS = 6;
const LENGTH_M = 0.34;
const HALF_WIDTH_M = 0.012;

/** Ribbons rooted on the cloth, trailing aft. Every yarn of a sail shares one draw call. */
export function createYarnGeometry(plan: SailPlan, yarns: readonly YarnSpec[]): BufferGeometry {
  const perYarn = (SEGMENTS + 1) * 2;
  const position = new Float32Array(yarns.length * perYarn * 3);
  const root = new Float32Array(yarns.length * perYarn * 4);
  const color = new Float32Array(yarns.length * perYarn * 3);
  const indices: number[] = [];
  yarns.forEach((yarn, n) => {
    const [, y, z] = sailPoint(plan, yarn.u, yarn.v);
    for (let i = 0; i <= SEGMENTS; i++) {
      const along = i / SEGMENTS;
      for (let edge = 0; edge < 2; edge++) {
        const k = n * perYarn + i * 2 + edge;
        position.set([0, y + (edge ? HALF_WIDTH_M : -HALF_WIDTH_M), z + along * LENGTH_M], k * 3);
        root.set([yarn.u, yarn.v, yarn.side, along], k * 4);
        color.set(yarn.color, k * 3);
      }
      if (i < SEGMENTS) {
        const a = n * perYarn + i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(position, 3));
  geometry.setAttribute("aRoot", new BufferAttribute(root, 4));
  geometry.setAttribute("aColor", new BufferAttribute(color, 3));
  geometry.setIndex(indices);
  return geometry;
}

const VERTEX = /* glsl */ `
attribute vec4 aRoot;
attribute vec3 aColor;
varying vec3 vColor;
varying vec3 vWorld;
${SAIL_SHAPE_GLSL}
void main() {
  vColor = aColor;
  float along = aRoot.w;
  // The root rides on the cambered cloth; the tail follows the cloth's own slope.
  float slope = (sailOffset(aRoot.xy) - sailOffset(aRoot.xy - vec2(0.02, 0.0))) / 0.02
    / max(mix(uChord.x, uChord.y, aRoot.y), 0.1);
  float seed = 6.2832 * fract(aRoot.y * 3.7 + 0.31 * aRoot.z);
  // Attached flow keeps a yarn straight; a luffing sail throws it about.
  float wave = (0.05 + 0.95 * uLuff) * sin(uLuffPhase + seed - 4.0 * along);
  vec3 p = position;
  p.x += sailOffset(aRoot.xy) + 0.028 * aRoot.z + ${LENGTH_M.toFixed(2)} * along * slope
    + 0.17 * along * along * wave;
  p.y -= 0.12 * along * along * uLuff * (0.5 + 0.5 * wave);
  vec4 world = modelMatrix * vec4(p, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying vec3 vWorld;
${SKY_GLSL}
void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = max(length(toEye), 1e-4);
  vec3 light = skyIrradiance(vec3(0.0, 0.5, 0.0)) + SUN_TINT * (0.16 * uSunIntensity);
  gl_FragColor = vec4(applyHaze(vColor * light, toEye / dist, dist), 1.0);
}
`;

function createYarnAssets(plan: SailPlan, yarns: readonly YarnSpec[], shared: SailUniforms) {
  const geometry = createYarnGeometry(plan, yarns);
  const material = new ShaderMaterial({
    uniforms: {
      ...atmosphereUniforms.uniforms,
      uCamber: shared.uCamber,
      uLuff: shared.uLuff,
      uLuffPhase: shared.uLuffPhase,
      uChord: { value: new Vector2(...sailChords(plan)) },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: DoubleSide,
  });
  return {
    geometry,
    material,
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}

interface Props {
  readonly plan: SailPlan;
  readonly yarns: readonly YarnSpec[];
  readonly uniforms: SailUniforms;
}

/** Tell-tales that ride the live camber: streaming when the flow is attached, wild when luffing. */
export function TellTales({ plan, yarns, uniforms }: Props) {
  const { geometry, material } = useDisposable(
    () => createYarnAssets(plan, yarns, uniforms),
    [plan, yarns, uniforms],
  );
  return <mesh name="TellTales" geometry={geometry} material={material} frustumCulled={false} />;
}
