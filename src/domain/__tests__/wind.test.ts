import { describe, expect, it } from "vitest";
import {
  createAttitudeConverter,
  createWindModel,
  headingToForwardXZ,
  headingToStarboardXZ,
} from "../index";

describe("boat frame", () => {
  it("rotates forward and starboard clockwise from north and east", () => {
    expect(headingToForwardXZ(0)).toMatchObject({ x: 0, z: -1 });
    expect(headingToStarboardXZ(0)).toMatchObject({ x: 1, z: 0 });
    const forward = headingToForwardXZ(Math.PI / 2);
    const right = headingToStarboardXZ(Math.PI / 2);
    expect(forward.x).toBeCloseTo(1, 12);
    expect(right.z).toBeCloseTo(1, 12);
    expect(forward.x * right.x + forward.z * right.z).toBeCloseTo(0, 12);
  });

  it("round-trips signed YXZ components exactly", () => {
    const converter = createAttitudeConverter();
    const pose = { headingRad: 5.9, pitchRad: 0.1, rollRad: -0.3 };
    const euler = { x: 0.1, y: -5.9, z: 0.3, order: "YXZ" } as const;
    expect(converter.toThreeEulerYXZ(pose)).toStrictEqual(euler);
    expect(converter.fromThreeEulerYXZ(euler)).toStrictEqual(pose);
    expect(converter.toEulerYXZ(pose)).toStrictEqual(euler);
    expect(converter.fromEulerYXZ(euler)).toStrictEqual(pose);
  });
});

describe("wind model", () => {
  it("has no apparent wind when the boat moves with the air", () => {
    const apparent = createWindModel().computeApparentWind(
      { trueWindSpeedMps: 6, trueWindDirRad: 0 },
      { x: 0, y: 0, z: 6 },
      (7 * Math.PI) / 4,
    );
    expect(apparent).toStrictEqual({ apparentWindSpeedMps: 0, apparentWindAngleRad: 0 });
  });

  it("subtracts boat motion before projecting the incoming wind onto a rotating hull", () => {
    const model = createWindModel();
    const wind = { trueWindSpeedMps: 6, trueWindDirRad: 0 };
    const velocity = { x: 3, y: 17, z: 2 };
    const north = model.computeApparentWind(wind, velocity, 0);
    expect(north.apparentWindSpeedMps).toBeCloseTo(5, 12);
    expect(north.apparentWindAngleRad).toBeCloseTo(Math.atan2(3, 4), 12);
    const east = model.computeApparentWind(wind, velocity, Math.PI / 2);
    expect(east.apparentWindSpeedMps).toBeCloseTo(5, 12);
    expect(east.apparentWindAngleRad).toBeCloseTo(Math.atan2(-4, 3), 12);
  });

  it.each([-1, 1])("preserves tack %s and eases both sails monotonically to leeward", (side) => {
    const model = createWindModel();
    const wind = { trueWindSpeedMps: 7, trueWindDirRad: Math.PI + side * 0.8 };
    const apparent = model.computeApparentWind(wind, { x: 0, y: 0, z: 0 }, Math.PI);
    expect(apparent.apparentWindSpeedMps).toBeCloseTo(7, 12);
    expect(apparent.apparentWindAngleRad).toBeCloseTo(side * 0.8, 12);
    expect(model.computeAutoSailTrim(0)).toStrictEqual({ mainSailAngleRad: 0, jibSailAngleRad: 0 });
    let main = 0,
      jib = 0;
    for (const angle of [1e-9, 0.1, 0.5, 1, Math.PI / 2, 2.6, Math.PI]) {
      const trim = model.computeAutoSailTrim(side * angle);
      expect(-side * trim.mainSailAngleRad).toBeGreaterThan(main);
      expect(-side * trim.jibSailAngleRad).toBeGreaterThan(jib);
      main = Math.abs(trim.mainSailAngleRad);
      jib = Math.abs(trim.jibSailAngleRad);
      expect(main).toBeLessThanOrEqual(Math.PI / 2);
      expect(jib).toBeLessThan(main);
    }
  });
});
