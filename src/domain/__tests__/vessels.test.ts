import { describe, expect, it } from "vitest";
import { DEG_TO_RAD } from "@/contracts";
import {
  DEFAULT_VESSEL_PROFILE_ID,
  VESSEL_PROFILES,
  VESSEL_PROFILE_IDS,
  computeOptimalVmgAngles,
  getVesselProfile,
  samplePolarSpeedMps,
} from "../vessels";

describe("vessel profiles", () => {
  it("defines three physically distinct, balanced vessel profiles", () => {
    expect(VESSEL_PROFILE_IDS).toEqual(["trainer-7m", "racer-11m", "cruiser-13m"]);
    expect(DEFAULT_VESSEL_PROFILE_ID).toBe("racer-11m");

    const trainer = getVesselProfile("trainer-7m");
    const racer = getVesselProfile("racer-11m");
    const cruiser = getVesselProfile("cruiser-13m");

    expect(trainer.name).toBe("7m Training Keelboat");
    expect(racer.name).toBe("11m Racing Keelboat");
    expect(cruiser.name).toBe("13m Offshore Cruiser");

    expect(trainer.dimensions.loaM).toBeLessThan(racer.dimensions.loaM);
    expect(racer.dimensions.loaM).toBeLessThan(cruiser.dimensions.loaM);
    expect(trainer.dimensions.displacementKg).toBeLessThan(racer.dimensions.displacementKg);
    expect(racer.dimensions.displacementKg).toBeLessThan(cruiser.dimensions.displacementKg);
    expect(trainer.inertiaDiagonal.y).toBeLessThan(racer.inertiaDiagonal.y);
    expect(racer.inertiaDiagonal.y).toBeLessThan(cruiser.inertiaDiagonal.y);
    expect(trainer.stability.avsRad).toBeLessThan(racer.stability.avsRad);
    expect(racer.stability.avsRad).toBeLessThan(cruiser.stability.avsRad);

    for (const id of VESSEL_PROFILE_IDS) {
      const profile = VESSEL_PROFILES[id];
      const { buoyancyStations: stations, beamM, loaM } = profile.dimensions;
      expect(stations).toHaveLength(8);
      expect(stations.reduce((sum, s) => sum + s.weight, 0)).toBeCloseTo(1, 12);
      expect(stations.reduce((sum, s) => sum + s.z * s.weight, 0)).toBeCloseTo(0, 12);
      expect(stations.reduce((sum, s) => sum + s.x * s.weight, 0)).toBeCloseTo(0, 12);
      for (const s of stations) {
        expect(Math.abs(s.x)).toBeLessThanOrEqual(beamM / 2);
        expect(Math.abs(s.z)).toBeLessThanOrEqual(loaM / 2);
      }

      // Polar table structure invariants.
      const { twsMps, twaRad, speedsMps } = profile.polar;
      expect(speedsMps).toHaveLength(twsMps.length);
      for (let i = 1; i < twsMps.length; i++) {
        expect(twsMps[i]!).toBeGreaterThan(twsMps[i - 1]!);
      }
      for (let j = 1; j < twaRad.length; j++) {
        expect(twaRad[j]!).toBeGreaterThan(twaRad[j - 1]!);
      }
      for (const row of speedsMps) {
        expect(row).toHaveLength(twaRad.length);
        for (const v of row) {
          expect(Number.isFinite(v)).toBe(true);
          expect(v).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});

describe("samplePolarSpeedMps", () => {
  const racer = getVesselProfile("racer-11m");

  it("returns 0 below 0.5 m/s wind or inside the no-go zone", () => {
    expect(samplePolarSpeedMps(racer, 0, Math.PI / 2)).toBe(0);
    expect(samplePolarSpeedMps(racer, 0.49, Math.PI / 2)).toBe(0);
    expect(samplePolarSpeedMps(racer, 10, 0)).toBe(0);
    expect(samplePolarSpeedMps(racer, 10, racer.noGoRad - 0.01)).toBe(0);
    expect(samplePolarSpeedMps(racer, 10, -(racer.noGoRad - 0.01))).toBe(0);
  });

  it("performs exact grid lookup, symmetric signed TWA handling, clamping, and bilinear interpolation", () => {
    const { twsMps, twaRad, speedsMps } = racer.polar;
    // Grid vertex (tws=10 index 4, twa=90° index 5).
    expect(samplePolarSpeedMps(racer, twsMps[4]!, twaRad[5]!)).toBeCloseTo(speedsMps[4]![5]!, 12);
    // Symmetry for port/starboard TWA.
    expect(samplePolarSpeedMps(racer, 10, -Math.PI / 2)).toBeCloseTo(
      samplePolarSpeedMps(racer, 10, Math.PI / 2),
      12,
    );
    // Clamping above 25 m/s and beyond π.
    expect(samplePolarSpeedMps(racer, 40, Math.PI / 2)).toBeCloseTo(
      samplePolarSpeedMps(racer, 25, Math.PI / 2),
      12,
    );
    expect(samplePolarSpeedMps(racer, 10, 4)).toBeCloseTo(
      samplePolarSpeedMps(racer, 10, Math.PI),
      12,
    );

    // Bilinear midpoint between tws[2]=5 and tws[3]=7.5, twa[4]=70° and twa[5]=90°.
    const midTws = (twsMps[2]! + twsMps[3]!) / 2;
    const midTwa = (twaRad[4]! + twaRad[5]!) / 2;
    const expected =
      0.25 * (speedsMps[2]![4]! + speedsMps[2]![5]! + speedsMps[3]![4]! + speedsMps[3]![5]!);
    expect(samplePolarSpeedMps(racer, midTws, midTwa)).toBeCloseTo(expected, 12);
  });
});

describe("computeOptimalVmgAngles", () => {
  it("returns default layline angles and zero VMG below 0.5 m/s", () => {
    const racer = getVesselProfile("racer-11m");
    const calm = computeOptimalVmgAngles(racer, 0.2);
    expect(calm.upwindTwaRad).toBeCloseTo(45 * DEG_TO_RAD, 12);
    expect(calm.downwindTwaRad).toBeCloseTo(145 * DEG_TO_RAD, 12);
    expect(calm.upwindVmgMps).toBe(0);
    expect(calm.downwindVmgMps).toBe(0);
  });

  it("finds true upwind and downwind VMG maxima across all vessel profiles", () => {
    for (const id of VESSEL_PROFILE_IDS) {
      const vessel = getVesselProfile(id);
      const opt = computeOptimalVmgAngles(vessel, 8);
      expect(opt.upwindTwaRad).toBeGreaterThanOrEqual(vessel.noGoRad);
      expect(opt.upwindTwaRad).toBeLessThanOrEqual(60 * DEG_TO_RAD);
      expect(opt.downwindTwaRad).toBeGreaterThanOrEqual(125 * DEG_TO_RAD);
      expect(opt.downwindTwaRad).toBeLessThanOrEqual(175 * DEG_TO_RAD);
      expect(opt.upwindVmgMps).toBeGreaterThan(1.5);
      expect(opt.downwindVmgMps).toBeGreaterThan(2.0);

      // Verify optimality against sample angles in the search range.
      for (let deg = 38; deg <= 85; deg += 3) {
        const twa = deg * DEG_TO_RAD;
        expect(opt.upwindVmgMps + 1e-9).toBeGreaterThanOrEqual(
          samplePolarSpeedMps(vessel, 8, twa) * Math.cos(twa),
        );
      }
      for (let deg = 95; deg <= 180; deg += 3) {
        const twa = deg * DEG_TO_RAD;
        expect(opt.downwindVmgMps + 1e-9).toBeGreaterThanOrEqual(
          samplePolarSpeedMps(vessel, 8, twa) * Math.abs(Math.cos(twa)),
        );
      }
    }
  });
});
