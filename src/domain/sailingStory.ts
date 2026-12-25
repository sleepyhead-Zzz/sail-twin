import {
  MPS_TO_KNOTS,
  RAD_TO_DEG,
  type AppMode,
  type CanonicalTelemetryFrame,
  type CourseSpec,
  type VesselProfile,
} from "@/contracts";
import type { PointPolarMetrics } from "./analytics";

export type PointOfSail = "irons" | "close-hauled" | "beam-reach" | "broad-reach" | "running";

export type NarrativeTackSide = "port" | "starboard" | "center";

export type EfficiencyTier = "peak" | "good" | "moderate" | "stalled";

export type HeelStatus = "flat" | "balanced" | "heavy";

export interface SailingNarrativeParams {
  readonly twaDeg: number;
  readonly sogMps: number;
  readonly sogKt: number;
  readonly polarPct: number | null;
  readonly heelDeg: number;
  readonly vmgKt: number;
  readonly twsMps: number;
  readonly twsKt: number;
  readonly noGoDeg: number;
  readonly targetUpwindDeg: number;
  readonly courseName: string;
}

export interface SailingNarrative {
  readonly pointOfSail: PointOfSail;
  readonly tackSide: NarrativeTackSide;
  readonly efficiencyTier: EfficiencyTier;
  readonly heelStatus: HeelStatus;
  readonly headlineKey: string;
  readonly detailKey: string;
  readonly actionHintKey: string | null;
  readonly params: SailingNarrativeParams;
}

export const NARRATIVE_CLOSE_HAULED_MAX_DEG = 60;
export const NARRATIVE_BEAM_REACH_MAX_DEG = 110;
export const NARRATIVE_BROAD_REACH_MAX_DEG = 155;
export const NARRATIVE_CENTER_BAND_DEG = 5;
export const NARRATIVE_FLAT_HEEL_MAX_DEG = 8;
export const NARRATIVE_BALANCED_HEEL_MAX_DEG = 22;
export const NARRATIVE_CALM_WIND_MPS = 0.6;
export const NARRATIVE_STALL_SPEED_MPS = 0.35;

const POS_HYSTERESIS_DEG = 3;
const HEEL_HYSTERESIS_DEG = 2;
const EFF_HYSTERESIS_PCT = 3;

function classifyPointOfSail(
  absTwaDeg: number,
  noGoDeg: number,
  previous?: PointOfSail | null,
): PointOfSail {
  if (previous) {
    if (previous === "irons" && absTwaDeg < noGoDeg + POS_HYSTERESIS_DEG) {
      return "irons";
    }
    if (
      previous === "close-hauled" &&
      absTwaDeg >= noGoDeg - POS_HYSTERESIS_DEG &&
      absTwaDeg <= NARRATIVE_CLOSE_HAULED_MAX_DEG + POS_HYSTERESIS_DEG
    ) {
      return "close-hauled";
    }
    if (
      previous === "beam-reach" &&
      absTwaDeg > NARRATIVE_CLOSE_HAULED_MAX_DEG - POS_HYSTERESIS_DEG &&
      absTwaDeg <= NARRATIVE_BEAM_REACH_MAX_DEG + POS_HYSTERESIS_DEG
    ) {
      return "beam-reach";
    }
    if (
      previous === "broad-reach" &&
      absTwaDeg > NARRATIVE_BEAM_REACH_MAX_DEG - POS_HYSTERESIS_DEG &&
      absTwaDeg <= NARRATIVE_BROAD_REACH_MAX_DEG + POS_HYSTERESIS_DEG
    ) {
      return "broad-reach";
    }
    if (previous === "running" && absTwaDeg > NARRATIVE_BROAD_REACH_MAX_DEG - POS_HYSTERESIS_DEG) {
      return "running";
    }
  }

  if (absTwaDeg < noGoDeg) return "irons";
  if (absTwaDeg <= NARRATIVE_CLOSE_HAULED_MAX_DEG) return "close-hauled";
  if (absTwaDeg <= NARRATIVE_BEAM_REACH_MAX_DEG) return "beam-reach";
  if (absTwaDeg <= NARRATIVE_BROAD_REACH_MAX_DEG) return "broad-reach";
  return "running";
}

