import { expect, expectTypeOf, it } from "vitest";
import { DEFAULT_WIND_PARAMS } from "@/contracts";
import type { AttitudeConverter } from "../coordinates";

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
