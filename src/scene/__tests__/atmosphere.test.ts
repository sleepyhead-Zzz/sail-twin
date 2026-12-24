import { describe, expect, it } from "vitest";
import { Euler, Vector3 } from "three";
import { DEG_TO_RAD, RAD_TO_DEG } from "@/contracts";
import { headingToForwardXZ } from "@/domain";
import { HDRI_YAW_RAD, SKY_GLSL, SUN_DIRECTION } from "../sky/atmosphere";

describe("golden-hour sky", () => {
  it("keeps the sun low, and turns the HDRI glow to the same bearing", () => {
    const elevationDeg = Math.asin(SUN_DIRECTION.y) * RAD_TO_DEG;
    expect(elevationDeg).toBeGreaterThanOrEqual(18);
    expect(elevationDeg).toBeLessThanOrEqual(22);

    // The brightest texel of ocean_golden.hdr lies at 130.6 degrees.
    const { x, z } = headingToForwardXZ(130.6 * DEG_TO_RAD);
    const glow = new Vector3(x, 0, z).applyEuler(new Euler(0, HDRI_YAW_RAD, 0));
    const sun = SUN_DIRECTION.clone().setY(0).normalize();
    expect(glow.dot(sun)).toBeCloseTo(1, 10);
  });

  it("never raises a negative base to a power on the far side from the sun", () => {
    // pow(x < 0) is undefined in GLSL. Many GPUs return NaN, which bloom smears over the screen.
    const source = /float warmth = (.*);/.exec(SKY_GLSL)![1]!;
    const warmth = new Function("azimuth", "pow", "max", `return ${source};`);
    const strictPow = (base: number, exponent: number) => {
      expect(base).toBeGreaterThanOrEqual(0);
      return base ** exponent;
    };
    // Two unit vectors normalized in 32-bit floats can have a dot product one step past -1.
    const pastOpposite = -1 - 2 ** -23;
    for (const azimuth of [pastOpposite, -1, 0, 1]) {
      expect(warmth(azimuth, strictPow, Math.max)).toBeGreaterThan(0);
    }
    expect(warmth(1, strictPow, Math.max)).toBeCloseTo(1, 10);
  });

  it("gives haze a horizon direction even straight below the camera", () => {
    // normalize(vec3(0)) is undefined too, and an overhead camera sees its own nadir.
    const [, y] = /skyRadiance\(normalize\(vec3\(-view\.x, ([^,]+), -view\.z\)\)\)/.exec(SKY_GLSL)!;
    expect(Number(y)).toBeGreaterThan(0);
    expect(Number(y)).toBeLessThan(0.01);
  });
});
