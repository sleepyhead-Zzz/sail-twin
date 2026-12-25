import {
  AdditiveBlending,
  ClampToEdgeWrapping,
  Color,
  DataTexture,
  DoubleSide,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  SRGBColorSpace,
  ShaderMaterial,
  type IUniform,
  type Texture,
} from "three";
import type { HarborObstacleSpec } from "@/contracts";
import {
  BLACK_TEXEL,
  FLAT_NORMAL_TEXEL,
  WHITE_TEXEL,
  tileColorTexture,
  tileDataTexture,
} from "../../TextureUniform";
import { TEXTURE_ASSETS } from "../../assets";
import { oceanWaves } from "../../ocean/waveUniforms";
import { atmosphereUniforms } from "../../sky/atmosphere";
import { createLighthouseGeometries, own } from "./geometries";
import {
  BEAM_FADE_TAU_SEC,
  BEAM_FRAGMENT,
  BEAM_VERTEX,
  FOAM_SKIRT_FRAGMENT,
  FOAM_SKIRT_VERTEX,
  LAMP_COLOR,
} from "./shaders";

export const HARBOR_PBR_TEXTURE_URLS = {
  stoneAlbedo: TEXTURE_ASSETS.harborStoneAlbedo,
  stoneNormal: TEXTURE_ASSETS.harborStoneNormal,
  stoneRoughness: TEXTURE_ASSETS.harborStoneRoughness,
  timberAlbedo: TEXTURE_ASSETS.harborTimberAlbedo,
  timberNormal: TEXTURE_ASSETS.harborTimberNormal,
  timberRoughness: TEXTURE_ASSETS.harborTimberRoughness,
  concreteAlbedo: TEXTURE_ASSETS.harborConcreteAlbedo,
  concreteNormal: TEXTURE_ASSETS.harborConcreteNormal,
  towerAlbedo: TEXTURE_ASSETS.lighthouseTowerAlbedo,
  towerNormal: TEXTURE_ASSETS.lighthouseTowerNormal,
} as const;

export type BeaconColor = NonNullable<HarborObstacleSpec["beaconColor"]>;
type Rgb = readonly [r: number, g: number, b: number];

const BEACON_LANTERN_HEX: Readonly<Record<BeaconColor, string>> = {
  red: "#d61f26",
  green: "#0f9d4f",
  white: "#f1f5f9",
};

function paint(color: string, roughness: number, metalness = 0): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, roughness, metalness });
}

