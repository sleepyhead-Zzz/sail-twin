import { describe, expect, it } from "vitest";
import { Euler, Vector3 } from "three";
import { createNeutralTelemetryFrame } from "@/contracts";
import {
  MAX_SPRAY_RATE_HZ,
  computeSprayEmissionRate,
  computeWindArrowTransforms,
  leanOnWater,
} from "../effects/wakeMath";

describe("computeSprayEmissionRate", () => {
  it("is exactly zero at rest, whatever the sea or bow slam does", () => {
    for (const sogMps of [0, 0.05, 0.1]) {
      expect(computeSprayEmissionRate(sogMps, 3, -0.5)).toBe(0);
      expect(computeSprayEmissionRate(sogMps, 3, -0.5, 5)).toBe(0);
    }
  });

  it("rises with speed and never passes the pool's limit", () => {
    for (const [waveHeightM, pitchRad, bowSlamMps] of [
      [0, 0, 0],
      [0.6, -0.05, 0],
      [-2, 0.1, 0],
      [1.2, -0.04, 2.5],
    ] as const) {
      let previous = 0;
      for (let sogMps = 0.2; sogMps <= 12; sogMps += 0.2) {
        const rate = computeSprayEmissionRate(sogMps, waveHeightM, pitchRad, bowSlamMps);
        expect(rate).toBeGreaterThan(previous);
        expect(rate).toBeLessThanOrEqual(MAX_SPRAY_RATE_HZ);
        previous = rate;
      }
    }
    expect(computeSprayEmissionRate(1e6, 1e6, -1)).toBeCloseTo(MAX_SPRAY_RATE_HZ, 3);
    expect(computeSprayEmissionRate(1e6, 1e6, -1, 10)).toBeCloseTo(MAX_SPRAY_RATE_HZ, 3);
  });

  it("adds spray in a seaway and when the bow plunges, not when it lifts", () => {
    const calm = computeSprayEmissionRate(3, 0, 0);
    expect(computeSprayEmissionRate(3, 0.6, 0)).toBeGreaterThan(calm);
    expect(computeSprayEmissionRate(3, 0, -0.1)).toBeGreaterThan(calm);
    expect(computeSprayEmissionRate(3, 0, 0.1)).toBe(calm);
  });

  it("surges dramatically on positive bow slam while ignoring negative slam", () => {
    const baseline = computeSprayEmissionRate(3.5, 0.5, -0.02, 0);
    expect(computeSprayEmissionRate(3.5, 0.5, -0.02, -2)).toBe(baseline);

    let previous = baseline;
    for (const bowSlamMps of [0.4, 1.0, 2.0, 4.0]) {
      const rate = computeSprayEmissionRate(3.5, 0.5, -0.02, bowSlamMps);
      expect(rate).toBeGreaterThan(previous);
      expect(rate).toBeLessThanOrEqual(MAX_SPRAY_RATE_HZ);
      previous = rate;
    }
    const heavySlam = computeSprayEmissionRate(3.5, 0.5, -0.02, 2.5);
    expect(heavySlam).toBeGreaterThan(baseline * 1.9);
  });
});

/** Where an arrow modelled along -Z points once the scene has turned it. */
function pointing(yawRad: number): Vector3 {
  return new Vector3(0, 0, -1).applyEuler(new Euler(0, yawRad, 0));
}

function expectDirection(yawRad: number, x: number, z: number) {
  const direction = pointing(yawRad);
  expect(direction.x).toBeCloseTo(x, 10);
  expect(direction.z).toBeCloseTo(z, 10);
}

describe("computeWindArrowTransforms", () => {
  it("flies the true wind arrow downwind from its COMING FROM bearing", () => {
    for (const [fromRad, x, z] of [
      [0, 0, 1],
      [Math.PI / 2, -1, 0],
      [Math.PI, 0, -1],
      [1.5 * Math.PI, 1, 0],
    ] as const) {
      const frame = createNeutralTelemetryFrame({ trueWindDirRad: fromRad, headingRad: 2.1 });
      expectDirection(computeWindArrowTransforms(frame).trueYawRad, x, z);
    }
  });

  it("measures the apparent wind from the bow, positive to starboard", () => {
    const starboardBeam = Math.PI / 2;
    // Heading north, wind over the starboard beam comes from the east.
    const north = createNeutralTelemetryFrame({ apparentWindAngleRad: starboardBeam });
    expectDirection(computeWindArrowTransforms(north).apparentYawRad, -1, 0);
    // Heading east, the same angle comes from the south.
    const east = createNeutralTelemetryFrame({
      headingRad: Math.PI / 2,
      apparentWindAngleRad: starboardBeam,
    });
    expectDirection(computeWindArrowTransforms(east).apparentYawRad, 0, -1);
    const headwind = createNeutralTelemetryFrame({ headingRad: Math.PI / 2 });
    expectDirection(computeWindArrowTransforms(headwind).apparentYawRad, -1, 0);
  });

  it("scales each arrow with its own wind speed and vanishes in a calm", () => {
    let previous = 0;
    for (const speedMps of Array.from({ length: 31 }, (_, i) => i)) {
      const frame = createNeutralTelemetryFrame({
        trueWindSpeedMps: speedMps,
        apparentWindSpeedMps: 2 * speedMps,
      });
      const { trueLengthM, apparentLengthM } = computeWindArrowTransforms(frame);
      if (speedMps === 0) {
        expect(trueLengthM).toBe(0);
        continue;
      }
      expect(trueLengthM).toBeGreaterThan(previous);
      expect(apparentLengthM).toBeGreaterThan(trueLengthM);
      expect(apparentLengthM).toBeLessThan(7);
      previous = trueLengthM;
    }
  });
});

describe("leanOnWater", () => {
  it("tips a mark towards the downhill side of the wave", () => {
    for (const [slopeX, slopeZ] of [
      [0.2, 0],
      [-0.2, 0],
      [0, 0.2],
      [0.1, -0.15],
    ] as const) {
      const rotation = new Euler();
      leanOnWater(rotation, { slopeX, slopeZ });
      const up = new Vector3(0, 1, 0).applyEuler(rotation);
      const normal = new Vector3(-slopeX, 1, -slopeZ).normalize();
      expect(up.angleTo(normal)).toBeGreaterThan(0);
      expect(up.angleTo(normal)).toBeLessThan(new Vector3(0, 1, 0).angleTo(normal) / 2);
    }
  });
});
