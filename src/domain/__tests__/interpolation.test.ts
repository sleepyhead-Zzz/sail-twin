import { describe, expect, it } from "vitest";
import {
  TELEMETRY_FIELD_KEYS,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type TelemetryDataset,
} from "@/contracts";
import {
  normalizeAngle2Pi,
  normalizeAnglePi,
  sampleDatasetAtTime,
  shortestAngleDelta,
  trySampleDatasetAtTime,
} from "../index";

const tau = Math.PI * 2;
const frames = [0, 1, 5, 7].map((timestampSec, i) => {
  const frame = createNeutralTelemetryFrame();
  for (const key of TELEMETRY_FIELD_KEYS) frame[key] = (i * i + 1) / 10;
  frame.timestampSec = timestampSec;
  return Object.freeze(frame);
});
const dataset: TelemetryDataset = {
  meta: {
    id: "test",
    name: "test",
    source: "builtin",
    durationSec: 7,
    frameCount: frames.length,
    originGeo: null,
  },
  frames,
  fieldProvenance: createDefaultFieldProvenance(),
};

describe("angle arithmetic", () => {
  it("reduces multiple turns and crosses north in either direction", () => {
    expect(normalizeAngle2Pi(-tau * 4 - 0.1)).toBeCloseTo(tau - 0.1, 12);
    expect(normalizeAngle2Pi(-Number.EPSILON)).toBeLessThan(tau);
    expect(normalizeAnglePi(5 * tau - 0.1)).toBeCloseTo(-0.1, 12);
    expect(shortestAngleDelta(tau - 0.1, 0.1)).toBeCloseTo(0.2, 12);
    expect(shortestAngleDelta(0.1, tau - 0.1)).toBeCloseTo(-0.2, 12);
  });
});

describe("sampleDatasetAtTime", () => {
  it("copies exact frames and clamps at either end into one reusable target", () => {
    const target = createNeutralTelemetryFrame();
    for (const time of [-1, 0, 1, 5, 7, 9]) {
      expect(sampleDatasetAtTime(dataset, time, target)).toBe(target);
      expect(target).toStrictEqual(
        frames.find((f) => f.timestampSec === Math.min(7, Math.max(0, time))),
      );
    }
    const single = {
      ...dataset,
      frames: frames.slice(0, 1),
      meta: { ...dataset.meta, frameCount: 1, durationSec: 0 },
    };
    expect(sampleDatasetAtTime(single, 1, target)).toStrictEqual(frames[0]);
  });

  it("interpolates every field using elapsed time between irregular samples", () => {
    const target = createNeutralTelemetryFrame();
    expect(sampleDatasetAtTime(dataset, 2, target)).toBe(target);
    for (const key of TELEMETRY_FIELD_KEYS) {
      expect(target[key]).toBeCloseTo(key === "timestampSec" ? 2 : 0.275, 12);
    }
  });

  it("wraps bearings at north and signed apparent wind at the stern", () => {
    const crossing = {
      ...dataset,
      frames: [
        frames[0]!,
        {
          ...frames[1]!,
          headingRad: tau - 0.2,
          cogRad: 0.2,
          trueWindDirRad: tau - 0.2,
          apparentWindAngleRad: Math.PI - 0.2,
        },
        {
          ...frames[2]!,
          headingRad: 0.2,
          cogRad: tau - 0.2,
          trueWindDirRad: 0.2,
          apparentWindAngleRad: -Math.PI + 0.2,
        },
        frames[3]!,
      ],
    };
    const target = createNeutralTelemetryFrame();
    sampleDatasetAtTime(crossing, 4, target);
    expect(target.headingRad).toBeCloseTo(0.1, 12);
    expect(target.cogRad).toBeCloseTo(tau - 0.1, 12);
    expect(target.trueWindDirRad).toBeCloseTo(0.1, 12);
    expect(target.apparentWindAngleRad).toBeCloseTo(-Math.PI + 0.1, 12);
  });

  it("guards empty datasets cleanly without indexing frames[0] or throwing", () => {
    const emptyDataset: TelemetryDataset = {
      meta: {
        id: "empty",
        name: "Empty",
        source: "imported-csv",
        durationSec: 0,
        frameCount: 0,
        originGeo: null,
      },
      frames: [],
      fieldProvenance: createDefaultFieldProvenance(),
    };
    const target = createNeutralTelemetryFrame({ x: 42, sogMps: 3.5 });
    expect(trySampleDatasetAtTime(emptyDataset, 0, target)).toBe(false);
    expect(trySampleDatasetAtTime(emptyDataset, 12, target)).toBe(false);
    // trySampleDatasetAtTime leaves target untouched when empty.
    expect(target.x).toBe(42);
    expect(target.sogMps).toBe(3.5);

    // sampleDatasetAtTime resets target to neutral safely without throwing.
    expect(sampleDatasetAtTime(emptyDataset, 5, target)).toBe(target);
    expect(target).toStrictEqual(createNeutralTelemetryFrame());
  });

  it("returns true for nonempty datasets and handles tied timestamps without NaN", () => {
    const tied: TelemetryDataset = {
      ...dataset,
      frames: [
        createNeutralTelemetryFrame({ timestampSec: 2, x: 10 }),
        createNeutralTelemetryFrame({ timestampSec: 2, x: 12 }),
        createNeutralTelemetryFrame({ timestampSec: 4, x: 20 }),
      ],
    };
    const target = createNeutralTelemetryFrame();
    expect(trySampleDatasetAtTime(tied, 2, target)).toBe(true);
    expect(target.x).toBe(10);
    expect(trySampleDatasetAtTime(tied, 3, target)).toBe(true);
    expect(target.x).toBeCloseTo(16, 12);
  });
});