/** The mean colours of a photograph, listed from its bottom band up, to show until it has loaded. */
function createStandIn(...bands: readonly Rgb[]): Texture {
  const texels = new Uint8Array(bands.flatMap((rgb) => [...rgb, 255]));
  const texture = new DataTexture(texels, 1, bands.length);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export interface PhotoSlot {
  readonly url: string;
  readonly uniform: IUniform<Texture>;
  readonly onLoad: (texture: Texture) => void;
}

/**
 * Lets `TextureUniform` stream a photograph into the same built-in slot of some materials. The slot
 * is never empty, so three.js keeps the shader it compiled for the stand-in.
 */
function photoSlot(
  url: string,
  slot: "map" | "normalMap" | "roughnessMap",
  ...materials: readonly [MeshStandardMaterial, ...MeshStandardMaterial[]]
): PhotoSlot {
  return {
    url,
    uniform: {
      get value() {
        return materials[0][slot]!;
      },
      set value(texture) {
        for (const material of materials) material[slot] = texture;
      },
    },
    onLoad: slot === "map" ? tileColorTexture : tileDataTexture,
  };
}

/** Per-post lantern handle so posts of the same color pulse independently without shared mutation. */
export function createBeaconLantern(color: BeaconColor) {
  const hex = BEACON_LANTERN_HEX[color];
  const material = new MeshStandardMaterial({ color: hex, emissive: hex, roughness: 0.25 });
  return {
    material,
    setLevel(level: number): void {
      material.emissiveIntensity = 0.35 + 2 * level;
    },
    dispose(): void {
      material.dispose();
    },
  };
}

export function createHarborMaterials() {
  const stoneStandIn = createStandIn([128, 125, 118]);
  const timberStandIn = createStandIn([150, 144, 135]);
  const concreteStandIn = createStandIn([162, 162, 158]);
  const stone = {
    map: stoneStandIn,
    normalMap: FLAT_NORMAL_TEXEL,
    roughnessMap: WHITE_TEXEL,
    vertexColors: true,
  };
  const stoneArmor = new MeshStandardMaterial(stone);
  const wetStone = new MeshStandardMaterial({ ...stone, roughness: 0.5 });
  const timberDeck = new MeshStandardMaterial({
    map: timberStandIn,
    normalMap: FLAT_NORMAL_TEXEL,
    roughnessMap: WHITE_TEXEL,
  });
  const cast = { map: concreteStandIn, normalMap: FLAT_NORMAL_TEXEL };
  const concrete = new MeshStandardMaterial({ ...cast, roughness: 0.86, vertexColors: true });
  const postColumn = new MeshStandardMaterial({
    ...cast,
    color: new Color(2, 2, 2),
    roughness: 0.62,
  });

  const uFoam: IUniform<Texture> = { value: BLACK_TEXEL };
  const urls = HARBOR_PBR_TEXTURE_URLS;
  return {
    ...own({
      stoneStandIn,
      timberStandIn,
      concreteStandIn,
      stoneArmor,
      wetStone,
      timberDeck,
      concrete,
      postColumn,
      rubberFender: paint("#1c2228", 0.78, 0.08),
      steelBollard: paint("#cfd8df", 0.3, 0.85),
      wroughtIron: paint("#23292d", 0.55, 0.6),
      daymarkRed: paint("#c3161c", 0.45),
      daymarkGreen: paint("#0b7d3b", 0.45),
      foamSkirt: new ShaderMaterial({
        uniforms: { ...oceanWaves.uniforms, ...atmosphereUniforms.uniforms, uFoam },
        vertexShader: FOAM_SKIRT_VERTEX,
        fragmentShader: FOAM_SKIRT_FRAGMENT,
        transparent: true,
        depthWrite: false,
      }),
    }),
    /** In the group order of `buildBreakwaterArmorGeometry`. */
    armorFaces: [stoneArmor, wetStone],
    photos: [
      photoSlot(urls.stoneAlbedo, "map", stoneArmor, wetStone),
      photoSlot(urls.stoneNormal, "normalMap", stoneArmor, wetStone),
      photoSlot(urls.stoneRoughness, "roughnessMap", stoneArmor, wetStone),
      photoSlot(urls.timberAlbedo, "map", timberDeck),
      photoSlot(urls.timberNormal, "normalMap", timberDeck),
      photoSlot(urls.timberRoughness, "roughnessMap", timberDeck),
      photoSlot(urls.concreteAlbedo, "map", concrete, postColumn),
      photoSlot(urls.concreteNormal, "normalMap", concrete, postColumn),
      { url: TEXTURE_ASSETS.foamNoise, uniform: uFoam, onLoad: tileDataTexture },
    ],
  };
}

export type HarborMaterials = ReturnType<typeof createHarborMaterials>;

export function createLighthouseAssets(waterlineY: number) {
  const white: Rgb = [205, 202, 196];
  const red: Rgb = [180, 82, 76];
  const towerStandIn = createStandIn(white, red, white, red);
  const masonry = new MeshStandardMaterial({
    map: towerStandIn,
    normalMap: FLAT_NORMAL_TEXEL,
    roughness: 0.72,
  });
  const lamp = new MeshStandardMaterial({
    color: "#9fb8ac",
    emissive: LAMP_COLOR,
    emissiveIntensity: 0,
    roughness: 0.12,
    metalness: 0.5,
  });
  const uBeamStrength = { value: 0 };
  const wrapAround = ({ onLoad, ...slot }: PhotoSlot): PhotoSlot => ({
    ...slot,
    onLoad(texture) {
      onLoad(texture);
      texture.wrapT = ClampToEdgeWrapping;
    },
  });
  return {
    ...own({
      ...createLighthouseGeometries(waterlineY),
      towerStandIn,
      masonry,
      lamp,
      domePaint: paint("#1d2a2c", 0.34, 0.2),
      pane: new MeshPhysicalMaterial({
        color: "#cfe3ea",
        roughness: 0.05,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
      }),
      lightCone: new ShaderMaterial({
        uniforms: { ...atmosphereUniforms.uniforms, uBeamStrength },
        vertexShader: BEAM_VERTEX,
        fragmentShader: BEAM_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        side: DoubleSide,
      }),
    }),
    photos: [
      photoSlot(HARBOR_PBR_TEXTURE_URLS.towerAlbedo, "map", masonry),
      photoSlot(HARBOR_PBR_TEXTURE_URLS.towerNormal, "normalMap", masonry),
    ].map(wrapAround),
    /** Eases the lamp towards `target`; `aim` is 1 while a beam points straight at the viewer. */
    shine(target: number, aim: number, deltaSec: number): number {
      const blend = 1 - Math.exp(-Math.min(deltaSec, 0.25) / BEAM_FADE_TAU_SEC);
      uBeamStrength.value += (target - uBeamStrength.value) * blend;
      lamp.emissiveIntensity = uBeamStrength.value * (4 + 20 * aim ** 80);
      return uBeamStrength.value;
    },
  };
}
