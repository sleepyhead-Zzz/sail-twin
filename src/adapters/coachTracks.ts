import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_PARAMS,
  DEG_TO_RAD,
  MAX_RUDDER_RAD,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryDataset,
  type CanonicalTelemetryFrame,
  type GeoCoord,
  type MissionId,
  type MutableTelemetryFrame,
  type SeaStateParams,
  type Vec2,
  type VesselProfile,
  type WindParams,
} from "@/contracts";
import {
  createGeoProjector,
  createWaveFieldSampler,
  createWindModel,
  getCoursePreset,
  getMissionSpec,
  getVesselProfile,
  headingToForwardXZ,
  headingToStarboardXZ,
  normalizeAngle2Pi,
  samplePolarSpeedMps,
  shortestAngleDelta,
} from "@/domain";

const HZ = 20;
const DT = 1 / HZ;
const MAX_COACH_HEEL_RAD = 28 * DEG_TO_RAD;
const REFERENCE_ORIGIN: GeoCoord = { latDeg: 36.05, lonDeg: 120.4 };

const COACH_TRACK_NAMES: Readonly<Record<MissionId, string>> = {
  "tack-drill": "Coach Reference — Upwind Tacking Drill",
  "gybe-trim": "Coach Reference — Downwind Gybe & Trim",
  "windward-leeward": "Coach Reference — Windward-Leeward Course",
  "heavy-weather": "Coach Reference — Heavy Weather Control",
  "harbor-approach": "Coach Reference — Harbor Approach",
};

function smoothStep(t: number, start: number, end: number): number {
  const u = Math.min(1, Math.max(0, (t - start) / (end - start)));
  return u * u * (3 - 2 * u);
}

interface RawPoseSample {
  readonly t: number;
  readonly x: number;
  readonly z: number;
  readonly headingRad: number;
  readonly sogMps: number;
}

/**
 * Converts a sequence of 20 Hz planar poses into a full canonical SI `TelemetryDataset`
 * with exact Gerstner wave elevation/slopes, apparent wind, sail trim, heel, and rudder angle.
 */
function buildCanonicalTrack(
  samples: readonly RawPoseSample[],
  options: {
    readonly id: string;
    readonly name: string;
    readonly wind: WindParams;
    readonly seaState: SeaStateParams;
    readonly originGeo: GeoCoord;
    readonly courseId: string;
    readonly maxHeelRad?: number;
  },
): CanonicalTelemetryDataset {
  const waves = createWaveFieldSampler();
  const windModel = createWindModel();
  const maxHeel = options.maxHeelRad ?? MAX_COACH_HEEL_RAD;
  const frames: MutableTelemetryFrame[] = [];

  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i]!;
    const prev = i > 0 ? samples[i - 1]! : cur;
    const next = i + 1 < samples.length ? samples[i + 1]! : cur;
    const spanT = next.t - prev.t;

    const vx = spanT > 0 ? (next.x - prev.x) / spanT : cur.sogMps * Math.sin(cur.headingRad);
    const vz = spanT > 0 ? (next.z - prev.z) / spanT : -cur.sogMps * Math.cos(cur.headingRad);
    const actualSpeed = Math.hypot(vx, vz);
    const sogMps = actualSpeed > 1e-4 ? actualSpeed : cur.sogMps;
    const cogRad = actualSpeed > 1e-4 ? normalizeAngle2Pi(Math.atan2(vx, 0 - vz)) : cur.headingRad;

    const yawRate = spanT > 0 ? shortestAngleDelta(prev.headingRad, next.headingRad) / spanT : 0;
    const rudderAngleRad = Math.max(
      -MAX_RUDDER_RAD,
      Math.min(
        MAX_RUDDER_RAD,
        Math.atan((0.65 * BOAT_RIG_DIMENSIONS.loaM * yawRate) / Math.max(sogMps, 0.5)),
      ),
    );

    const forward = headingToForwardXZ(cur.headingRad);
    const starboard = headingToStarboardXZ(cur.headingRad);
    const wave = waves.sample(cur.x, cur.z, cur.t, options.seaState);
    const bowSlope = wave.slopeX * forward.x + wave.slopeZ * forward.z;
    const crossSlope = wave.slopeX * starboard.x + wave.slopeZ * starboard.z;

    const apparent = windModel.computeApparentWind(
      options.wind,
      { x: vx, y: 0, z: vz },
      cur.headingRad,
    );
    const trim = windModel.computeAutoSailTrim(apparent.apparentWindAngleRad);
    const side = Math.sin(apparent.apparentWindAngleRad);
    const rawRoll =
      -side * 0.36 * Math.min(1.3, (apparent.apparentWindSpeedMps / 8) ** 2) -
      Math.abs(side) * 0.32 * crossSlope;
    const rollRad = Math.max(-maxHeel, Math.min(maxHeel, rawRoll));
    const pitchRad = Math.max(-Math.PI / 4, Math.min(Math.PI / 4, Math.atan(bowSlope)));

    frames.push(
      createNeutralTelemetryFrame({
        timestampSec: cur.t,
        x: cur.x,
        y: wave.elevationM,
        z: cur.z,
        headingRad: cur.headingRad,
        pitchRad,
        rollRad,
        sogMps,
        cogRad,
        vx,
        vy: 0,
        vz,
        trueWindSpeedMps: options.wind.trueWindSpeedMps,
        trueWindDirRad: options.wind.trueWindDirRad,
        apparentWindSpeedMps: apparent.apparentWindSpeedMps,
        apparentWindAngleRad: apparent.apparentWindAngleRad,
        rudderAngleRad,
        mainSailAngleRad: trim.mainSailAngleRad,
        jibSailAngleRad: trim.jibSailAngleRad,
        waveHeightM: wave.elevationM,
      } satisfies CanonicalTelemetryFrame),
    );
  }

  // Differentiate vertical heave velocity smoothly along the trajectory.
  for (let i = 0; i < frames.length; i++) {
    const before = frames[Math.max(0, i - 1)]!;
    const after = frames[Math.min(frames.length - 1, i + 1)]!;
    const dt = after.timestampSec - before.timestampSec;
    frames[i]!.vy = dt > 0 ? (after.y - before.y) / dt : 0;
  }

  const durationSec = frames.at(-1)?.timestampSec ?? 0;
  return {
    meta: {
      id: options.id,
      name: options.name,
      source: "builtin",
      durationSec,
      frameCount: frames.length,
      originGeo: options.originGeo,
      seaState: options.seaState,
      courseId: options.courseId,
    },
    seaState: options.seaState,
    fieldProvenance: createDefaultFieldProvenance("derived"),
    frames,
  };
}

