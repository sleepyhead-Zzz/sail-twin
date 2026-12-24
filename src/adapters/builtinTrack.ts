import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_SEA_STATE,
  DEFAULT_WIND_PARAMS,
  DEG_TO_RAD,
  MAX_RUDDER_RAD,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type CanonicalTelemetryFrame,
  type MutableTelemetryFrame,
  type TrackGenerator,
} from "@/contracts";
import {
  createGeoProjector,
  createWaveFieldSampler,
  createWindModel,
  headingToForwardXZ,
  headingToStarboardXZ,
  normalizeAngle2Pi,
  shortestAngleDelta,
} from "@/domain";

export type { TrackGenerator } from "@/contracts";

const HZ = 20;
const DURATION_SEC = 60;
const TACK_CENTER_SEC = 11.5;

function smoothStep(t: number, start: number, end: number): number {
  const u = Math.min(1, Math.max(0, (t - start) / (end - start)));
  return u * u * (3 - 2 * u);
}

function sailingLeg(t: number) {
  // Cross the wind, settle on a beam reach, then bear away to a broad reach.
  const tack = smoothStep(t, TACK_CENTER_SEC - 5.5, TACK_CENTER_SEC + 5.5);
  const reach = smoothStep(t, 22, 31);
  const rounding = smoothStep(t, 43, 56);
  const windAngle = 0.82 * (2 * tack - 1) + (Math.PI / 2 - 0.82) * reach + 1.08 * rounding;
  const speedLoss = smoothStep(t, 6, 12) - smoothStep(t, 12, 22);
  const sogMps = 2.9 - 0.95 * speedLoss + 1.25 * smoothStep(t, 22, 39) - 0.8 * rounding;
  return { headingRad: normalizeAngle2Pi(windAngle), sogMps };
}

export function createBuiltinTrackGenerator(): TrackGenerator {
  const waves = createWaveFieldSampler();
  const wind = createWindModel();
  // Start 500 m east of the chart reference. All fixes are recoverable from this anchor and XZ.
  const reference = { latDeg: 36.05, lonDeg: 120.4 };
  const originGeo = createGeoProjector().localToGeo(
    { x: 500, y: 0, z: 0 },
    {
      originGeo: reference,
      cosLat0: Math.cos(reference.latDeg * DEG_TO_RAD),
    },
  );
  return {
    generate(seed = 2026) {
      const frames: MutableTelemetryFrame[] = [];
      const phase = normalizeAngle2Pi(seed);
      let x = 0,
        z = 0;
      for (let i = 0; i <= DURATION_SEC * HZ; i++) {
        const t = i / HZ;
        const { headingRad, sogMps } = sailingLeg(t);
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
          trueWindSpeedMps:
            DEFAULT_WIND_PARAMS.trueWindSpeedMps + 0.28 * Math.sin(0.45 * t + phase),
          // Both bearings pass due north on the same frame, synchronizing zero trim and heel.
          trueWindDirRad: normalizeAngle2Pi(0.03 * Math.sin(0.27 * (t - TACK_CENTER_SEC))),
        };
        const apparent = wind.computeApparentWind(trueWind, { x: vx, y: 0, z: vz }, headingRad);
        const side = Math.sin(apparent.apparentWindAngleRad);
        // Fade the wave contribution with sail loading so heel changes side at the tack.
        const rollRad =
          -side * 0.39 * (apparent.apparentWindSpeedMps / 8) ** 2 -
          Math.abs(side) * 0.4 * crossSlope;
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
      // Differentiate the sampled heave along the path, one-sided at the endpoints.
      for (let i = 0; i < frames.length; i++) {
        const before = frames[Math.max(0, i - 1)]!;
        const after = frames[Math.min(frames.length - 1, i + 1)]!;
        frames[i]!.vy = (after.y - before.y) / (after.timestampSec - before.timestampSec);
      }
      return {
        meta: {
          id: `builtin-${seed}`,
          name: "Tack, beam reach and mark rounding",
          source: "builtin",
          durationSec: DURATION_SEC,
          frameCount: frames.length,
          originGeo,
        },
        frames,
        fieldProvenance: createDefaultFieldProvenance(),
      };
    },
  };
}
