import { DEFAULT_SEA_STATE, DEG_TO_RAD, type MissionId, type TelemetryDataset } from "@/contracts";
import {
  getCoursePreset,
  getMissionSpec,
  getVesselProfile,
  normalizeAngle2Pi,
  smoothStep,
} from "@/domain";
import {
  REFERENCE_ORIGIN,
  buildCanonicalTrack,
  synthesizeHeadingSchedule,
  synthesizeRegattaTrack,
  synthesizeWaypointCourse,
  type RawPoseSample,
  type WaypointNode,
} from "./splineSynth";

const MAX_COACH_HEEL_RAD = 28 * DEG_TO_RAD;

const COACH_TRACK_NAMES: Readonly<Record<MissionId, string>> = {
  "tack-drill": "Coach Reference — Upwind Tacking Drill",
  "gybe-trim": "Coach Reference — Downwind Gybe & Trim",
  "windward-leeward": "Coach Reference — Windward-Leeward Course",
  "heavy-weather": "Coach Reference — Heavy Weather Control",
  "harbor-approach": "Coach Reference — Harbor Approach",
};

/**
 * Generates a deterministic, physically consistent 20 Hz coach reference track for any of the 5
 * training missions (`tack-drill`, `gybe-trim`, `windward-leeward`, `heavy-weather`,
 * `harbor-approach`). Every reference track completes its mission objectives cleanly.
 */
export function createCoachReferenceTrack(missionId: MissionId): TelemetryDataset {
  const spec = getMissionSpec(missionId);
  const vessel = getVesselProfile(spec.vesselProfileId);
  let samples: RawPoseSample[];

  switch (missionId) {
    case "tack-drill": {
      // Wind from 0° (North). Start close-hauled on starboard tack (315°), execute two clean tacks.
      samples = synthesizeHeadingSchedule(
        64,
        spec.startPose.x,
        spec.startPose.z,
        spec.wind,
        vessel,
        (t) => {
          const tack1 = smoothStep(15, 22, t);
          const tack2 = smoothStep(38, 45, t);
          // -45° -> +45° -> -45° relative to North (0°)
          const relDeg = -45 + 90 * tack1 - 90 * tack2;
          const tackDip =
            0.18 * Math.exp(-(((t - 18.5) / 2.2) ** 2)) +
            0.18 * Math.exp(-(((t - 41.5) / 2.2) ** 2));
          return {
            headingRad: relDeg * DEG_TO_RAD,
            paceFactor: 0.94 - tackDip,
          };
        },
      );
      break;
    }

    case "gybe-trim": {
      // Wind from 0° (North). Start on port broad reach (145°), execute two controlled gybes through 180°.
      samples = synthesizeHeadingSchedule(
        68,
        spec.startPose.x,
        spec.startPose.z,
        spec.wind,
        vessel,
        (t) => {
          const gybe1 = smoothStep(16, 23, t);
          const gybe2 = smoothStep(41, 48, t);
          // 145° -> 215° -> 145° (passing smoothly through 180°)
          const headingDeg = 145 + 70 * gybe1 - 70 * gybe2;
          const gybeDip =
            0.14 * Math.exp(-(((t - 19.5) / 2.5) ** 2)) +
            0.14 * Math.exp(-(((t - 44.5) / 2.5) ** 2));
          return {
            headingRad: headingDeg * DEG_TO_RAD,
            paceFactor: 0.95 - gybeDip,
          };
        },
      );
      break;
    }

    case "windward-leeward": {
      // Start (0, 52) -> northbound through startGate (z=35) -> upwind beat -> port round wl-windward (0,-140)
      // -> downwind run -> port round wl-leeward (0,68) -> northbound through finishGate (z=35).
      const waypoints: readonly WaypointNode[] = [
        { x: 0, z: 52 },
        { x: -10, z: 30 },
        { x: -58, z: -22 },
        { x: 46, z: -102 },
        { x: 18, z: -138 },
        { x: 12, z: -154 },
        { x: 0, z: -158 },
        { x: -14, z: -152 },
        { x: -20, z: -136 },
        { x: -52, z: -68 },
        { x: 26, z: 8 },
        { x: -18, z: 66 },
        { x: -12, z: 82 },
        { x: 0, z: 86 },
        { x: 14, z: 80 },
        { x: 16, z: 64 },
        { x: 6, z: 32 },
        { x: 2, z: 14 },
      ];
      samples = synthesizeWaypointCourse(waypoints, spec.wind, vessel, 0.95, 2.0);
      break;
    }

    case "heavy-weather": {
      // Wind 16.5 m/s from 45° NE. Cross triangle-regatta start gate (z=55) northbound and sail a
      // controlled 94-second reaching figure well inside the course boundary without excessive heel.
      samples = synthesizeHeadingSchedule(
        94,
        spec.startPose.x,
        spec.startPose.z,
        spec.wind,
        vessel,
        (t) => {
          const leg1 = smoothStep(12, 26, t);
          const leg2 = smoothStep(38, 60, t);
          const leg3 = smoothStep(64, 84, t);
          const headingDeg = 360 - 100 * leg1 - 115 * leg2 - 45 * leg3;
          return {
            headingRad: headingDeg * DEG_TO_RAD,
            paceFactor: 0.86,
          };
        },
      );
      break;
    }

    case "harbor-approach": {
      // Wind 7.0 m/s from 270° W. Start (0, -95) southbound -> enter harbor startGate (z=-28) ->
      // pass cleanly through breakwater gap (x=0, z=0) -> starboard round basin mark (0, 48) ->
      // northbound out through breakwater gap & finishGate (z=-28).
      const waypoints: readonly WaypointNode[] = [
        { x: 0, z: -95, maxSpeedMps: 3.1 },
        { x: 0, z: -55, maxSpeedMps: 3.1 },
        { x: 0, z: -24, maxSpeedMps: 2.9 },
        { x: 0, z: 2, maxSpeedMps: 2.7 },
        { x: 14, z: 26, maxSpeedMps: 2.5 },
        { x: 16, z: 48, maxSpeedMps: 2.4 },
        { x: 11, z: 62, maxSpeedMps: 2.3 },
        { x: 0, z: 66, maxSpeedMps: 2.3 },
        { x: -11, z: 62, maxSpeedMps: 2.4 },
        { x: -16, z: 48, maxSpeedMps: 2.5 },
        { x: -10, z: 24, maxSpeedMps: 2.6 },
        { x: -2, z: 0, maxSpeedMps: 2.8 },
        { x: 0, z: -28, maxSpeedMps: 2.9 },
        { x: 0, z: -52, maxSpeedMps: 3.0 },
      ];
      samples = synthesizeWaypointCourse(waypoints, spec.wind, vessel, 0.9, 1.9);
      break;
    }
  }

  return buildCanonicalTrack(samples, {
    id: `coach-${missionId}`,
    name: COACH_TRACK_NAMES[missionId],
    wind: spec.wind,
    seaState: spec.seaState,
    originGeo: REFERENCE_ORIGIN,
    courseId: getCoursePreset(
      spec.coursePresetId === "custom" ? "windward-leeward" : spec.coursePresetId,
    ).id,
    maxHeelRad: Math.min(MAX_COACH_HEEL_RAD, spec.maxSafeHeelRad - 4 * DEG_TO_RAD),
  });
}