interface WaypointNode extends Vec2 {
  /** Optional cap on speed (m/s) approaching this waypoint (e.g. slow harbor turns). */
  readonly maxSpeedMps?: number;
}

/**
 * Samples a smooth Catmull-Rom curve through waypoints at uniform arc-length, then marches
 * along it at 20 Hz paced by the vessel's polar speed for the local true wind angle.
 */
function synthesizeWaypointCourse(
  waypoints: readonly WaypointNode[],
  wind: WindParams,
  vessel: VesselProfile,
  polarPaceFactor: number,
  minSpeedMps = 1.6,
): RawPoseSample[] {
  // Build densely sampled Catmull-Rom polyline for smooth curvature & natural rudder transitions.
  const dense: { x: number; z: number; maxSpeedMps: number }[] = [];
  const segSubdivs = 24;
  for (let i = 0; i < waypoints.length - 1; i++) {
    const p0 = waypoints[Math.max(0, i - 1)]!;
    const p1 = waypoints[i]!;
    const p2 = waypoints[i + 1]!;
    const p3 = waypoints[Math.min(waypoints.length - 1, i + 2)]!;
    const cap1 = p1.maxSpeedMps ?? 20;
    const cap2 = p2.maxSpeedMps ?? 20;

    for (let s = 0; s < segSubdivs; s++) {
      const u = s / segSubdivs;
      const u2 = u * u;
      const u3 = u2 * u;
      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * u +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * u2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * u3);
      const z =
        0.5 *
        (2 * p1.z +
          (-p0.z + p2.z) * u +
          (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * u2 +
          (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * u3);
      dense.push({ x, z, maxSpeedMps: cap1 + (cap2 - cap1) * u });
    }
  }
  const endPt = waypoints[waypoints.length - 1]!;
  dense.push({ x: endPt.x, z: endPt.z, maxSpeedMps: endPt.maxSpeedMps ?? 20 });

  // Cumulative arc length along dense curve.
  const arc: number[] = [0];
  for (let i = 1; i < dense.length; i++) {
    const prev = dense[i - 1]!;
    const cur = dense[i]!;
    arc.push(arc[i - 1]! + Math.hypot(cur.x - prev.x, cur.z - prev.z));
  }
  const totalLength = arc[arc.length - 1]!;

  function sampleAtArc(dist: number): { x: number; z: number; headingRad: number; capMps: number } {
    const clamped = Math.max(0, Math.min(totalLength, dist));
    let lo = 0;
    let hi = arc.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (arc[mid]! <= clamped) lo = mid;
      else hi = mid;
    }
    const segLen = Math.max(1e-6, arc[hi]! - arc[lo]!);
    const alpha = (clamped - arc[lo]!) / segLen;
    const a = dense[lo]!;
    const b = dense[hi]!;
    const x = a.x + (b.x - a.x) * alpha;
    const z = a.z + (b.z - a.z) * alpha;
    const capMps = a.maxSpeedMps + (b.maxSpeedMps - a.maxSpeedMps) * alpha;

    const lookA = dense[Math.max(0, lo - 1)]!;
    const lookB = dense[Math.min(dense.length - 1, hi + 1)]!;
    const dx = lookB.x - lookA.x;
    const dz = lookB.z - lookA.z;
    const headingRad = normalizeAngle2Pi(Math.atan2(dx, 0 - dz));
    return { x, z, headingRad, capMps };
  }

  const samples: RawPoseSample[] = [];
  let s = 0;
  let step = 0;
  let smoothedSpeed = 0;

  while (s < totalLength && step <= 4800) {
    const t = step * DT;
    const pt = sampleAtArc(s);
    const twa = shortestAngleDelta(pt.headingRad, wind.trueWindDirRad);
    const polarSpeed = samplePolarSpeedMps(vessel, wind.trueWindSpeedMps, twa);
    const rawTarget =
      polarSpeed > 0.25 ? Math.max(minSpeedMps, polarSpeed * polarPaceFactor) : minSpeedMps;
    const targetSpeed = Math.min(pt.capMps, rawTarget);
    smoothedSpeed = step === 0 ? targetSpeed : smoothedSpeed + (targetSpeed - smoothedSpeed) * 0.12;
    samples.push({
      t,
      x: pt.x,
      z: pt.z,
      headingRad: pt.headingRad,
      sogMps: smoothedSpeed,
    });
    s += smoothedSpeed * DT;
    step++;
  }

  const finalPt = sampleAtArc(totalLength);
  samples.push({
    t: step * DT,
    x: finalPt.x,
    z: finalPt.z,
    headingRad: finalPt.headingRad,
    sogMps: Math.max(minSpeedMps, smoothedSpeed),
  });
  return samples;
}

