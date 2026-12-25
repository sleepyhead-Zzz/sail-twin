import { describe, expect, it } from "vitest";
import {
  DEG_TO_RAD,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type TelemetryDataset,
} from "@/contracts";
import {
  POLAR_EFFICIENCY_MAX_PCT,
  computeLaylines,
  computePointPolarMetrics,
  computeVoyageAnalytics,
  detectManeuvers,
} from "../analytics";
import { normalizeAngle2Pi } from "../coordinates";
import { getVesselProfile, samplePolarSpeedMps } from "../vessels";

const racer = getVesselProfile("racer-11m");

function makeDataset(frames: readonly CanonicalTelemetryFrame[]): TelemetryDataset {
  return {
    meta: {
      id: "test-voyage",
      name: "Test Voyage",
      source: "recorded",
      durationSec:
        frames.length >= 2 ? frames[frames.length - 1]!.timestampSec - frames[0]!.timestampSec : 0,
      frameCount: frames.length,
      originGeo: null,
    },
    fieldProvenance: createDefaultFieldProvenance("measured"),
    frames,
  };
}

describe("computePointPolarMetrics", () => {
  it("returns null polarEfficiencyPct (never NaN/Infinity) in dead calm and inside the no-go zone", () => {
    const deadCalm = createNeutralTelemetryFrame({
      sogMps: 2.5,
      trueWindSpeedMps: 0,
      trueWindDirRad: 0,
      headingRad: Math.PI / 2,
    });
    const calmMetrics = computePointPolarMetrics(deadCalm, racer);
    expect(calmMetrics.targetSpeedMps).toBe(0);
    expect(calmMetrics.polarEfficiencyPct).toBeNull();
    expect(Number.isNaN(calmMetrics.polarEfficiencyPct)).toBe(false);

    const inNoGo = createNeutralTelemetryFrame({
      sogMps: 1.5,
      trueWindSpeedMps: 10,
      trueWindDirRad: 0,
      headingRad: 15 * DEG_TO_RAD, // TWA = -15° < noGoRad
    });
    const noGoMetrics = computePointPolarMetrics(inNoGo, racer);
    expect(noGoMetrics.targetSpeedMps).toBe(0);
    expect(noGoMetrics.polarEfficiencyPct).toBeNull();
  });

  it("matches hand-calculated %Polar, TWA sign, VMG, and clamps over-performing surfs at 150%", () => {
    // Wind from east (90°), heading north (0°): TWA = +90° (starboard beam reach).
    const tws = 10;
    const expectedTarget = samplePolarSpeedMps(racer, tws, Math.PI / 2);
    const halfSpeed = createNeutralTelemetryFrame({
      sogMps: expectedTarget * 0.85,
      vx: 0,
      vz: -expectedTarget * 0.85,
      headingRad: 0,
      trueWindSpeedMps: tws,
      trueWindDirRad: Math.PI / 2,
    });
    const metrics = computePointPolarMetrics(halfSpeed, racer);
    expect(metrics.twaRad).toBeCloseTo(Math.PI / 2, 12);
    expect(metrics.targetSpeedMps).toBeCloseTo(expectedTarget, 12);
    expect(metrics.polarEfficiencyPct).toBeCloseTo(85, 6);
    expect(metrics.vmgMps).toBeCloseTo(0, 12);

    // Surfing well above polar target clamps cleanly to 150%.
    const surfing = createNeutralTelemetryFrame({
      sogMps: expectedTarget * 2.2,
      headingRad: 0,
      trueWindSpeedMps: tws,
      trueWindDirRad: Math.PI / 2,
    });
    expect(computePointPolarMetrics(surfing, racer).polarEfficiencyPct).toBe(
      POLAR_EFFICIENCY_MAX_PCT,
    );
  });
});