/**
 * Generates a 60-second rival yacht comparison track matched to the built-in regatta dataset
 * (same origin, wind, sea state, and 20 Hz duration) for Demo Pack #1 dual-boat debriefing.
 */
export function createDemoComparisonTrack(seed = 2027): TelemetryDataset {
  const tackCenterSec = 13.2; // Tacks 1.7s later than the built-in yacht
  return synthesizeRegattaTrack({
    id: `demo-rival-${seed}`,
    name: "Rival Yacht — Tactical Line",
    seed,
    // Starts 8 m to windward/starboard of the built-in boat for clean visual separation.
    startX: 8,
    startZ: 3,
    seaState: DEFAULT_SEA_STATE,
    includeSeaStateInMeta: true,
    evaluateLeg(t) {
      const tack = smoothStep(tackCenterSec - 5.2, tackCenterSec + 5.2, t);
      const reach = smoothStep(23.5, 32.5, t);
      const rounding = smoothStep(44.5, 57.5, t);
      const windAngle = 0.86 * (2 * tack - 1) + (Math.PI / 2 - 0.86) * reach + 1.02 * rounding;
      const speedLoss = smoothStep(8, 13.5, t) - smoothStep(13.5, 23, t);
      const sogMps = 2.82 - 0.88 * speedLoss + 1.42 * smoothStep(23, 41, t) - 0.72 * rounding;
      return { headingRad: normalizeAngle2Pi(windAngle), sogMps };
    },
  });
}
