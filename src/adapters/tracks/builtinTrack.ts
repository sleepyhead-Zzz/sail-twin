import type { TrackGenerator } from "@/contracts";
import { normalizeAngle2Pi, smoothStep } from "@/domain";
import { synthesizeRegattaTrack } from "./splineSynth";

export type { TrackGenerator } from "@/contracts";

const TACK_CENTER_SEC = 11.5;

function sailingLeg(t: number) {
  // Cross the wind, settle on a beam reach, then bear away to a broad reach.
  const tack = smoothStep(TACK_CENTER_SEC - 5.5, TACK_CENTER_SEC + 5.5, t);
  const reach = smoothStep(22, 31, t);
  const rounding = smoothStep(43, 56, t);
  const windAngle = 0.82 * (2 * tack - 1) + (Math.PI / 2 - 0.82) * reach + 1.08 * rounding;
  const speedLoss = smoothStep(6, 12, t) - smoothStep(12, 22, t);
  const sogMps = 2.9 - 0.95 * speedLoss + 1.25 * smoothStep(22, 39, t) - 0.8 * rounding;
  return { headingRad: normalizeAngle2Pi(windAngle), sogMps };
}

export function createBuiltinTrackGenerator(): TrackGenerator {
  return {
    generate(seed = 2026) {
      return synthesizeRegattaTrack({
        id: `builtin-${seed}`,
        name: "Tack, beam reach and mark rounding",
        seed,
        evaluateLeg: sailingLeg,
      });
    },
  };
}
