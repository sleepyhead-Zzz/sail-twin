import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEA_STATE,
  DEG_TO_RAD,
  KNOTS_TO_MPS,
  MAX_RUDDER_RAD,
  TELEMETRY_FIELD_KEYS,
  isFiniteTelemetryFrame,
} from "@/contracts";
import {
  computeNmeaChecksum,
  createSampleNmea,
  formatNmeaSentence,
  parseNmea,
  parseNmeaSentence,
  validateNmeaChecksum,
} from "../index";

const FLAT_SEA = { ...DEFAULT_SEA_STATE, waveHeightM: 0 };

describe("NMEA 0183 checksum validation", () => {
  it("computes and validates standard *HH XOR checksums", () => {
    const valid = formatNmeaSentence("HEHDT,045.5,T");
    expect(valid).toMatch(/^\$HEHDT,045\.5,T\*[0-9A-F]{2}$/);
    expect(validateNmeaChecksum(valid)).toBe(true);
    // Flipping a single character in the body invalidates the XOR checksum.
    expect(validateNmeaChecksum(valid.replace("045.5", "045.6"))).toBe(false);
    // Lowercase hex digits with unchanged body are valid.
    const star = valid.lastIndexOf("*");
    expect(
      validateNmeaChecksum(`${valid.slice(0, star + 1)}${valid.slice(star + 1).toLowerCase()}`),
    ).toBe(true);
    expect(
      computeNmeaChecksum("GPRMC,093000.00,A,3603.0000,N,12024.0000,E,6.0,090.0,180626,0.0,E,A"),
    ).toHaveLength(2);
  });

  it("rejects corrupted, truncated, or missing checksums", () => {
    const valid = formatNmeaSentence("HEHDT,045.5,T");
    const badHex = valid.slice(0, -2) + (valid.endsWith("00") ? "FF" : "00");
    expect(validateNmeaChecksum(badHex)).toBe(false);
    expect(validateNmeaChecksum("$HEHDT,045.5,T")).toBe(false);
    expect(validateNmeaChecksum("$HEHDT,045.5,T*ZZ")).toBe(false);
    expect(validateNmeaChecksum("HEHDT,045.5,T*12")).toBe(false);
    expect(parseNmeaSentence(badHex)).toEqual({ kind: "invalid", reason: "bad-checksum" });
  });
});