describe("computeLaylines", () => {
  it("projects symmetric upwind and downwind approach laylines around a mark", () => {
    // Wind from North (0 rad), optimal upwind TWA = 45°, mark at (0, 0), length = 100 m.
    const upwind = computeLaylines({ x: 0, z: 0 }, 0, 45 * DEG_TO_RAD, 100);
    // Starboard approach sails 315° (NW), so layline extends SE (+70.71, +70.71).
    expect(upwind.starboard.approachHeadingRad).toBeCloseTo(315 * DEG_TO_RAD, 10);
    expect(upwind.starboard.to.x).toBeCloseTo(100 * Math.SQRT1_2, 10);
    expect(upwind.starboard.to.z).toBeCloseTo(100 * Math.SQRT1_2, 10);
    // Port approach sails 45° (NE), so layline extends SW (-70.71, +70.71).
    expect(upwind.port.approachHeadingRad).toBeCloseTo(45 * DEG_TO_RAD, 10);
    expect(upwind.port.to.x).toBeCloseTo(-100 * Math.SQRT1_2, 10);
    expect(upwind.port.to.z).toBeCloseTo(100 * Math.SQRT1_2, 10);

    // Leeward mark: optimal downwind TWA = 145°, laylines extend UPWIND (negative Z).
    const downwind = computeLaylines({ x: 10, z: 20 }, 0, 145 * DEG_TO_RAD, 100);
    expect(downwind.starboard.to.z).toBeLessThan(20);
    expect(downwind.port.to.z).toBeLessThan(20);
    expect(downwind.starboard.to.x).toBeGreaterThan(10);
    expect(downwind.port.to.x).toBeLessThan(10);
  });
});

describe("detectManeuvers", () => {
  function buildTrack(
    samples: readonly { t: number; headingDeg: number; sog: number; windDirDeg?: number }[],
  ): CanonicalTelemetryFrame[] {
    return samples.map(({ t, headingDeg, sog, windDirDeg = 0 }) => {
      const headingRad = normalizeAngle2Pi(headingDeg * DEG_TO_RAD);
      const trueWindDirRad = normalizeAngle2Pi(windDirDeg * DEG_TO_RAD);
      return createNeutralTelemetryFrame({
        timestampSec: t,
        headingRad,
        trueWindDirRad,
        trueWindSpeedMps: 8,
        sogMps: sog,
        vx: sog * Math.sin(headingRad),
        vz: -sog * Math.cos(headingRad),
      });
    });
  }

  it("detects a complete tack with exact speed loss and recovery time, and enforces 6 s cooldown", () => {
    // Wind from north (0°). Starboard tack heading 315° (TWA +45°) -> tack through 0° at t=10s -> port tack 45° (TWA -45°).
    const samples: { t: number; headingDeg: number; sog: number }[] = [];
    for (let t = 0; t <= 35; t++) {
      let headingDeg: number;
      let sog: number;
      if (t <= 8) {
        headingDeg = 315;
        sog = 4.0;
      } else if (t === 9) {
        headingDeg = 345;
        sog = 3.6;
      } else if (t === 10) {
        headingDeg = 0;
        sog = 2.8;
      } else if (t === 11) {
        headingDeg = 25;
        sog = 2.4; // v_min = 2.4 -> loss vs pre(4.0,3.6 => 3.92)
      } else if (t <= 14) {
        headingDeg = 45;
        sog = 3.0;
      } else if (t === 15) {
        headingDeg = 45;
        sog = 3.7; // >= 0.9 * preSpeed (~3.53) -> recovered at t=15 (recoverySec = 5s)
      } else {
        headingDeg = 45;
        sog = 4.0;
      }
      // Inject a rapid noisy crossing at t=12..13 within 6s cooldown that must be deduplicated.
      if (t === 12) headingDeg = 335;
      if (t === 13) headingDeg = 45;
      samples.push({ t, headingDeg, sog });
    }

    const maneuvers = detectManeuvers(buildTrack(samples));
    expect(maneuvers).toHaveLength(1);
    const tack = maneuvers[0]!;
    expect(tack.kind).toBe("tack");
    expect(tack.status).toBe("complete");
    expect(tack.fromTack).toBe("starboard");
    expect(tack.toTack).toBe("port");
    expect(tack.timestampSec).toBe(10);
    // Pre-window [5, 10) has t=5,6,7,8 (4.0) and t=9 (3.6) -> mean = 3.92
    expect(tack.preSpeedMps).toBeCloseTo(3.92, 6);
    expect(tack.minSpeedMps).toBeCloseTo(2.4, 6);
    expect(tack.speedLossPct).toBeCloseTo(((3.92 - 2.4) / 3.92) * 100, 3);
    expect(tack.recoverySec).toBeCloseTo(5, 6);
  });

  it("detects a gybe across ±180° and marks window-truncated unrecovered maneuvers as pending", () => {
    // Wind from north (0°). Port gybe heading 145° (TWA -145°) -> gybe across 180° at t=10s -> starboard gybe 215° (TWA +145°).
    // Dataset ends at t=16s before recovery reaches 0.9 * v_pre -> status must be "pending"!
    const samples: { t: number; headingDeg: number; sog: number }[] = [];
    for (let t = 0; t <= 16; t++) {
      const headingDeg = t < 10 ? 145 : t === 10 ? 185 : 215;
      const sog = t < 10 ? 5.0 : 3.2; // never recovers to 4.5 before end of track at t=16
      samples.push({ t, headingDeg, sog });
    }

    const maneuvers = detectManeuvers(buildTrack(samples));
    expect(maneuvers).toHaveLength(1);
    const gybe = maneuvers[0]!;
    expect(gybe.kind).toBe("gybe");
    expect(gybe.status).toBe("pending");
    expect(gybe.fromTack).toBe("port");
    expect(gybe.toTack).toBe("starboard");
    expect(gybe.recoverySec).toBeNull();
    expect(gybe.speedLossPct).toBeCloseTo(((5.0 - 3.2) / 5.0) * 100, 3);
  });

  it("ignores crossings below 0.5 m/s SOG and returns [] when no maneuvers occur", () => {
    const drifting = buildTrack([
      { t: 0, headingDeg: 320, sog: 0.3 },
      { t: 5, headingDeg: 0, sog: 0.2 },
      { t: 10, headingDeg: 40, sog: 0.3 },
    ]);
    expect(detectManeuvers(drifting)).toEqual([]);

    const steady = buildTrack([
      { t: 0, headingDeg: 45, sog: 4 },
      { t: 10, headingDeg: 47, sog: 4.1 },
      { t: 20, headingDeg: 44, sog: 3.9 },
    ]);
    expect(detectManeuvers(steady)).toEqual([]);
  });
});

