import { describe, expect, expectTypeOf, it } from "vitest";
import { DEFAULT_WIND_PARAMS, DEG_TO_RAD } from "@/contracts";
import {
  createGeoProjector,
  normalizeLongitudeDeg,
  wrapLongitudeDeltaDeg,
  type AttitudeConverter,
} from "../coordinates";

it("uses the same Three.js component names and fixed order in both directions", () => {
  type Rotation = ReturnType<AttitudeConverter["toThreeEulerYXZ"]>;
  expectTypeOf<Rotation>().toEqualTypeOf<{
    readonly x: number;
    readonly y: number;
    readonly z: number;
    readonly order: "YXZ";
  }>();
  expectTypeOf<AttitudeConverter["fromThreeEulerYXZ"]>().parameter(0).toEqualTypeOf<Rotation>();
});

it("defaults to wind coming from northeast", () => {
  expect(DEFAULT_WIND_PARAMS.trueWindDirRad).toBe(Math.PI / 4);
});

describe("antimeridian (±180°) longitude projection", () => {
  const projector = createGeoProjector();

  it("wraps longitude deltas across ±180° without 360° jumps", () => {
    expect(wrapLongitudeDeltaDeg(-359.998)).toBeCloseTo(0.002, 12);
    expect(wrapLongitudeDeltaDeg(359.998)).toBeCloseTo(-0.002, 12);
    expect(wrapLongitudeDeltaDeg(180)).toBe(180);
    expect(wrapLongitudeDeltaDeg(-180)).toBe(-180);
    expect(normalizeLongitudeDeg(180.002)).toBeCloseTo(-179.998, 12);
    expect(normalizeLongitudeDeg(-180.002)).toBeCloseTo(179.998, 12);
  });

  it("projects and round-trips fixes crossing the antimeridian eastward and westward", () => {
    const eastOriginGeo = { latDeg: -17.5, lonDeg: 179.999 };
    const eastOrigin = {
      originGeo: eastOriginGeo,
      cosLat0: Math.cos(eastOriginGeo.latDeg * DEG_TO_RAD),
    };
    const acrossEast = { latDeg: -17.5, lonDeg: -179.999 };
    const localEast = projector.geoToLocal(acrossEast, eastOrigin);
    // 0.002° east at -17.5° latitude is ~212 m, NOT -38,000 km.
    expect(localEast.x).toBeGreaterThan(200);
    expect(localEast.x).toBeLessThan(230);
    expect(localEast.z).toBeCloseTo(0, 10);
    const restoredEast = projector.localToGeo(localEast, eastOrigin);
    expect(restoredEast.latDeg).toBeCloseTo(acrossEast.latDeg, 10);
    expect(restoredEast.lonDeg).toBeCloseTo(acrossEast.lonDeg, 10);

    const westOriginGeo = { latDeg: 52.0, lonDeg: -179.998 };
    const westOrigin = {
      originGeo: westOriginGeo,
      cosLat0: Math.cos(westOriginGeo.latDeg * DEG_TO_RAD),
    };
    const acrossWest = { latDeg: 52.0, lonDeg: 179.998 };
    const localWest = projector.geoToLocal(acrossWest, westOrigin);
    // 0.004° west at 52° latitude is ~-274 m.
    expect(localWest.x).toBeLessThan(-250);
    expect(localWest.x).toBeGreaterThan(-300);
    const restoredWest = projector.localToGeo(localWest, westOrigin);
    expect(restoredWest.latDeg).toBeCloseTo(acrossWest.latDeg, 10);
    expect(restoredWest.lonDeg).toBeCloseTo(acrossWest.lonDeg, 10);
  });
});
