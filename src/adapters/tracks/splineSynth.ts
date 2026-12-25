import {
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_PARAMS,
  DEG_TO_RAD,
  MAX_RUDDER_RAD,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type GeoCoord,
  type MutableTelemetryFrame,
  type SeaStateParams,
  type TelemetryDataset,
  type Vec2,
  type VesselProfile,
  type WindParams,
} from "@/contracts";
import {
  clamp,
  createGeoProjector,
  createWaveFieldSampler,
  createWindModel,
  headingToForwardXZ,
  headingToStarboardXZ,
  normalizeAngle2Pi,
  samplePolarSpeedMps,
  shortestAngleDelta,
} from "@/domain";
import {
  HEEL_PER_WAVE_SLOPE,
  HEEL_PER_WIND_PRESSURE_RAD,
  MIN_STEERAGE_MPS,
  MIN_TRACK_DISPLACEMENT_MPS,
  REFERENCE_WIND_MPS,
  RUDDER_PER_YAW_M,
} from "../frameSynthesizer";

export const TRACK_HZ = 20;
const DT = 1 / TRACK_HZ;
const MAX_COACH_HEEL_RAD = 28 * DEG_TO_RAD;
const TACK_WIND_PHASE_CENTER_SEC = 11.5;

export const REFERENCE_ORIGIN: GeoCoord = { latDeg: 36.05, lonDeg: 120.4 };

export interface RawPoseSample {
  readonly t: number;
  readonly x: number;
  readonly z: number;
  readonly headingRad: number;
  readonly sogMps: number;
}

export interface WaypointNode extends Vec2 {
  /** Optional cap on speed (m/s) approaching this waypoint (e.g. slow harbor turns). */
  readonly maxSpeedMps?: number;
}

/** Differentiates vertical heave velocity `vy` along a frame sequence (one-sided at endpoints). */
function populateHeaveVelocity(frames: MutableTelemetryFrame[]): void {
  for (let i = 0; i < frames.length; i++) {
    const before = frames[Math.max(0, i - 1)]!;
    const after = frames[Math.min(frames.length - 1, i + 1)]!;
    const dt = after.timestampSec - before.timestampSec;
    frames[i]!.vy = dt > 0 ? (after.y - before.y) / dt : 0;
  }
}

/** Returns the standard chart origin 500 m east of `REFERENCE_ORIGIN` used by built-in regatta tracks. */
export function computeRegattaOriginGeo(): GeoCoord {
  return createGeoProjector().localToGeo(
    { x: 500, y: 0, z: 0 },
    {
      originGeo: REFERENCE_ORIGIN,
      cosLat0: Math.cos(REFERENCE_ORIGIN.latDeg * DEG_TO_RAD),
    },
  );
}

export interface RegattaTrackOptions {
  readonly id: string;
  readonly name: string;
  readonly seed: number;
  readonly durationSec?: number;
  readonly startX?: number;
  readonly startZ?: number;
  readonly seaState?: SeaStateParams;
  readonly includeSeaStateInMeta?: boolean;
  readonly evaluateLeg: (t: number) => { readonly headingRad: number; readonly sogMps: number };
}

/**
 * Shared 20 Hz regatta track synthesizer backing both `createBuiltinTrackGenerator` and
 * `createDemoComparisonTrack` so both tracks share identical wave, wind, heel, and rudder physics.
 */
