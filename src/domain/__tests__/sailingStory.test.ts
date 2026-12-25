import { describe, expect, it } from "vitest";
import {
  DEFAULT_COURSE_SPEC,
  DEG_TO_RAD,
  createNeutralTelemetryFrame,
  type AppMode,
} from "@/contracts";
import { computePointPolarMetrics } from "../analytics";
import { evaluateSailingNarrative } from "../sailingStory";
import { VESSEL_PROFILES } from "../vessels";

const racer = VESSEL_PROFILES["racer-11m"];

function buildCase(options: {
  headingDeg?: number;
  twdDeg?: number;
  twsMps?: number;
  sogMps?: number;
  rollDeg?: number;
  mode?: AppMode;
}) {
  const headingRad = (options.headingDeg ?? 0) * DEG_TO_RAD;
  const trueWindDirRad = (options.twdDeg ?? 45) * DEG_TO_RAD;
  const trueWindSpeedMps = options.twsMps ?? 8;
  const sogMps = options.sogMps ?? 3.5;
  const rollRad = (options.rollDeg ?? -12) * DEG_TO_RAD;
  const vx = sogMps * Math.sin(headingRad);
  const vz = -sogMps * Math.cos(headingRad);
  const frame = createNeutralTelemetryFrame({
    headingRad,
    trueWindDirRad,
    trueWindSpeedMps,
    sogMps,
    vx,
    vz,
    rollRad,
  });
  const polar = computePointPolarMetrics(frame, racer);
  return { frame, polar };
}