function classifyTackSide(twaRad: number): NarrativeTackSide {
  const absTwaDeg = Math.abs(twaRad) * RAD_TO_DEG;
  if (absTwaDeg < NARRATIVE_CENTER_BAND_DEG || absTwaDeg > 180 - NARRATIVE_CENTER_BAND_DEG) {
    return "center";
  }
  return twaRad > 0 ? "starboard" : "port";
}

function classifyHeelStatus(absHeelDeg: number, previous?: HeelStatus | null): HeelStatus {
  if (previous === "flat" && absHeelDeg < NARRATIVE_FLAT_HEEL_MAX_DEG + HEEL_HYSTERESIS_DEG) {
    return "flat";
  }
  if (
    previous === "balanced" &&
    absHeelDeg >= NARRATIVE_FLAT_HEEL_MAX_DEG - HEEL_HYSTERESIS_DEG &&
    absHeelDeg <= NARRATIVE_BALANCED_HEEL_MAX_DEG + HEEL_HYSTERESIS_DEG
  ) {
    return "balanced";
  }
  if (previous === "heavy" && absHeelDeg > NARRATIVE_BALANCED_HEEL_MAX_DEG - HEEL_HYSTERESIS_DEG) {
    return "heavy";
  }

  if (absHeelDeg < NARRATIVE_FLAT_HEEL_MAX_DEG) return "flat";
  if (absHeelDeg <= NARRATIVE_BALANCED_HEEL_MAX_DEG) return "balanced";
  return "heavy";
}

function classifyEfficiencyTier(
  pointOfSail: PointOfSail,
  sogMps: number,
  polarEfficiencyPct: number | null,
  previous?: EfficiencyTier | null,
): EfficiencyTier {
  if (pointOfSail === "irons" || sogMps < NARRATIVE_STALL_SPEED_MPS) {
    return "stalled";
  }
  if (polarEfficiencyPct === null) {
    if (sogMps >= 1.0) return "good";
    return "moderate";
  }

  if (previous === "peak" && polarEfficiencyPct >= 92 - EFF_HYSTERESIS_PCT) return "peak";
  if (
    previous === "good" &&
    polarEfficiencyPct >= 75 - EFF_HYSTERESIS_PCT &&
    polarEfficiencyPct < 92 + EFF_HYSTERESIS_PCT
  ) {
    return "good";
  }
  if (
    previous === "moderate" &&
    polarEfficiencyPct >= 50 - EFF_HYSTERESIS_PCT &&
    polarEfficiencyPct < 75 + EFF_HYSTERESIS_PCT
  ) {
    return "moderate";
  }
  if (previous === "stalled" && polarEfficiencyPct < 50 + EFF_HYSTERESIS_PCT) return "stalled";

  if (polarEfficiencyPct >= 92) return "peak";
  if (polarEfficiencyPct >= 75) return "good";
  if (polarEfficiencyPct >= 50) return "moderate";
  return "stalled";
}

function resolveHeadlineKey(pointOfSail: PointOfSail, isCalm: boolean): string {
  if (isCalm) return "story.headline.calm";
  switch (pointOfSail) {
    case "irons":
      return "story.headline.irons";
    case "close-hauled":
      return "story.headline.closeHauled";
    case "beam-reach":
      return "story.headline.beamReach";
    case "broad-reach":
      return "story.headline.broadReach";
    case "running":
      return "story.headline.running";
  }
}