function synthesizeHeadingSchedule(
  durationSec: number,
  startX: number,
  startZ: number,
  wind: WindParams,
  vessel: VesselProfile,
  evalStep: (t: number) => { readonly headingRad: number; readonly paceFactor: number },
): RawPoseSample[] {
  const count = Math.round(durationSec * HZ);
  const samples: RawPoseSample[] = [];
  let x = startX;
  let z = startZ;
  let prevVx = 0;
  let prevVz = 0;

  for (let i = 0; i <= count; i++) {
    const t = i * DT;
    const { headingRad: rawHeading, paceFactor } = evalStep(t);
    const headingRad = normalizeAngle2Pi(rawHeading);
    const twa = shortestAngleDelta(headingRad, wind.trueWindDirRad);
    const polarSpeed = samplePolarSpeedMps(vessel, wind.trueWindSpeedMps, twa);
    const sogMps = polarSpeed > 0.25 ? Math.max(1.4, polarSpeed * paceFactor) : 1.8;
    const forward = headingToForwardXZ(headingRad);
    const vx = sogMps * forward.x;
    const vz = sogMps * forward.z;
    if (i > 0) {
      x += 0.5 * (prevVx + vx) * DT;
      z += 0.5 * (prevVz + vz) * DT;
    }
    samples.push({ t, x, z, headingRad, sogMps });
    prevVx = vx;
    prevVz = vz;
  }
  return samples;
}

/**
 * Generates a deterministic, physically consistent 20 Hz coach reference track for any of the 5
 * training missions (`tack-drill`, `gybe-trim`, `windward-leeward`, `heavy-weather`,
 * `harbor-approach`). Every reference track completes its mission objectives cleanly.
 */
