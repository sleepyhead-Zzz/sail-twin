import { Suspense, useEffect } from "react";
import { useTexture } from "@react-three/drei";
import { DataTexture, RepeatWrapping, SRGBColorSpace, type IUniform, type Texture } from "three";
import { ErrorBoundary } from "./ErrorBoundary";

interface Props {
  readonly url: string;
  readonly uniform: IUniform<Texture>;
  readonly onLoad?: (texture: Texture) => void;
}

function texel(r: number, g: number, b: number): Texture {
  const texture = new DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  texture.needsUpdate = true;
  return texture;
}

/** Neutral stand-ins, bound until the real texture arrives and kept if it never does. */
export const FLAT_NORMAL_TEXEL = texel(128, 128, 255);
export const WHITE_TEXEL = texel(255, 255, 255);
export const BLACK_TEXEL = texel(0, 0, 0);

export function tileDataTexture(texture: Texture): void {
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
}

export function tileColorTexture(texture: Texture): void {
  texture.colorSpace = SRGBColorSpace;
  tileDataTexture(texture);
}

/** Returns the undo, which puts the neutral texel back. */
function bindTexture(uniform: IUniform<Texture>, texture: Texture): () => void {
  const placeholder = uniform.value;
  uniform.value = texture;
  return () => {
    uniform.value = placeholder;
  };
}

function LoadedTexture({ url, uniform, onLoad = tileDataTexture }: Props) {
  const texture = useTexture(url, onLoad);
  useEffect(() => bindTexture(uniform, texture), [texture, uniform]);
  return null;
}

/** Streams a tiling texture into a uniform without ever hiding the material that uses it. */
export function TextureUniform(props: Props) {
  return (
    <ErrorBoundary fallback={null}>
      <Suspense fallback={null}>
        <LoadedTexture {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
