import { describe, expect, it } from "vitest";
import { BufferGeometry, Float32BufferAttribute } from "three";
import { VESSEL_PROFILE_IDS } from "@/domain";
import { VESSEL_MODEL_URLS } from "../boat/GlbSailboatModel";
import { HULL_FINISHES, groupHullByFinish } from "../boat/glbMaterials";

type Triangle = readonly [number, number, number][];

const TOPSIDES: Triangle = [
  [1.7, 0.2, 0],
  [1.7, 0.2, 0.4],
  [1.7, 0.6, 0],
];
const SIDE_DECK: Triangle = [
  [1.4, 1.05, 0],
  [1.4, 1.05, 0.4],
  [1.6, 1.05, 0],
];
const LIFELINE: Triangle = [
  [1.65, 1.6, 0],
  [1.65, 1.6, 0.4],
  [1.65, 1.62, 0],
];
const COACHROOF: Triangle = [
  [0.4, 1.6, 0],
  [0.4, 1.6, 0.4],
  [0.6, 1.6, 0],
];
const COCKPIT_SOLE: Triangle = [
  [0.2, 0.5, 0],
  [0.2, 0.5, 0.4],
  [0.6, 0.5, 0],
];

describe("groupHullByFinish", () => {
  it("sorts every triangle into the finish it is made of", () => {
    const parts = [COACHROOF, LIFELINE, TOPSIDES, COCKPIT_SOLE, SIDE_DECK];
    const source = new BufferGeometry();
    source.setAttribute("position", new Float32BufferAttribute(parts.flat(2), 3));
    source.setIndex(Array.from({ length: parts.length * 3 }, (_, i) => i));

    const grouped = groupHullByFinish(source);
    const index = grouped.getIndex()!;
    const partsOf = (finish: (typeof HULL_FINISHES)[number]) => {
      const group = grouped.groups[HULL_FINISHES.indexOf(finish)]!;
      const found = [];
      for (let i = 0; i < group.count; i += 3) {
        found.push(parts[index.getX(group.start + i) / 3]);
      }
      return found;
    };
    expect(partsOf("gelcoat")).toEqual([TOPSIDES]);
    expect(partsOf("stainless")).toEqual([LIFELINE]);
    expect(partsOf("deck")).toEqual([COACHROOF, COCKPIT_SOLE, SIDE_DECK]);
    expect(index.count).toBe(source.getIndex()!.count);
    expect(source.groups).toEqual([]);
  });
});

describe("VESSEL_MODEL_URLS zero-404 routing", () => {
  it("maps every vessel profile to an existing .glb asset on disk", () => {
    const modelFilesOnDisk = Object.keys(import.meta.glob("/public/models/*"));
    for (const vesselId of VESSEL_PROFILE_IDS) {
      const url = VESSEL_MODEL_URLS[vesselId];
      expect(url.startsWith("/models/")).toBe(true);
      expect(url.endsWith(".glb")).toBe(true);
      expect(modelFilesOnDisk).toContain(`/public${url}`);
    }
  });
});
