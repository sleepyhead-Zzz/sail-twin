import {
  BufferAttribute,
  Color,
  DataTexture,
  LinearSRGBColorSpace,
  MeshStandardMaterial,
  NearestFilter,
  type BufferGeometry,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** [roughness, metalness] of every finish used by the small animated fittings. */
const FINISHES = {
  steel: [0.24, 0.9],
  carbon: [0.42, 0.25],
  leather: [0.74, 0.04],
  paint: [0.36, 0.05],
} as const;

export type HardwareFinish = keyof typeof FINISHES;

const FINISH_NAMES = Object.keys(FINISHES) as HardwareFinish[];

/** Tags a primitive with its colour and finish, so unlike parts can share one draw call. */
export function finishPart(
  geometry: BufferGeometry,
  color: string,
  finish: HardwareFinish,
): BufferGeometry {
  const { count } = geometry.getAttribute("position");
  const { r, g, b } = new Color(color);
  const colors = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const u = (FINISH_NAMES.indexOf(finish) + 0.5) / FINISH_NAMES.length;
  for (let i = 0; i < count; i++) {
    colors.set([r, g, b], i * 3);
    uvs.set([u, 0.5], i * 2);
  }
  geometry.setAttribute("color", new BufferAttribute(colors, 3));
  geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
  return geometry;
}

/** Welds finished parts into one geometry and frees the parts. */
export function mergeParts(parts: BufferGeometry[]): BufferGeometry {
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return merged;
}

/** One material for every finish: roughness and metalness come from a four-texel palette. */
export function createHardwareMaterial() {
  const texels = FINISH_NAMES.flatMap((name) => {
    const [roughness, metalness] = FINISHES[name];
    return [255, Math.round(roughness * 255), Math.round(metalness * 255), 255];
  });
  const palette = new DataTexture(new Uint8Array(texels), FINISH_NAMES.length, 1);
  palette.colorSpace = LinearSRGBColorSpace;
  palette.minFilter = NearestFilter;
  palette.magFilter = NearestFilter;
  palette.needsUpdate = true;
  const material = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 1,
    metalness: 1,
    roughnessMap: palette,
    metalnessMap: palette,
  });
  material.addEventListener("dispose", () => palette.dispose());
  return material;
}
