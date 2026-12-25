import { BufferAttribute, Color, MeshPhysicalMaterial, MeshStandardMaterial } from "three";
import type { BufferGeometry, Material } from "three";
import type { VesselProfileId } from "@/contracts";

export interface VesselLivery {
  readonly gelcoatTint: string;
  readonly proceduralHull: string;
  readonly proceduralBootstripe: string;
  readonly proceduralBottom: string;
  readonly sparTint: string;
}

/** Distinct marine hull & bootstripe palettes distinguishing the 7m, 11m, and 13m vessel classes. */
export const VESSEL_LIVERIES: Readonly<Record<VesselProfileId, VesselLivery>> = {
  "trainer-7m": {
    gelcoatTint: "#dbeeff",
    proceduralHull: "#e8f3fa",
    proceduralBootstripe: "#0284c7",
    proceduralBottom: "#173247",
    sparTint: "#cfd6dc",
  },
  "racer-11m": {
    gelcoatTint: "#ffffff",
    proceduralHull: "#f3f5f4",
    proceduralBootstripe: "#b3262e",
    proceduralBottom: "#1d3a4d",
    sparTint: "#2a3138",
  },
  "cruiser-13m": {
    gelcoatTint: "#b9cadc",
    proceduralHull: "#223b56",
    proceduralBootstripe: "#d4a84b",
    proceduralBottom: "#132333",
    sparTint: "#d5d8dc",
  },
};

export function getVesselLivery(id: VesselProfileId): VesselLivery {
  return VESSEL_LIVERIES[id];
}

/*
 * sailboat.glb bakes one half-matt dielectric over the whole boat. Its colour and normal maps stay;
 * the finishes are told apart here so gelcoat, teak, stainless and carbon each catch the sky.
 */

const STERN = { z: 5.5, sheerY: 0.97 } as const;
const BOW = { z: -5.5, sheerY: 1.27 } as const;
/** Beam is measured in slices this long. */
const SLICE_M = 0.5;
const SLICES = Math.round((STERN.z - BOW.z) / SLICE_M) + 1;

function sheerAt(z: number): number {
  return STERN.sheerY + ((BOW.sheerY - STERN.sheerY) * (STERN.z - z)) / (STERN.z - BOW.z);
}

function sliceAt(z: number): number {
  return Math.min(SLICES - 1, Math.max(0, Math.round((z - BOW.z) / SLICE_M)));
}

/** Material slots of the finished hull, in group order. */
export const HULL_FINISHES = ["gelcoat", "stainless", "deck"] as const;

/** Copies the hull with its triangles sorted into one draw group per finish. */
export function groupHullByFinish(source: BufferGeometry): BufferGeometry {
  const position = source.getAttribute("position");
  const index = source.getIndex();
  if (!index) throw new Error("Expected an indexed hull");

  const halfBeam = new Float32Array(SLICES);
  for (let i = 0; i < position.count; i++) {
    const z = position.getZ(i);
    if (position.getY(i) > sheerAt(z)) continue;
    const slice = sliceAt(z);
    halfBeam[slice] = Math.max(halfBeam[slice]!, Math.abs(position.getX(i)));
  }

  function finishOf(a: number, b: number, c: number): (typeof HULL_FINISHES)[number] {
    const x = (position.getX(a) + position.getX(b) + position.getX(c)) / 3;
    const y = (position.getY(a) + position.getY(b) + position.getY(c)) / 3;
    const z = (position.getZ(a) + position.getZ(b) + position.getZ(c)) / 3;
    const sheerY = sheerAt(z);
    // Pulpit, pushpit and lifelines stand clear of the deck edge; everything else up there is inboard.
    if (y > sheerY + 0.12) return Math.abs(x) > 0.75 * halfBeam[sliceAt(z)]! ? "stainless" : "deck";
    const e1x = position.getX(b) - position.getX(a);
    const e1y = position.getY(b) - position.getY(a);
    const e1z = position.getZ(b) - position.getZ(a);
    const e2x = position.getX(c) - position.getX(a);
    const e2y = position.getY(c) - position.getY(a);
    const e2z = position.getZ(c) - position.getZ(a);
    const ny = e1z * e2x - e1x * e2z;
    const area = Math.hypot(e1y * e2z - e1z * e2y, ny, e1x * e2y - e1y * e2x);
    // Upward faces below the sheer are teak: side decks, cockpit sole and benches.
    return y < sheerY - 0.03 && ny <= 0.7 * area ? "gelcoat" : "deck";
  }

  const triangles: Record<(typeof HULL_FINISHES)[number], number[]> = {
    gelcoat: [],
    stainless: [],
    deck: [],
  };
  for (let i = 0; i < index.count; i += 3) {
    const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    triangles[finishOf(a, b, c)].push(a, b, c);
  }

  const geometry = source.clone();
  geometry.clearGroups();
  const sorted = new Uint32Array(index.count);
  let start = 0;
  HULL_FINISHES.forEach((finish, slot) => {
    const { length } = triangles[finish];
    sorted.set(triangles[finish], start);
    geometry.addGroup(start, length, slot);
    start += length;
  });
  geometry.setIndex(new BufferAttribute(sorted, 1));
  return geometry;
}

/** Roughness multiplies the baked map, which sits near 0.6 across the boat. */
export function createFinishes(source: Material) {
  if (!(source instanceof MeshStandardMaterial)) throw new Error("Expected a PBR boat material");
  const { map, normalMap, normalScale, roughnessMap } = source;
  const baked = { map, normalMap, normalScale, roughnessMap };
  const gelcoat = new MeshPhysicalMaterial({
    ...baked,
    roughness: 0.32,
    clearcoat: 1,
    clearcoatRoughness: 0.06,
  });
  const stainless = new MeshStandardMaterial({ ...baked, roughness: 0.42, metalness: 0.9 });
  const deck = new MeshStandardMaterial({ ...baked, roughness: 1.3 });
  const carbon = new MeshPhysicalMaterial({
    ...baked,
    roughness: 0.5,
    metalness: 0.85,
    clearcoat: 0.6,
    clearcoatRoughness: 0.18,
  });
  const liveryColor = new Color();
  return {
    hull: [gelcoat, stainless, deck],
    gelcoat,
    carbon,
    applyLivery(vesselId: VesselProfileId) {
      const livery = VESSEL_LIVERIES[vesselId];
      gelcoat.color.copy(liveryColor.set(livery.gelcoatTint));
    },
    dispose() {
      for (const material of [gelcoat, stainless, deck, carbon]) material.dispose();
    },
  };
}