export function createCoachReferenceTrack(missionId: MissionId): CanonicalTelemetryDataset {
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
          const tack1 = smoothStep(t, 15, 22);
          const tack2 = smoothStep(t, 38, 45);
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
          const gybe1 = smoothStep(t, 16, 23);
          const gybe2 = smoothStep(t, 41, 48);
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
      // controlled 94-second reaching figure well inside boundsRadiusM=460 without excessive heel.
      samples = synthesizeHeadingSchedule(
        94,
        spec.startPose.x,
        spec.startPose.z,
        spec.wind,
        vessel,
        (t) => {
          // 0..14s: 0° northbound across start gate (0, 55)
          // 14..42s: bear away smoothly onto port beam/broad reach (310° -> 255°)
          // 42..68s: gentle sweep south-west then south-east (255° -> 145°) staying inside radius
          // 68..94s: round back up onto starboard reach (145° -> 100°)
          const leg1 = smoothStep(t, 12, 26);
          const leg2 = smoothStep(t, 38, 60);
          const leg3 = smoothStep(t, 64, 84);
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
export function createDemoComparisonTrack(seed = 2027): CanonicalTelemetryDataset {
  const waves = createWaveFieldSampler();
  const wind = createWindModel();
  const originGeo = createGeoProjector().localToGeo(
    { x: 500, y: 0, z: 0 },
    {
      originGeo: REFERENCE_ORIGIN,
      cosLat0: Math.cos(REFERENCE_ORIGIN.latDeg * DEG_TO_RAD),
    },
  );
  const phase = normalizeAngle2Pi(seed);
  const tackCenterSec = 13.2; // Tacks 1.7s later than the built-in yacht
  const frames: MutableTelemetryFrame[] = [];

  // Starts 8 m to windward/starboard of the built-in boat for clean visual separation.
  let x = 8;
  let z = 3;

  for (let i = 0; i <= 60 * HZ; i++) {
    const t = i / HZ;
    const tack = smoothStep(t, tackCenterSec - 5.2, tackCenterSec + 5.2);
    const reach = smoothStep(t, 23.5, 32.5);
    const rounding = smoothStep(t, 44.5, 57.5);
    const windAngle = 0.86 * (2 * tack - 1) + (Math.PI / 2 - 0.86) * reach + 1.02 * rounding;
    const headingRad = normalizeAngle2Pi(windAngle);
    const speedLoss = smoothStep(t, 8, 13.5) - smoothStep(t, 13.5, 23);
    const sogMps = 2.82 - 0.88 * speedLoss + 1.42 * smoothStep(t, 23, 41) - 0.72 * rounding;

    const forward = headingToForwardXZ(headingRad);
    const starboard = headingToStarboardXZ(headingRad);
    const vx = sogMps * forward.x;
    const vz = sogMps * forward.z;
    const previous = frames[i - 1];
    let yawRate = 0;
    if (previous) {
      x += (previous.vx + vx) / (2 * HZ);
      z += (previous.vz + vz) / (2 * HZ);
      yawRate = shortestAngleDelta(previous.headingRad, headingRad) * HZ;
    }

    const rudder = Math.atan((0.65 * BOAT_RIG_DIMENSIONS.loaM * yawRate) / sogMps);
    const wave = waves.sample(x, z, t, DEFAULT_SEA_STATE);
    const bowSlope = wave.slopeX * forward.x + wave.slopeZ * forward.z;
    const crossSlope = wave.slopeX * starboard.x + wave.slopeZ * starboard.z;
    const trueWind = {
      trueWindSpeedMps: DEFAULT_WIND_PARAMS.trueWindSpeedMps + 0.28 * Math.sin(0.45 * t + phase),
      trueWindDirRad: normalizeAngle2Pi(0.03 * Math.sin(0.27 * (t - 11.5))),
    };
    const apparent = wind.computeApparentWind(trueWind, { x: vx, y: 0, z: vz }, headingRad);
    const side = Math.sin(apparent.apparentWindAngleRad);
    const rollRad =
      -side * 0.39 * (apparent.apparentWindSpeedMps / 8) ** 2 - Math.abs(side) * 0.4 * crossSlope;

    frames.push(
      createNeutralTelemetryFrame({
        timestampSec: t,
        x,
        y: wave.elevationM,
        z,
        headingRad,
        pitchRad: Math.atan(bowSlope) + 0.012 * Math.sin(1.7 * t + phase),
        rollRad,
        sogMps,
        cogRad: headingRad,
        vx,
        vy: 0,
        vz,
        ...trueWind,
        ...apparent,
        rudderAngleRad: Math.max(-MAX_RUDDER_RAD, Math.min(MAX_RUDDER_RAD, rudder)),
        ...wind.computeAutoSailTrim(apparent.apparentWindAngleRad),
        waveHeightM: wave.elevationM,
      } satisfies CanonicalTelemetryFrame),
    );
  }

  for (let i = 0; i < frames.length; i++) {
    const before = frames[Math.max(0, i - 1)]!;
    const after = frames[Math.min(frames.length - 1, i + 1)]!;
    frames[i]!.vy = (after.y - before.y) / (after.timestampSec - before.timestampSec);
  }

  return {
    meta: {
      id: `demo-rival-${seed}`,
      name: "Rival Yacht — Tactical Line",
      source: "builtin",
      durationSec: 60,
      frameCount: frames.length,
      originGeo,
      seaState: DEFAULT_SEA_STATE,
    },
    seaState: DEFAULT_SEA_STATE,
    fieldProvenance: createDefaultFieldProvenance(),
    frames,
  };
}
