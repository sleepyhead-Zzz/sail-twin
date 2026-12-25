import { describe, expect, it } from "vitest";
import { composeWindFieldParams, type WindFieldParams } from "@/contracts";
import { shortestAngleDelta } from "../coordinates";
import { evaluateCurrentVector, evaluateWindAt } from "../environment";

describe("evaluateWindAt", () => {
  it("returns normalized base wind unchanged when variation is absent or zero", () => {
    const plain = { trueWindSpeedMps: 8, trueWindDirRad: -Math.PI / 2 };
    expect(evaluateWindAt(plain, 12, 30, -40)).toEqual({
      trueWindSpeedMps: 8,
      trueWindDirRad: (3 * Math.PI) / 2,
    });

    const zeroVar = composeWindFieldParams(plain, {
      gustAmplitudeMps: 0,
      gustPeriodSec: 15,
      shiftAmplitudeRad: 0,
      shiftPeriodSec: 40,
      seed: 99,
    });
    expect(evaluateWindAt(zeroVar, 25, 100, -50)).toEqual({
      trueWindSpeedMps: 8,
      trueWindDirRad: (3 * Math.PI) / 2,
    });
  });

  it("synthesizes deterministic, bounded gusts and oscillating wind shifts that advect in space", () => {
    const field: WindFieldParams = {
      trueWindSpeedMps: 9,
      trueWindDirRad: Math.PI / 3,
      gustAmplitudeMps: 3.5,
      gustPeriodSec: 16,
      shiftAmplitudeRad: 0.25,
      shiftPeriodSec: 36,
      seed: 2026,
    };
    const otherSeed: WindFieldParams = { ...field, seed: 2027 };

    expect(evaluateWindAt(field, 10, 20, -30)).toStrictEqual(evaluateWindAt(field, 10, 20, -30));
    expect(evaluateWindAt(field, 10, 20, -30)).not.toEqual(evaluateWindAt(otherSeed, 10, 20, -30));

    let minSpeed = Infinity;
    let maxSpeed = -Infinity;
    let minShift = Infinity;
    let maxShift = -Infinity;
    const scratch = { trueWindSpeedMps: 0, trueWindDirRad: 0 };

    for (let t = 0; t <= 120; t += 0.5) {
      const res = evaluateWindAt(field, t, 0, 0, scratch);
      expect(res).toBe(scratch);
      expect(res.trueWindSpeedMps).toBeGreaterThanOrEqual(
        field.trueWindSpeedMps - field.gustAmplitudeMps - 1e-12,
      );
      expect(res.trueWindSpeedMps).toBeLessThanOrEqual(
        field.trueWindSpeedMps + field.gustAmplitudeMps + 1e-12,
      );
      const deltaDir = shortestAngleDelta(field.trueWindDirRad, res.trueWindDirRad);
      expect(Math.abs(deltaDir)).toBeLessThanOrEqual(field.shiftAmplitudeRad + 1e-12);
      minSpeed = Math.min(minSpeed, res.trueWindSpeedMps);
      maxSpeed = Math.max(maxSpeed, res.trueWindSpeedMps);
      minShift = Math.min(minShift, deltaDir);
      maxShift = Math.max(maxShift, deltaDir);
    }

    expect(maxSpeed - minSpeed).toBeGreaterThan(3.5);
    expect(minShift).toBeLessThan(-0.12);
    expect(maxShift).toBeGreaterThan(0.12);

    // Spatial advection: wind from north (dir = 0) propagates toward +Z.
    const northWind: WindFieldParams = { ...field, trueWindDirRad: 0, shiftAmplitudeRad: 0 };
    const advSpeed = northWind.trueWindSpeedMps * 0.8;
    const atOriginT0 = evaluateWindAt(northWind, 0, 0, 0);
    const downwindT5 = evaluateWindAt(northWind, 5, 0, 5 * advSpeed);
    expect(downwindT5.trueWindSpeedMps).toBeCloseTo(atOriginT0.trueWindSpeedMps, 10);
  });

  it("clamps negative gusts cleanly to 0 m/s", () => {
    const gustyLight: WindFieldParams = {
      trueWindSpeedMps: 1,
      trueWindDirRad: 0,
      gustAmplitudeMps: 5,
      gustPeriodSec: 10,
      shiftAmplitudeRad: 0,
      shiftPeriodSec: 30,
      seed: 7,
    };
    for (let t = 0; t <= 20; t += 0.25) {
      expect(evaluateWindAt(gustyLight, t).trueWindSpeedMps).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("evaluateCurrentVector", () => {
  it("resolves cardinal current set directions (flowing TOWARD) into world XZ velocity", () => {
    expect(evaluateCurrentVector(undefined)).toEqual({ x: 0, y: 0, z: 0 });
    expect(evaluateCurrentVector({ speedMps: 0, setDirRad: 1.2 })).toEqual({ x: 0, y: 0, z: 0 });

    const north = evaluateCurrentVector({ speedMps: 1.5, setDirRad: 0 });
    expect(north.x).toBeCloseTo(0, 12);
    expect(north.z).toBeCloseTo(-1.5, 12);

    const east = evaluateCurrentVector({ speedMps: 2.0, setDirRad: Math.PI / 2 });
    expect(east.x).toBeCloseTo(2.0, 12);
    expect(east.z).toBeCloseTo(0, 12);

    const south = evaluateCurrentVector({ speedMps: 1.2, setDirRad: Math.PI });
    expect(south.x).toBeCloseTo(0, 12);
    expect(south.z).toBeCloseTo(1.2, 12);

    const out = { x: 9, y: 9, z: 9 };
    const west = evaluateCurrentVector({ speedMps: 0.8, setDirRad: (3 * Math.PI) / 2 }, out);
    expect(west).toBe(out);
    expect(west.x).toBeCloseTo(-0.8, 12);
    expect(west.y).toBe(0);
    expect(west.z).toBeCloseTo(0, 12);
  });
});