describe("computeVoyageAnalytics", () => {
  it("handles empty and single-frame datasets cleanly without crashing or NaN", () => {
    const empty = computeVoyageAnalytics(makeDataset([]), racer);
    expect(empty.points).toEqual([]);
    expect(empty.maneuvers).toEqual([]);
    expect(empty.summary).toMatchObject({
      empty: true,
      distanceM: 0,
      durationSec: 0,
      meanPolarEfficiencyPct: null,
      validPolarSamples: 0,
      totalSamples: 0,
      validPolarRatio: 0,
      meanManeuverLossPct: null,
      meanManeuverRecoverySec: null,
    });

    const single = computeVoyageAnalytics(
      makeDataset([createNeutralTelemetryFrame({ timestampSec: 10, sogMps: 3 })]),
      racer,
    );
    expect(single.summary.empty).toBe(false);
    expect(single.summary.distanceM).toBe(0);
    expect(single.summary.durationSec).toBe(0);
    expect(single.summary.meanSogMps).toBe(3);
    expect(single.summary.meanPolarEfficiencyPct).toBeNull();
  });

  it("aggregates distance, tack balance, valid-only %Polar averages, and excludes pending maneuvers from means", () => {
    const target90 = samplePolarSpeedMps(racer, 10, Math.PI / 2);
    const frames: CanonicalTelemetryFrame[] = [
      // Frame 0: valid starboard beam reach (100% polar).
      createNeutralTelemetryFrame({
        timestampSec: 0,
        x: 0,
        z: 0,
        headingRad: 0,
        trueWindSpeedMps: 10,
        trueWindDirRad: Math.PI / 2,
        apparentWindAngleRad: 1.0, // starboard (> 5°)
        sogMps: target90,
        rollRad: -0.25,
      }),
      // Frame 1: valid port beam reach (80% polar), moved 30m east, 40m north (distance = 50m).
      createNeutralTelemetryFrame({
        timestampSec: 10,
        x: 30,
        z: -40,
        headingRad: 0,
        trueWindSpeedMps: 10,
        trueWindDirRad: (3 * Math.PI) / 2,
        apparentWindAngleRad: -1.0, // port (< -5°)
        sogMps: target90 * 0.8,
        rollRad: 0.35,
      }),
      // Frame 2: dead calm head-to-wind (polarEfficiencyPct = null -> excluded from mean).
      createNeutralTelemetryFrame({
        timestampSec: 20,
        x: 30,
        z: -90, // +50m -> total distance = 100m
        headingRad: 0,
        trueWindSpeedMps: 0,
        trueWindDirRad: 0,
        apparentWindAngleRad: 0.02, // within ±5° -> headToWind
        sogMps: 0.5,
        rollRad: 0.05,
      }),
    ];

    const analytics = computeVoyageAnalytics(makeDataset(frames), racer);
    expect(analytics.points).toHaveLength(3);
    expect(analytics.points[0]!.polarEfficiencyPct).toBeCloseTo(100, 6);
    expect(analytics.points[1]!.polarEfficiencyPct).toBeCloseTo(80, 6);
    expect(analytics.points[2]!.polarEfficiencyPct).toBeNull();

    const { summary } = analytics;
    expect(summary.empty).toBe(false);
    expect(summary.distanceM).toBeCloseTo(100, 8);
    expect(summary.durationSec).toBe(20);
    expect(summary.maxAbsRollRad).toBeCloseTo(0.35, 10);
    expect(summary.maxTwsMps).toBe(10);
    expect(summary.validPolarSamples).toBe(2);
    expect(summary.totalSamples).toBe(3);
    expect(summary.validPolarRatio).toBeCloseTo(2 / 3, 10);
    // Mean of [100, 80] ONLY = 90 (null excluded!).
    expect(summary.meanPolarEfficiencyPct).toBeCloseTo(90, 6);
    expect(summary.starboardTackPct).toBeCloseTo(100 / 3, 6);
    expect(summary.portTackPct).toBeCloseTo(100 / 3, 6);
    expect(summary.headToWindPct).toBeCloseTo(100 / 3, 6);
  });

  it("excludes pending end-of-voyage maneuvers from mean loss and recovery summaries", () => {
    // Wind from north (0°):
    // - Complete tack at t=10s (315° -> 45°, pre=4.0, min=3.0 -> 25% loss, recovers to 3.6 at t=14s => 4s recovery)
    // - Pending gybe at t=36s (145° -> 215°, pre=4.0, drops to 2.0 -> 50% loss, track ends at t=40s unrecovered!)
    const frames: CanonicalTelemetryFrame[] = [];
    for (let t = 0; t <= 40; t++) {
      let headingDeg: number;
      let sog: number;
      if (t < 10) {
        headingDeg = 315;
        sog = 4.0;
      } else if (t === 10) {
        headingDeg = 0;
        sog = 3.2;
      } else if (t === 11) {
        headingDeg = 45;
        sog = 3.0;
      } else if (t < 14) {
        headingDeg = 45;
        sog = 3.3;
      } else if (t < 30) {
        headingDeg = 45;
        sog = 4.0;
      } else if (t < 36) {
        headingDeg = 145;
        sog = 4.0;
      } else if (t === 36) {
        headingDeg = 185;
        sog = 2.5;
      } else {
        headingDeg = 215;
        sog = 2.0; // unrecovered before track ends at t=40 (< 36 + 20)
      }
      const headingRad = normalizeAngle2Pi(headingDeg * DEG_TO_RAD);
      frames.push(
        createNeutralTelemetryFrame({
          timestampSec: t,
          headingRad,
          trueWindDirRad: 0,
          trueWindSpeedMps: 8,
          sogMps: sog,
          vx: sog * Math.sin(headingRad),
          vz: -sog * Math.cos(headingRad),
        }),
      );
    }

    const analytics = computeVoyageAnalytics(makeDataset(frames), racer);
    expect(analytics.maneuvers).toHaveLength(2);
    expect(analytics.maneuvers[0]!.kind).toBe("tack");
    expect(analytics.maneuvers[0]!.status).toBe("complete");
    expect(analytics.maneuvers[1]!.kind).toBe("gybe");
    expect(analytics.maneuvers[1]!.status).toBe("pending");

    expect(analytics.summary.tackCount).toBe(1);
    expect(analytics.summary.gybeCount).toBe(1);
    // Mean must equal ONLY the complete tack's 25% loss and 4s recovery (NOT averaged with pending 50%).
    expect(analytics.summary.meanManeuverLossPct).toBeCloseTo(25, 4);
    expect(analytics.summary.meanManeuverRecoverySec).toBeCloseTo(4, 4);
  });
});
