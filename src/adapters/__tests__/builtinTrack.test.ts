import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEA_STATE,
  DEG_TO_RAD,
  MAX_RUDDER_RAD,
  TELEMETRY_FIELD_KEYS,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
} from "@/contracts";
import {
  createGeoProjector,
  createWaveFieldSampler,
  createWindModel,
  shortestAngleDelta,
  trySampleDatasetAtTime,
} from "@/domain";
import { createBuiltinTrackGenerator } from "../index";

describe("local tangent plane", () => {
  it("scales longitude by latitude and maps north to negative Z", () => {
    const projector = createGeoProjector();
    const origin = { originGeo: { latDeg: 60, lonDeg: 20 }, cosLat0: 0.5 };
    const geo = { latDeg: 60.001, lonDeg: 20.001 };
    const local = projector.geoToLocal(geo, origin);
    expect(local.x).toBeCloseTo(55.59754, 5);
    expect(local.y).toBe(0);
    expect(local.z).toBeCloseTo(-111.19508, 5);
    const restored = projector.localToGeo(local, origin);
    expect(restored.latDeg).toBeCloseTo(geo.latDeg, 12);
    expect(restored.lonDeg).toBeCloseTo(geo.lonDeg, 12);
  });
});

describe("builtin sailing track", () => {
  it("produces a repeatable 60 second dataset with generated provenance", () => {
    const generator = createBuiltinTrackGenerator();
    const dataset = generator.generate();
    expect(dataset).toStrictEqual(generator.generate(2026));
    expect(dataset.frames[0]).not.toEqual(generator.generate(2027).frames[0]);
    expect(dataset.frames).toHaveLength(1201);
    expect(dataset.meta).toMatchObject({ source: "builtin", frameCount: 1201, durationSec: 60 });
    expect(dataset.fieldProvenance).toEqual(createDefaultFieldProvenance("derived"));
    const projector = createGeoProjector();
    const originGeo = dataset.meta.originGeo!;
    const origin = { originGeo, cosLat0: Math.cos(originGeo.latDeg * DEG_TO_RAD) };
    for (const frame of dataset.frames) {
      const geo = projector.localToGeo(frame, origin);
      const local = projector.geoToLocal(geo, origin);
      expect(local.x).toBeCloseTo(frame.x, 7);
      expect(local.z).toBeCloseTo(frame.z, 7);
    }
  });

  it("keeps every 20 Hz frame canonical and exactly recoverable by playback", () => {
    const dataset = createBuiltinTrackGenerator().generate();
    const target = createNeutralTelemetryFrame();
    dataset.frames.forEach((f, i) => {
      expect(f.timestampSec).toBe(i / 20);
      expect(Object.keys(f)).toHaveLength(20);
      for (const key of TELEMETRY_FIELD_KEYS) expect(Number.isFinite(f[key]), key).toBe(true);
      for (const angle of [f.headingRad, f.cogRad, f.trueWindDirRad]) {
        expect(angle).toBeGreaterThanOrEqual(0);
        expect(angle).toBeLessThan(2 * Math.PI);
      }
      expect(Math.abs(f.apparentWindAngleRad)).toBeLessThanOrEqual(Math.PI);
      for (const angle of [f.rollRad, f.pitchRad, f.mainSailAngleRad, f.jibSailAngleRad]) {
        expect(Math.abs(angle)).toBeLessThanOrEqual(Math.PI / 2);
      }
      expect(Math.abs(f.rudderAngleRad)).toBeLessThanOrEqual(MAX_RUDDER_RAD);
      expect(trySampleDatasetAtTime(dataset, f.timestampSec, target)).toBe(true);
      expect(target).toStrictEqual(f);
    });
  });

  it("ties position, heave, wind, trim, heel and steering to the moving hull", () => {
    const { frames } = createBuiltinTrackGenerator().generate();
    const waves = createWaveFieldSampler();
    const model = createWindModel();
    frames.forEach((f, i) => {
      const wave = waves.sample(f.x, f.z, f.timestampSec, DEFAULT_SEA_STATE);
      expect(f.waveHeightM).toBe(wave.elevationM);
      expect(f.y).toBe(wave.elevationM);
      const wind = model.computeApparentWind(f, { x: f.vx, y: f.vy, z: f.vz }, f.headingRad);
      expect(f).toMatchObject(wind);
      expect(f).toMatchObject(model.computeAutoSailTrim(f.apparentWindAngleRad));
      if (f.apparentWindAngleRad !== 0) expect(f.rollRad * f.apparentWindAngleRad).toBeLessThan(0);
      expect(f.vx).toBeCloseTo(f.sogMps * Math.sin(f.cogRad), 10);
      expect(f.vz).toBeCloseTo(-f.sogMps * Math.cos(f.cogRad), 10);
      if (i === 0) return;
      const prev = frames[i - 1]!;
      expect(f.x - prev.x).toBeCloseTo((prev.vx + f.vx) / 40, 5);
      expect(f.z - prev.z).toBeCloseTo((prev.vz + f.vz) / 40, 5);
      const delta = shortestAngleDelta(prev.headingRad, f.headingRad);
      expect(Math.abs(delta)).toBeLessThan(0.03);
      if (delta !== 0) expect(f.rudderAngleRad * delta).toBeGreaterThan(0);
      if (i < frames.length - 1) expect(f.vy).toBeCloseTo((frames[i + 1]!.y - prev.y) * 10, 3);
    });
  });

  it("crosses head to wind on a frame so playback keeps both sails and heel to leeward", () => {
    const target = createNeutralTelemetryFrame();
    for (const seed of [2026, 2027]) {
      const dataset = createBuiltinTrackGenerator().generate(seed);
      for (const t of [11.45025, 11.475, 11.49999, 11.50001, 11.525]) {
        expect(trySampleDatasetAtTime(dataset, t, target)).toBe(true);
        expect(target.mainSailAngleRad * target.apparentWindAngleRad).toBeLessThan(0);
        expect(target.jibSailAngleRad * target.apparentWindAngleRad).toBeLessThan(0);
        expect(target.rollRad * target.apparentWindAngleRad).toBeLessThan(0);
      }
      expect(trySampleDatasetAtTime(dataset, 11.5, target)).toBe(true);
      expect(target).toMatchObject({
        apparentWindAngleRad: 0,
        mainSailAngleRad: 0,
        jibSailAngleRad: 0,
      });
    }
  });

  it("tacks through the wind, accelerates on a beam reach and bears away at the mark", () => {
    const { frames } = createBuiltinTrackGenerator().generate();
    const at = (time: number) => frames[time * 20]!;
    expect(at(0).apparentWindAngleRad).toBeGreaterThan(0.3);
    expect(at(22).apparentWindAngleRad).toBeLessThan(-0.3);
    expect(at(40).sogMps).toBeGreaterThan(at(22).sogMps + 0.7);
    for (const t of [32, 36, 40]) {
      expect(shortestAngleDelta(at(t).trueWindDirRad, at(t).headingRad)).toBeCloseTo(
        Math.PI / 2,
        1,
      );
      expect(at(t).rollRad).toBeGreaterThan(0.2);
    }
    expect(shortestAngleDelta(at(42).headingRad, at(60).headingRad)).toBeGreaterThan(0.8);
    expect(Math.max(...frames.slice(42 * 20).map((f) => f.rudderAngleRad))).toBeGreaterThan(0.15);
    expect(at(60).mainSailAngleRad).toBeGreaterThan(at(42).mainSailAngleRad + 0.3);
  });
});
