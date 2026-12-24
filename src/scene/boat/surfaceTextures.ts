import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  SRGBColorSpace,
} from "three";

type Rgb = readonly [r: number, g: number, b: number];

function createStripeTexture(
  width: number,
  height: number,
  colorAt: (x: number, y: number) => Rgb,
): DataTexture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set([...colorAt(x, y), 255], (y * width + x) * 4);
    }
  }
  const texture = new DataTexture(data, width, height);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** Cloth panels with stitched seams; V runs foot to head. */
export function createSailClothTexture(battens: readonly number[]): DataTexture {
  const height = 1024;
  const panels = 13;
  return createStripeTexture(2, height, (_, y) => {
    const v = (y + 0.5) / height;
    if (battens.some((batten) => Math.abs(v - batten) < 0.0028)) return [150, 160, 170];
    const panel = v * panels;
    const seam = Math.abs(panel - Math.round(panel)) < 0.018;
    if (seam) return [214, 211, 200];
    return Math.floor(panel) % 2 === 0 ? [246, 243, 234] : [241, 238, 228];
  });
}

/** Teak planks running fore and aft, for UVs in metres. */
export function createTeakTexture(): DataTexture {
  const texture = createStripeTexture(64, 1, (x) => {
    if (x < 6) return [44, 34, 28];
    return x % 11 < 4 ? [166, 116, 72] : [178, 127, 80];
  });
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(1 / 0.07, 1);
  return texture;
}