function resolveDetailKey(
  pointOfSail: PointOfSail,
  efficiencyTier: EfficiencyTier,
  heelStatus: HeelStatus,
  isCalm: boolean,
): string {
  if (isCalm) return "story.detail.calm";
  if (pointOfSail === "irons") return "story.detail.irons";
  if (heelStatus === "heavy") return "story.detail.heavyHeel";
  switch (efficiencyTier) {
    case "peak":
      return "story.detail.peak";
    case "good":
      return "story.detail.good";
    case "moderate":
      return "story.detail.moderate";
    case "stalled":
      return "story.detail.stalled";
  }
}

function resolveActionHintKey(
  pointOfSail: PointOfSail,
  efficiencyTier: EfficiencyTier,
  heelStatus: HeelStatus,
  isCalm: boolean,
  mode?: AppMode,
): string | null {
  const isInteractive = mode === "simulation" || mode === "training";
  if (!isInteractive || isCalm) return null;
  if (pointOfSail === "irons") return "story.hint.bearAway";
  if (heelStatus === "heavy") return "story.hint.easeOrReef";
  if (efficiencyTier === "stalled") return "story.hint.trimAndBuildSpeed";
  if (efficiencyTier === "moderate") return "story.hint.optimizeTrim";
  return null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Pure, deterministic real-time sailing commentary classifier.
 * Pass `previous` to apply boundary hysteresis without any internal mutable state.
 */
export function evaluateSailingNarrative(
  frame: Pick<
    CanonicalTelemetryFrame,
    "sogMps" | "rollRad" | "trueWindSpeedMps" | "apparentWindAngleRad"
  >,
  vessel: Pick<VesselProfile, "noGoRad">,
  polarMetrics: PointPolarMetrics,
  activeCourse?: Pick<CourseSpec, "name"> | null,
  mode?: AppMode,
  previous?: SailingNarrative | null,
): SailingNarrative {
  const noGoDeg = vessel.noGoRad * RAD_TO_DEG;
  const absTwaDeg = Math.abs(polarMetrics.twaRad) * RAD_TO_DEG;
  const absHeelDeg = Math.abs(frame.rollRad) * RAD_TO_DEG;
  const isCalm = frame.trueWindSpeedMps < NARRATIVE_CALM_WIND_MPS;

  const pointOfSail = classifyPointOfSail(absTwaDeg, noGoDeg, previous?.pointOfSail);
  const tackSide = classifyTackSide(polarMetrics.twaRad);
  const heelStatus = classifyHeelStatus(absHeelDeg, previous?.heelStatus);
  const efficiencyTier = classifyEfficiencyTier(
    pointOfSail,
    frame.sogMps,
    polarMetrics.polarEfficiencyPct,
    previous?.efficiencyTier,
  );

  return {
    pointOfSail,
    tackSide,
    efficiencyTier,
    heelStatus,
    headlineKey: resolveHeadlineKey(pointOfSail, isCalm),
    detailKey: resolveDetailKey(pointOfSail, efficiencyTier, heelStatus, isCalm),
    actionHintKey: resolveActionHintKey(pointOfSail, efficiencyTier, heelStatus, isCalm, mode),
    params: {
      twaDeg: Math.round(absTwaDeg),
      sogMps: frame.sogMps,
      sogKt: round1(frame.sogMps * MPS_TO_KNOTS),
      polarPct:
        polarMetrics.polarEfficiencyPct === null
          ? null
          : Math.round(polarMetrics.polarEfficiencyPct),
      heelDeg: Math.round(absHeelDeg),
      vmgKt: round1(polarMetrics.vmgMps * MPS_TO_KNOTS),
      twsMps: frame.trueWindSpeedMps,
      twsKt: round1(frame.trueWindSpeedMps * MPS_TO_KNOTS),
      noGoDeg: Math.round(noGoDeg),
      targetUpwindDeg: Math.round(polarMetrics.optimalUpwindTwaRad * RAD_TO_DEG),
      courseName: activeCourse?.name ?? "",
    },
  };
}
