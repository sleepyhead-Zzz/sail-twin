import {
  DEG_TO_RAD,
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

export type NarrativeHeadlineCode =
  | "calm"
  | "irons"
  | "close-hauled"
  | "beam-reach"
  | "broad-reach"
  | "running";

export type NarrativeDetailCode =
  | "calm"
  | "irons"
  | "heavy-heel"
  | "peak"
  | "good"
  | "moderate"
  | "stalled";

export type NarrativeActionHintCode =
  | "bear-away"
  | "ease-or-reef"
  | "trim-and-build-speed"
  | "optimize-trim";

export interface SailingNarrativeMetrics {
  readonly absTwaRad: number;
  readonly sogMps: number;
  readonly polarPct: number | null;
  readonly absHeelRad: number;
  readonly vmgMps: number;
  readonly twsMps: number;
  readonly noGoRad: number;
  readonly targetUpwindRad: number;
  readonly courseName: string;
}

export interface SailingNarrative {
  readonly pointOfSail: PointOfSail;
  readonly tackSide: NarrativeTackSide;
  readonly efficiencyTier: EfficiencyTier;
  readonly heelStatus: HeelStatus;
  readonly headlineCode: NarrativeHeadlineCode;
  readonly detailCode: NarrativeDetailCode;
  readonly actionHintCode: NarrativeActionHintCode | null;
  readonly metrics: SailingNarrativeMetrics;
}

const CLOSE_HAULED_MAX_RAD = 60 * DEG_TO_RAD;
const BEAM_REACH_MAX_RAD = 110 * DEG_TO_RAD;
const BROAD_REACH_MAX_RAD = 155 * DEG_TO_RAD;
const CENTER_BAND_RAD = 5 * DEG_TO_RAD;
const FLAT_HEEL_MAX_RAD = 8 * DEG_TO_RAD;
const BALANCED_HEEL_MAX_RAD = 22 * DEG_TO_RAD;
const CALM_WIND_MPS = 0.6;
const STALL_SPEED_MPS = 0.35;

const POS_HYSTERESIS_RAD = 3 * DEG_TO_RAD;
const HEEL_HYSTERESIS_RAD = 2 * DEG_TO_RAD;
const EFF_HYSTERESIS_PCT = 3;

function classifyPointOfSail(
  absTwaRad: number,
  noGoRad: number,
  previous?: PointOfSail | null,
): PointOfSail {
  if (previous) {
    if (previous === "irons" && absTwaRad < noGoRad + POS_HYSTERESIS_RAD) {
      return "irons";
    }
    if (
      previous === "close-hauled" &&
      absTwaRad >= noGoRad - POS_HYSTERESIS_RAD &&
      absTwaRad <= CLOSE_HAULED_MAX_RAD + POS_HYSTERESIS_RAD
    ) {
      return "close-hauled";
    }
    if (
      previous === "beam-reach" &&
      absTwaRad > CLOSE_HAULED_MAX_RAD - POS_HYSTERESIS_RAD &&
      absTwaRad <= BEAM_REACH_MAX_RAD + POS_HYSTERESIS_RAD
    ) {
      return "beam-reach";
    }
    if (
      previous === "broad-reach" &&
      absTwaRad > BEAM_REACH_MAX_RAD - POS_HYSTERESIS_RAD &&
      absTwaRad <= BROAD_REACH_MAX_RAD + POS_HYSTERESIS_RAD
    ) {
      return "broad-reach";
    }
    if (previous === "running" && absTwaRad > BROAD_REACH_MAX_RAD - POS_HYSTERESIS_RAD) {
      return "running";
    }
  }

  if (absTwaRad < noGoRad) return "irons";
  if (absTwaRad <= CLOSE_HAULED_MAX_RAD) return "close-hauled";
  if (absTwaRad <= BEAM_REACH_MAX_RAD) return "beam-reach";
  if (absTwaRad <= BROAD_REACH_MAX_RAD) return "broad-reach";
  return "running";
}

function classifyTackSide(twaRad: number): NarrativeTackSide {
  const absTwaRad = Math.abs(twaRad);
  if (absTwaRad < CENTER_BAND_RAD || absTwaRad > Math.PI - CENTER_BAND_RAD) {
    return "center";
  }
  return twaRad > 0 ? "starboard" : "port";
}

function classifyHeelStatus(absHeelRad: number, previous?: HeelStatus | null): HeelStatus {
  if (previous === "flat" && absHeelRad < FLAT_HEEL_MAX_RAD + HEEL_HYSTERESIS_RAD) {
    return "flat";
  }
  if (
    previous === "balanced" &&
    absHeelRad >= FLAT_HEEL_MAX_RAD - HEEL_HYSTERESIS_RAD &&
    absHeelRad <= BALANCED_HEEL_MAX_RAD + HEEL_HYSTERESIS_RAD
  ) {
    return "balanced";
  }
  if (previous === "heavy" && absHeelRad > BALANCED_HEEL_MAX_RAD - HEEL_HYSTERESIS_RAD) {
    return "heavy";
  }

  if (absHeelRad < FLAT_HEEL_MAX_RAD) return "flat";
  if (absHeelRad <= BALANCED_HEEL_MAX_RAD) return "balanced";
  return "heavy";
}

function classifyEfficiencyTier(
  pointOfSail: PointOfSail,
  sogMps: number,
  polarEfficiencyPct: number | null,
  previous?: EfficiencyTier | null,
): EfficiencyTier {
  if (pointOfSail === "irons" || sogMps < STALL_SPEED_MPS) {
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

function resolveHeadlineCode(pointOfSail: PointOfSail, isCalm: boolean): NarrativeHeadlineCode {
  if (isCalm) return "calm";
  return pointOfSail;
}

function resolveDetailCode(
  pointOfSail: PointOfSail,
  efficiencyTier: EfficiencyTier,
  heelStatus: HeelStatus,
  isCalm: boolean,
): NarrativeDetailCode {
  if (isCalm) return "calm";
  if (pointOfSail === "irons") return "irons";
  if (heelStatus === "heavy") return "heavy-heel";
  return efficiencyTier;
}

function resolveActionHintCode(
  pointOfSail: PointOfSail,
  efficiencyTier: EfficiencyTier,
  heelStatus: HeelStatus,
  isCalm: boolean,
  mode?: AppMode,
): NarrativeActionHintCode | null {
  const isInteractive = mode === "simulation" || mode === "training";
  if (!isInteractive || isCalm) return null;
  if (pointOfSail === "irons") return "bear-away";
  if (heelStatus === "heavy") return "ease-or-reef";
  if (efficiencyTier === "stalled") return "trim-and-build-speed";
  if (efficiencyTier === "moderate") return "optimize-trim";
  return null;
}

/**
 * Pure, deterministic SI-unit real-time sailing commentary classifier.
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
  const absTwaRad = Math.abs(polarMetrics.twaRad);
  const absHeelRad = Math.abs(frame.rollRad);
  const isCalm = frame.trueWindSpeedMps < CALM_WIND_MPS;

  const pointOfSail = classifyPointOfSail(absTwaRad, vessel.noGoRad, previous?.pointOfSail);
  const tackSide = classifyTackSide(polarMetrics.twaRad);
  const heelStatus = classifyHeelStatus(absHeelRad, previous?.heelStatus);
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
    headlineCode: resolveHeadlineCode(pointOfSail, isCalm),
    detailCode: resolveDetailCode(pointOfSail, efficiencyTier, heelStatus, isCalm),
    actionHintCode: resolveActionHintCode(pointOfSail, efficiencyTier, heelStatus, isCalm, mode),
    metrics: {
      absTwaRad,
      sogMps: frame.sogMps,
      polarPct:
        polarMetrics.polarEfficiencyPct === null
          ? null
          : Math.round(polarMetrics.polarEfficiencyPct),
      absHeelRad,
      vmgMps: polarMetrics.vmgMps,
      twsMps: frame.trueWindSpeedMps,
      noGoRad: vessel.noGoRad,
      targetUpwindRad: polarMetrics.optimalUpwindTwaRad,
      courseName: activeCourse?.name ?? "",
    },
  };
}