describe("evaluateSailingNarrative", () => {
  it("classifies all five points of sail and tack sides accurately using SI metrics and enum codes", () => {
    // Wind from North (0 deg).
    const irons = buildCase({ headingDeg: 10, twdDeg: 0, sogMps: 0.4 });
    const ironsStory = evaluateSailingNarrative(irons.frame, racer, irons.polar, null, "replay");
    expect(ironsStory.pointOfSail).toBe("irons");
    expect(ironsStory.tackSide).toBe("port");
    expect(ironsStory.efficiencyTier).toBe("stalled");
    expect(ironsStory.headlineCode).toBe("irons");
    expect(ironsStory.detailCode).toBe("irons");
    expect(ironsStory.actionHintCode).toBeNull();

    // Dead head-to-wind -> center tack.
    const headToWind = buildCase({ headingDeg: 2, twdDeg: 0, sogMps: 0.2 });
    expect(evaluateSailingNarrative(headToWind.frame, racer, headToWind.polar).tackSide).toBe(
      "center",
    );

    // Close-hauled starboard tack (TWA = +45° <= 60°).
    const closeHauled = buildCase({ headingDeg: 315, twdDeg: 0, sogMps: 3.4, rollDeg: -14 });
    const closeStory = evaluateSailingNarrative(
      closeHauled.frame,
      racer,
      closeHauled.polar,
      DEFAULT_COURSE_SPEC,
      "replay",
    );
    expect(closeStory.pointOfSail).toBe("close-hauled");
    expect(closeStory.tackSide).toBe("starboard");
    expect(closeStory.heelStatus).toBe("balanced");
    expect(closeStory.headlineCode).toBe("close-hauled");
    expect(closeStory.metrics.absTwaRad).toBeCloseTo(45 * DEG_TO_RAD, 10);
    expect(closeStory.metrics.absHeelRad).toBeCloseTo(14 * DEG_TO_RAD, 10);
    expect(closeStory.metrics.sogMps).toBeCloseTo(3.4, 6);
    expect(closeStory.metrics.twsMps).toBeCloseTo(8, 6);
    expect(closeStory.metrics.noGoRad).toBeCloseTo(racer.noGoRad, 10);
    expect(closeStory.metrics.targetUpwindRad).toBeCloseTo(
      closeHauled.polar.optimalUpwindTwaRad,
      10,
    );
    expect(closeStory.metrics.courseName).toBe(DEFAULT_COURSE_SPEC.name);

    // Beam reach port tack (TWA = -90° <= 110°).
    const beam = buildCase({ headingDeg: 90, twdDeg: 0, sogMps: 4.3, rollDeg: 12 });
    const beamStory = evaluateSailingNarrative(beam.frame, racer, beam.polar);
    expect(beamStory.pointOfSail).toBe("beam-reach");
    expect(beamStory.tackSide).toBe("port");
    expect(beamStory.efficiencyTier).toBe("peak");
    expect(beamStory.headlineCode).toBe("beam-reach");
    expect(beamStory.detailCode).toBe("peak");

    // Broad reach starboard tack (TWA = +135° <= 155°).
    const broad = buildCase({ headingDeg: 225, twdDeg: 0, sogMps: 3.5, rollDeg: -6 });
    const broadStory = evaluateSailingNarrative(broad.frame, racer, broad.polar);
    expect(broadStory.pointOfSail).toBe("broad-reach");
    expect(broadStory.tackSide).toBe("starboard");
    expect(broadStory.heelStatus).toBe("flat");
    expect(broadStory.headlineCode).toBe("broad-reach");

    // Running dead downwind (TWA = 178° > 155° -> center).
    const run = buildCase({ headingDeg: 178, twdDeg: 0, sogMps: 2.5, rollDeg: 2 });
    const runStory = evaluateSailingNarrative(run.frame, racer, run.polar);
    expect(runStory.pointOfSail).toBe("running");
    expect(runStory.tackSide).toBe("center");
    expect(runStory.headlineCode).toBe("running");
  });

  it("produces actionable hints only in interactive modes (simulation/training)", () => {
    // In irons -> bear-away in simulation/training, null in replay/live.
    const irons = buildCase({ headingDeg: 350, twdDeg: 0, sogMps: 0.3 });
    expect(
      evaluateSailingNarrative(irons.frame, racer, irons.polar, null, "simulation").actionHintCode,
    ).toBe("bear-away");
    expect(
      evaluateSailingNarrative(irons.frame, racer, irons.polar, null, "training").actionHintCode,
    ).toBe("bear-away");
    expect(
      evaluateSailingNarrative(irons.frame, racer, irons.polar, null, "replay").actionHintCode,
    ).toBeNull();
    expect(
      evaluateSailingNarrative(irons.frame, racer, irons.polar, null, "live").actionHintCode,
    ).toBeNull();

    // Heavy heel -> ease-or-reef.
    const heavy = buildCase({ headingDeg: 310, twdDeg: 0, sogMps: 3.8, rollDeg: -28 });
    const heavyStory = evaluateSailingNarrative(
      heavy.frame,
      racer,
      heavy.polar,
      null,
      "simulation",
    );
    expect(heavyStory.heelStatus).toBe("heavy");
    expect(heavyStory.detailCode).toBe("heavy-heel");
    expect(heavyStory.actionHintCode).toBe("ease-or-reef");

    // Moderate polar efficiency (~60%) -> optimize-trim.
    const underTrimmed = buildCase({ headingDeg: 270, twdDeg: 0, sogMps: 2.7, rollDeg: -10 });
    const trimStory = evaluateSailingNarrative(
      underTrimmed.frame,
      racer,
      underTrimmed.polar,
      null,
      "training",
    );
    expect(trimStory.efficiencyTier).toBe("moderate");
    expect(trimStory.actionHintCode).toBe("optimize-trim");

    // Stalled outside no-go zone -> trim-and-build-speed.
    const stalled = buildCase({ headingDeg: 270, twdDeg: 0, sogMps: 0.2, rollDeg: -5 });
    const stallStory = evaluateSailingNarrative(
      stalled.frame,
      racer,
      stalled.polar,
      null,
      "simulation",
    );
    expect(stallStory.efficiencyTier).toBe("stalled");
    expect(stallStory.actionHintCode).toBe("trim-and-build-speed");

    // Peak sailing with balanced heel -> no hint needed.
    const peak = buildCase({ headingDeg: 270, twdDeg: 0, sogMps: 4.5, rollDeg: -15 });
    const peakStory = evaluateSailingNarrative(peak.frame, racer, peak.polar, null, "simulation");
    expect(peakStory.efficiencyTier).toBe("peak");
    expect(peakStory.actionHintCode).toBeNull();
  });

  it("handles calm conditions and pure functional boundary hysteresis deterministically", () => {
    const calm = buildCase({ headingDeg: 90, twdDeg: 0, twsMps: 0.2, sogMps: 0.1 });
    const calmStory = evaluateSailingNarrative(calm.frame, racer, calm.polar, null, "simulation");
    expect(calmStory.headlineCode).toBe("calm");
    expect(calmStory.detailCode).toBe("calm");
    expect(calmStory.actionHintCode).toBeNull();

    // Hysteresis holds close-hauled across a tiny 1-degree jitter past 60°.
    const at59 = buildCase({ headingDeg: 59, twdDeg: 0, sogMps: 3.6, rollDeg: 14 });
    const prev = evaluateSailingNarrative(at59.frame, racer, at59.polar, null, "simulation");
    expect(prev.pointOfSail).toBe("close-hauled");

    const at61 = buildCase({ headingDeg: 61, twdDeg: 0, sogMps: 3.6, rollDeg: 14 });
    const withoutPrev = evaluateSailingNarrative(at61.frame, racer, at61.polar, null, "simulation");
    const withPrev = evaluateSailingNarrative(
      at61.frame,
      racer,
      at61.polar,
      null,
      "simulation",
      prev,
    );
    expect(withoutPrev.pointOfSail).toBe("beam-reach");
    expect(withPrev.pointOfSail).toBe("close-hauled");

    // Moving well beyond the 3° deadband transitions cleanly.
    const at66 = buildCase({ headingDeg: 66, twdDeg: 0, sogMps: 3.6, rollDeg: 14 });
    const transitioned = evaluateSailingNarrative(
      at66.frame,
      racer,
      at66.polar,
      null,
      "simulation",
      prev,
    );
    expect(transitioned.pointOfSail).toBe("beam-reach");
  });

  it("returns null polarPct whenever polarEfficiencyPct is null (no-go zone / calm / hysteresis edge) instead of 0", () => {
    // Deep inside no-go zone (irons): polarEfficiencyPct is null -> polarPct must be null, never 0.
    const irons = buildCase({ headingDeg: 10, twdDeg: 0, twsMps: 8, sogMps: 0.4 });
    expect(irons.polar.polarEfficiencyPct).toBeNull();
    const ironsStory = evaluateSailingNarrative(
      irons.frame,
      racer,
      irons.polar,
      null,
      "simulation",
    );
    expect(ironsStory.pointOfSail).toBe("irons");
    expect(ironsStory.metrics.polarPct).toBeNull();

    // Dead calm: polarEfficiencyPct is null -> polarPct must be null.
    const calm = buildCase({ headingDeg: 90, twdDeg: 0, twsMps: 0.1, sogMps: 0.05 });
    expect(calm.polar.polarEfficiencyPct).toBeNull();
    const calmStory = evaluateSailingNarrative(calm.frame, racer, calm.polar, null, "simulation");
    expect(calmStory.metrics.polarPct).toBeNull();

    // Hysteresis edge: previously close-hauled at 40°, briefly pinches 1° inside no-go zone with speed.
    const closeHauled = buildCase({ headingDeg: 40, twdDeg: 0, twsMps: 8, sogMps: 3.2 });
    const prevClose = evaluateSailingNarrative(
      closeHauled.frame,
      racer,
      closeHauled.polar,
      null,
      "simulation",
    );
    expect(prevClose.pointOfSail).toBe("close-hauled");
    expect(prevClose.metrics.polarPct).toBeTypeOf("number");
    expect(prevClose.metrics.polarPct).toBe(Math.round(closeHauled.polar.polarEfficiencyPct!));

    const noGoEdgeDeg = Math.floor(racer.noGoRad * (180 / Math.PI)) - 1;
    const pinched = buildCase({ headingDeg: noGoEdgeDeg, twdDeg: 0, twsMps: 8, sogMps: 2.0 });
    expect(pinched.polar.polarEfficiencyPct).toBeNull();
    const pinchedStory = evaluateSailingNarrative(
      pinched.frame,
      racer,
      pinched.polar,
      null,
      "simulation",
      prevClose,
    );
    expect(pinchedStory.pointOfSail).toBe("close-hauled");
    expect(pinchedStory.metrics.polarPct).toBeNull();
  });
});