export function synthesizeRegattaTrack(options: RegattaTrackOptions): TelemetryDataset {
  const durationSec = options.durationSec ?? 60;
  const seaState = options.seaState ?? DEFAULT_SEA_STATE;
  const waves = createWaveFieldSampler();
  const wind = createWindModel();
  const originGeo = computeRegattaOriginGeo();
  const phase = normalizeAngle2Pi(options.seed);
  const frames: MutableTelemetryFrame[] = [];

  let x = options.startX ?? 0;
  let z = options.startZ ?? 0;

  for (let i = 0; i <= durationSec * TRACK_HZ; i++) {
    const t = i / TRACK_HZ;
    const { headingRad, sogMps } = options.evaluateLeg(t);
    const forward = headingToForwardXZ(headingRad);
    const starboard = headingToStarboardXZ(headingRad);
    const vx = sogMps * forward.x;
    const vz = sogMps * forward.z;
    const previous = frames[i - 1];
    let yawRate = 0;
    if (previous) {
      x += (previous.vx + vx) / (2 * TRACK_HZ);
      z += (previous.vz + vz) / (2 * TRACK_HZ);
      yawRate = shortestAngleDelta(previous.headingRad, headingRad) * TRACK_HZ;
    }

    const rudder = Math.atan((RUDDER_PER_YAW_M * yawRate) / sogMps);
    const wave = waves.sample(x, z, t, seaState);
    const bowSlope = wave.slopeX * forward.x + wave.slopeZ * forward.z;
    const crossSlope = wave.slopeX * starboard.x + wave.slopeZ * starboard.z;
    const trueWind = {
      trueWindSpeedMps: DEFAULT_WIND_PARAMS.trueWindSpeedMps + 0.28 * Math.sin(0.45 * t + phase),
      // Both bearings pass due north on the same frame, synchronizing zero trim and heel.
      trueWindDirRad: normalizeAngle2Pi(0.03 * Math.sin(0.27 * (t - TACK_WIND_PHASE_CENTER_SEC))),
    };
    const apparent = wind.computeApparentWind(trueWind, { x: vx, y: 0, z: vz }, headingRad);
    const side = Math.sin(apparent.apparentWindAngleRad);
    // Fade the wave contribution with sail loading so heel changes side at the tack.
    const rollRad =
      -side *
        HEEL_PER_WIND_PRESSURE_RAD *
        (apparent.apparentWindSpeedMps / REFERENCE_WIND_MPS) ** 2 -
      Math.abs(side) * HEEL_PER_WAVE_SLOPE * crossSlope;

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
        rudderAngleRad: clamp(rudder, -MAX_RUDDER_RAD, MAX_RUDDER_RAD),
        ...wind.computeAutoSailTrim(apparent.apparentWindAngleRad),
        waveHeightM: wave.elevationM,
      } satisfies CanonicalTelemetryFrame),
    );
  }

  populateHeaveVelocity(frames);

  return {
    meta: {
      id: options.id,
      name: options.name,
      source: "builtin",
      durationSec,
      frameCount: frames.length,
      originGeo,
      ...(options.includeSeaStateInMeta ? { seaState } : {}),
    },
    frames,
    fieldProvenance: createDefaultFieldProvenance(),
  };
}

/**
 * Converts a sequence of 20 Hz planar poses into a full canonical SI `TelemetryDataset`
 * with exact Gerstner wave elevation/slopes, apparent wind, sail trim, heel, and rudder angle.
 */
export function buildCanonicalTrack(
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
): TelemetryDataset {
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
    const sogMps = actualSpeed > MIN_TRACK_DISPLACEMENT_MPS ? actualSpeed : cur.sogMps;
    const cogRad =
      actualSpeed > MIN_TRACK_DISPLACEMENT_MPS
        ? normalizeAngle2Pi(Math.atan2(vx, 0 - vz))
        : cur.headingRad;

    const yawRate = spanT > 0 ? shortestAngleDelta(prev.headingRad, next.headingRad) / spanT : 0;
    const rudderAngleRad = clamp(
      Math.atan((RUDDER_PER_YAW_M * yawRate) / Math.max(sogMps, MIN_STEERAGE_MPS)),
      -MAX_RUDDER_RAD,
      MAX_RUDDER_RAD,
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
      -side * 0.36 * Math.min(1.3, (apparent.apparentWindSpeedMps / REFERENCE_WIND_MPS) ** 2) -
      Math.abs(side) * 0.32 * crossSlope;
    const rollRad = clamp(rawRoll, -maxHeel, maxHeel);
    const pitchRad = clamp(Math.atan(bowSlope), -Math.PI / 4, Math.PI / 4);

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

  populateHeaveVelocity(frames);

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
    fieldProvenance: createDefaultFieldProvenance("derived"),
    frames,
  };
}

/**
 * Samples a smooth Catmull-Rom curve through waypoints at uniform arc-length, then marches
 * along it at 20 Hz paced by the vessel's polar speed for the local true wind angle.
 */
export function synthesizeWaypointCourse(
  waypoints: readonly WaypointNode[],
  wind: WindParams,
  vessel: VesselProfile,
  polarPaceFactor: number,
  minSpeedMps = 1.6,
): RawPoseSample[] {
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

  const arc: number[] = [0];
  for (let i = 1; i < dense.length; i++) {
    const prev = dense[i - 1]!;
    const cur = dense[i]!;
    arc.push(arc[i - 1]! + Math.hypot(cur.x - prev.x, cur.z - prev.z));
  }
  const totalLength = arc[arc.length - 1]!;

  function sampleAtArc(dist: number): { x: number; z: number; headingRad: number; capMps: number } {
    const clamped = clamp(dist, 0, totalLength);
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
    const headingRad = normalizeAngle2Pi(Math.atan2(lookB.x - lookA.x, 0 - (lookB.z - lookA.z)));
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

export function synthesizeHeadingSchedule(
  durationSec: number,
  startX: number,
  startZ: number,
  wind: WindParams,
  vessel: VesselProfile,
  evalStep: (t: number) => { readonly headingRad: number; readonly paceFactor: number },
): RawPoseSample[] {
  const count = Math.round(durationSec * TRACK_HZ);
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