describe("NMEA 0183 multi-sentence epoch coalescing", () => {
  it("coalesces RMC, VTG, HDT, MWV (R & T), and XDR into canonical SI frames", () => {
    const log = [
      formatNmeaSentence("GPRMC,093000.00,A,3603.0000,N,12024.0000,E,6.00,090.0,180626,0.0,E,A"),
      formatNmeaSentence("GPVTG,092.0,T,,M,6.20,N,11.48,K,A"),
      formatNmeaSentence("HEHDT,085.0,T"),
      formatNmeaSentence("WIMWV,040.0,R,14.0,N,A"),
      formatNmeaSentence("WIMWV,055.0,T,10.0,N,A"),
      formatNmeaSentence("IIXDR,A,-12.5,D,ROLL,A,2.5,D,PITCH,A,5.0,D,RUDDER"),
      formatNmeaSentence("GPRMC,093001.00,A,3603.0000,N,12024.0020,E,6.00,090.0,180626,0.0,E,A"),
      formatNmeaSentence("HEHDT,086.0,T"),
      formatNmeaSentence("WIMWV,320.0,R,12.0,N,A"),
      formatNmeaSentence("WIMWV,310.0,T,10.0,N,A"),
      formatNmeaSentence("IIXDR,A,10.0,D,HEEL,A,-1.0,D,PITCH,A,-4.0,D,RUDDER"),
    ].join("\r\n");

    const report = parseNmea(log, { seaState: FLAT_SEA, name: "Harbor NMEA" });
    expect(report.issues).toEqual([]);
    expect(report.dataset).not.toBeNull();
    const dataset = report.dataset!;
    expect(dataset.meta).toMatchObject({
      source: "imported-nmea",
      name: "Harbor NMEA",
      frameCount: 2,
      durationSec: 1,
    });
    expect(dataset.meta.originGeo?.latDeg).toBeCloseTo(36.05, 6);
    expect(dataset.meta.originGeo?.lonDeg).toBeCloseTo(120.4, 6);

    const [f0, f1] = dataset.frames;
    expect(f0!.sogMps).toBeCloseTo(6.2 * KNOTS_TO_MPS, 6); // VTG overrides RMC speed
    expect(f0!.cogRad).toBeCloseTo(92 * DEG_TO_RAD, 6);
    expect(f0!.headingRad).toBeCloseTo(85 * DEG_TO_RAD, 6);
    expect(f0!.apparentWindAngleRad).toBeCloseTo(40 * DEG_TO_RAD, 6);
    expect(f0!.apparentWindSpeedMps).toBeCloseTo(14 * KNOTS_TO_MPS, 6);
    // True wind dir = heading (85) + TWA (55) = 140 deg
    expect(f0!.trueWindDirRad).toBeCloseTo(140 * DEG_TO_RAD, 6);
    expect(f0!.trueWindSpeedMps).toBeCloseTo(10 * KNOTS_TO_MPS, 6);
    expect(f0!.rollRad).toBeCloseTo(-12.5 * DEG_TO_RAD, 6);
    expect(f0!.pitchRad).toBeCloseTo(2.5 * DEG_TO_RAD, 6);
    expect(f0!.rudderAngleRad).toBeCloseTo(5 * DEG_TO_RAD, 6);

    // Second frame: 320 deg relative -> -40 deg port AWA, 310 deg TWA -> heading 86 - 50 = 36 deg TWD
    expect(f1!.apparentWindAngleRad).toBeCloseTo(-40 * DEG_TO_RAD, 6);
    expect(f1!.trueWindDirRad).toBeCloseTo(36 * DEG_TO_RAD, 6);
    expect(f1!.rollRad).toBeCloseTo(10 * DEG_TO_RAD, 6);
    expect(f1!.rudderAngleRad).toBeCloseTo(-4 * DEG_TO_RAD, 6);

    expect(dataset.fieldProvenance).toMatchObject({
      timestampSec: "measured",
      x: "measured",
      z: "measured",
      sogMps: "measured",
      cogRad: "measured",
      headingRad: "measured",
      trueWindSpeedMps: "measured",
      trueWindDirRad: "measured",
      apparentWindSpeedMps: "measured",
      apparentWindAngleRad: "measured",
      rollRad: "measured",
      pitchRad: "measured",
      rudderAngleRad: "measured",
      mainSailAngleRad: "derived",
      jibSailAngleRad: "derived",
    });
  });

  it("handles out-of-order sentences (aux before RMC), HDM + magnetic variation, and HDT precedence", () => {
    const log = [
      // Aux sentences BEFORE first RMC
      formatNmeaSentence("HCHDM,100.0,M"),
      formatNmeaSentence("WIMWV,030.0,T,8.0,M,A"),
      formatNmeaSentence("GPRMC,093000.00,A,3603.0000,N,12024.0000,E,5.00,095.0,180626,5.0,W,A"),
      // Second epoch mixes HDM and HDT — HDT must win
      formatNmeaSentence("HCHDM,120.0,M"),
      formatNmeaSentence("HEHDT,110.0,T"),
      formatNmeaSentence("GPRMC,093001.00,A,3603.0000,N,12024.0010,E,5.00,110.0,180626,5.0,W,A"),
    ].join("\n");

    const report = parseNmea(log, { seaState: FLAT_SEA });
    expect(report.dataset).not.toBeNull();
    const [f0, f1] = report.dataset!.frames;
    // 100 deg magnetic + (-5 deg West var) = 95 deg true
    expect(f0!.headingRad).toBeCloseTo(95 * DEG_TO_RAD, 6);
    // True wind dir = 95 + 30 = 125 deg, speed 8 m/s (unit M)
    expect(f0!.trueWindDirRad).toBeCloseTo(125 * DEG_TO_RAD, 6);
    expect(f0!.trueWindSpeedMps).toBeCloseTo(8, 6);
    // Second epoch uses HDT = 110 deg true
    expect(f1!.headingRad).toBeCloseTo(110 * DEG_TO_RAD, 6);
  });

  it("handles Southern/Western hemisphere coordinates accurately", () => {
    const log = [
      formatNmeaSentence("GNRMC,120000.00,A,3351.6000,S,15112.9000,W,7.00,180.0,180626,12.5,E,A"),
      formatNmeaSentence("GNRMC,120001.00,A,3351.6100,S,15112.9000,W,7.00,180.0,180626,12.5,E,A"),
    ].join("\n");
    const report = parseNmea(log, { seaState: FLAT_SEA });
    expect(report.dataset).not.toBeNull();
    expect(report.dataset!.meta.originGeo?.latDeg).toBeCloseTo(-(33 + 51.6 / 60), 6);
    expect(report.dataset!.meta.originGeo?.lonDeg).toBeCloseTo(-(151 + 12.9 / 60), 6);
    // Moving further south -> +Z
    expect(report.dataset!.frames[1]!.z).toBeGreaterThan(0);
  });

  it("reports bad checksums and void RMC fixes as structured issues while keeping valid epochs", () => {
    const good1 = formatNmeaSentence(
      "GPRMC,093000.00,A,3603.0000,N,12024.0000,E,5.00,090.0,180626,0.0,E,A",
    );
    const badChecksum = "$GPRMC,093001.00,A,3603.0000,N,12024.0010,E,5.00,090.0,180626,0.0,E,A*00";
    const voidRmc = formatNmeaSentence("GPRMC,093002.00,V,,,,,,,180626,,,N");
    const good2 = formatNmeaSentence(
      "GPRMC,093003.00,A,3603.0000,N,12024.0030,E,5.00,090.0,180626,0.0,E,A",
    );

    const report = parseNmea([good1, badChecksum, voidRmc, good2].join("\n"), {
      seaState: FLAT_SEA,
    });
    expect(report.dataset).not.toBeNull();
    expect(report.dataset!.frames).toHaveLength(2);
    expect(report.dataset!.meta.durationSec).toBeCloseTo(3, 6);
    expect(report.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "warning",
          code: "bad-checksum",
          rows: 1,
          firstRow: 2,
        }),
        expect.objectContaining({ severity: "error", code: "position-missing", rows: 1 }),
      ]),
    );
  });

  it("returns unreadable or empty diagnostics for invalid inputs", () => {
    expect(parseNmea("   \n").issues).toEqual([
      { severity: "error", code: "empty", rows: 0, firstRow: 0 },
    ]);
    const garbage = parseNmea("not an nmea sentence\nanother bad line\n");
    expect(garbage.dataset).toBeNull();
    expect(garbage.issues.map((i) => i.code)).toContain("unreadable");
  });

  it("ships a valid deterministic createSampleNmea() demo fixture", () => {
    const sample = createSampleNmea();
    expect(createSampleNmea()).toBe(sample);
    for (const line of sample.trim().split(/\r?\n/)) {
      expect(validateNmeaChecksum(line)).toBe(true);
    }
    const report = parseNmea(sample);
    expect(report.issues).toEqual([]);
    expect(report.dataset).not.toBeNull();
    const dataset = report.dataset!;
    expect(dataset.meta.source).toBe("imported-nmea");
    expect(dataset.meta.frameCount).toBe(91);
    expect(dataset.meta.durationSec).toBeCloseTo(45, 6);
    for (const frame of dataset.frames) {
      expect(isFiniteTelemetryFrame(frame)).toBe(true);
      expect(Math.abs(frame.rudderAngleRad)).toBeLessThanOrEqual(MAX_RUDDER_RAD);
      expect(Object.keys(frame)).toHaveLength(TELEMETRY_FIELD_KEYS.length);
    }
  });
});
