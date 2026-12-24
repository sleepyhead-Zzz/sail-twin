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
