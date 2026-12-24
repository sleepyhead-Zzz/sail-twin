import { describe, expect, it } from "vitest";
import type { BufferGeometry } from "three";
import { BOAT_RIG_DIMENSIONS } from "@/contracts";
import * as boat from "../boat/hullGeometry";

const { bowZ, sternZ, beamM, draftM, freeboardM, rudderDepthM } = BOAT_RIG_DIMENSIONS;

function bounds(geometry: BufferGeometry) {
  geometry.computeBoundingBox();
  return geometry.boundingBox!;
}

/** Positive for a closed surface with outward winding. */
function signedVolume(geometry: BufferGeometry): number {
  const p = geometry.getAttribute("position");
  const index = geometry.getIndex()!;
  let volume = 0;
  for (let i = 0; i < index.count; i += 3) {
    const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    const crossX = p.getY(b) * p.getZ(c) - p.getZ(b) * p.getY(c);
    const crossY = p.getZ(b) * p.getX(c) - p.getX(b) * p.getZ(c);
    const crossZ = p.getX(b) * p.getY(c) - p.getY(b) * p.getX(c);
    volume += (p.getX(a) * crossX + p.getY(a) * crossY + p.getZ(a) * crossZ) / 6;
  }
  return volume;
}

describe("hull lofting", () => {
  it("fills the contract dimensions", () => {
    const box = bounds(boat.createHullGeometry());
    expect(box.min.z).toBeCloseTo(bowZ, 5);
    expect(box.max.z).toBeCloseTo(sternZ, 5);
    expect(box.max.x).toBeGreaterThan((beamM / 2) * 0.995);
    expect(box.max.x).toBeLessThanOrEqual(beamM / 2);
    expect(box.min.x).toBeCloseTo(-box.max.x, 5);
    expect(box.max.y).toBeGreaterThanOrEqual(freeboardM);
    expect(bounds(boat.createKeelGeometry()).min.y).toBeCloseTo(-draftM, 2);
    expect(bounds(boat.createRudderGeometry()).min.y).toBeCloseTo(-rudderDepthM, 5);
  });

  it("puts the antifouling edge exactly on the waterline", () => {
    const hull = boat.createHullGeometry();
    const p = hull.getAttribute("position");
    const index = hull.getIndex()!;
    const antifouling = hull.groups[boat.HULL_MATERIAL_SLOTS.indexOf("antifouling")]!;
    let top = -Infinity;
    for (let i = 0; i < antifouling.count; i++) {
      top = Math.max(top, p.getY(index.getX(antifouling.start + i)));
    }
    expect(top).toBe(0);
  });

  it("winds the hull outward on both sides", () => {
    const hull = boat.createHullGeometry();
    const p = hull.getAttribute("position");
    const n = hull.getAttribute("normal");
    for (let i = 0; i < p.count; i++) {
      const facingZ = Math.abs(n.getZ(i)) > 0.8;
      if (Math.abs(p.getX(i)) > 0.05 && !facingZ) {
        expect(n.getX(i) * Math.sign(p.getX(i))).toBeGreaterThan(-0.15);
      }
    }
    // Displaced and topside volume: wrong winding would flip the sign.
    expect(signedVolume(hull)).toBeGreaterThan(0);
  });

  it("winds closed appendages outward", () => {
    expect(signedVolume(boat.createKeelGeometry())).toBeGreaterThan(0.1);
    expect(signedVolume(boat.createRudderGeometry())).toBeGreaterThan(0.01);
  });

  it("faces the deck and coachroof upward", () => {
    for (const geometry of [boat.createDeckGeometry(), boat.createCoachroofGeometry()]) {
      const n = geometry.getAttribute("normal");
      let up = 0;
      for (let i = 0; i < n.count; i++) up += n.getY(i);
      expect(up / n.count).toBeGreaterThan(0.3);
    }
  });

  it("builds every part from finite coordinates", () => {
    const creators = Object.entries(boat).filter(([name]) => name.startsWith("create"));
    expect(creators.length).toBeGreaterThan(10);
    for (const [name, create] of creators) {
      const geometry = (create as () => BufferGeometry)();
      for (const key of ["position", "normal"]) {
        const { array } = geometry.getAttribute(key);
        expect(array.length, name).toBeGreaterThan(0);
        expect(
          Array.from(array).every((value) => Number.isFinite(value)),
          `${name} ${key}`,
        ).toBe(true);
      }
    }
  });
});
