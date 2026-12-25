import type { ControlInputs, ReefLevel, SailAerodynamicState, WindParams } from "@/contracts";
import { normalizeAnglePi } from "./coordinates";
import type { HullLoads } from "./hydrodynamics";
import { createWindModel } from "./wind";

export interface ReefFactor {
  readonly mainAreaScale: number;
  readonly jibAreaScale: number;
  readonly ceHeightScale: number;
}

export const REEF_FACTORS: Readonly<Record<ReefLevel, ReefFactor>> = {
  0: { mainAreaScale: 1.0, jibAreaScale: 1.0, ceHeightScale: 1.0 },
  1: { mainAreaScale: 0.72, jibAreaScale: 0.85, ceHeightScale: 0.86 },
  2: { mainAreaScale: 0.48, jibAreaScale: 0.65, ceHeightScale: 0.74 },
};

export interface MutableSailAerodynamicState {
  mainFill: number;
  mainLuff: number;
  jibFill: number;
  jibLuff: number;
}

const windModel = createWindModel();
const LUFF_ALPHA_ONSET_RAD = 0.32;
const LUFF_ALPHA_FULL_RAD = 0.08;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function smoothstep01(x: number): number {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Evaluates a single sail's leeward fill in [-1, 1] and luffing intensity in [0, 1]
 * from actual sail chord angle relative to apparent wind (not just AWA).
 */
export function evaluateSingleSailAero(
  apparentWindAngleRad: number,
  apparentWindSpeedMps: number,
  sailAngleRad: number,
  noGoRad = 0.56,
): { readonly fill: number; readonly luff: number } {
  const windPressure = 1 - Math.exp(-Math.max(0, apparentWindSpeedMps) / 3);
  if (windPressure === 0) return { fill: 0, luff: 0 };

  const chord = clamp(sailAngleRad, -Math.PI / 2, Math.PI / 2);
  const alpha = normalizeAnglePi(apparentWindAngleRad + chord);
  const absAlpha = Math.abs(alpha);
  const inWindZone = smoothstep01((Math.abs(apparentWindAngleRad) - noGoRad) / 0.14);

  const alphaLuff = smoothstep01(
    (LUFF_ALPHA_ONSET_RAD - absAlpha) / (LUFF_ALPHA_ONSET_RAD - LUFF_ALPHA_FULL_RAD),
  );
  const luff = windPressure * Math.max(alphaLuff, 1 - inWindZone);

  const sinAlpha = Math.sin(absAlpha);
  const alphaFill = Math.min(
    1,
    0.35 * (1 - Math.exp(-absAlpha / 0.18)) + 0.65 * Math.pow(Math.max(0, sinAlpha), 0.75),
  );
  const fill = -Math.sign(alpha) * windPressure * inWindZone * alphaFill * (1 - 0.85 * alphaLuff);
  return { fill, luff };
}

/** Computes independent main and jib fill/luff state into a reusable target (zero alloc). */
export function computeRigSailState(
  apparentWindAngleRad: number,
  apparentWindSpeedMps: number,
  mainSailAngleRad: number,
  jibSailAngleRad: number,
  noGoRad = 0.56,
  out: MutableSailAerodynamicState = { mainFill: 0, mainLuff: 0, jibFill: 0, jibLuff: 0 },
): SailAerodynamicState {
  const windPressure = 1 - Math.exp(-Math.max(0, apparentWindSpeedMps) / 3);
  if (windPressure === 0) {
    out.mainFill = 0;
    out.mainLuff = 0;
    out.jibFill = 0;
    out.jibLuff = 0;
    return out;
  }

  const inWindZone = smoothstep01((Math.abs(apparentWindAngleRad) - noGoRad) / 0.14);
  const noGoLuff = 1 - inWindZone;

  const mainChord = clamp(mainSailAngleRad, -Math.PI / 2, Math.PI / 2);
  const mainAlpha = normalizeAnglePi(apparentWindAngleRad + mainChord);
  const mainAbs = Math.abs(mainAlpha);
  const mainAlphaLuff = smoothstep01(
    (LUFF_ALPHA_ONSET_RAD - mainAbs) / (LUFF_ALPHA_ONSET_RAD - LUFF_ALPHA_FULL_RAD),
  );
  out.mainLuff = windPressure * Math.max(mainAlphaLuff, noGoLuff);
  const mainFillMag = Math.min(
    1,
    0.35 * (1 - Math.exp(-mainAbs / 0.18)) + 0.65 * Math.pow(Math.max(0, Math.sin(mainAbs)), 0.75),
  );
  out.mainFill =
    -Math.sign(mainAlpha) * windPressure * inWindZone * mainFillMag * (1 - 0.85 * mainAlphaLuff);

  const jibChord = clamp(jibSailAngleRad, -Math.PI / 2, Math.PI / 2);
  const jibAlpha = normalizeAnglePi(apparentWindAngleRad + jibChord);
  const jibAbs = Math.abs(jibAlpha);
  const jibAlphaLuff = smoothstep01(
    (LUFF_ALPHA_ONSET_RAD - jibAbs) / (LUFF_ALPHA_ONSET_RAD - LUFF_ALPHA_FULL_RAD),
  );
  out.jibLuff = windPressure * Math.max(jibAlphaLuff, noGoLuff);
  const jibFillMag = Math.min(
    1,
    0.35 * (1 - Math.exp(-jibAbs / 0.18)) + 0.65 * Math.pow(Math.max(0, Math.sin(jibAbs)), 0.75),
  );
  out.jibFill =
    -Math.sign(jibAlpha) * windPressure * inWindZone * jibFillMag * (1 - 0.85 * jibAlphaLuff);

  return out;
}

function applySailSheet(
  loads: HullLoads,
  angle: number,
  area: number,
  z: number,
  ceHeight: number,
  awa: number,
  pressure: number,
  filled: number,
  across: number,
  along: number,
): void {
  if (area <= 0) return;
  // The chord points aft, so a leeward (negative) sheet reduces positive AWA.
  const chord = clamp(angle, -Math.PI / 2, Math.PI / 2);
  const alpha = awa + chord;
  const sinA = Math.sin(alpha);
  const cosA = Math.cos(alpha);
  const load = pressure * area;
  // With the wind abaft the beam the separated-flow force acts normal to
  // the chord. Extra circulation lift builds only with wind ahead of it.
  const lift = load * filled * (1.05 + 1.25 * Math.max(0, along)) * sinA * cosA;
  const drag = load * (0.045 + filled * 1.05 * sinA * sinA);
  const forward = lift * across - drag * along;
  const side = -lift * along - drag * across;
  loads.sailForwardN += forward;
  loads.sailSideN += side;
  loads.addHorizontal(forward, side, loads.setArm(0, ceHeight, z));
}

export function addSails(
  loads: HullLoads,
  wind: WindParams,
  controls: ControlInputs,
  reefLevel: ReefLevel = 0,
): void {
  const { state: s, vessel, apparentWindScratch, autoTrimScratch, sailState } = loads;
  windModel.computeApparentWind(wind, loads.velocity, s.headingRad, apparentWindScratch);
  const speed = apparentWindScratch.apparentWindSpeedMps;
  const awa = apparentWindScratch.apparentWindAngleRad;

  let mainAngleRad: number;
  let jibAngleRad: number;
  if (controls.autoTrim) {
    windModel.computeAutoSailTrim(awa, autoTrimScratch);
    mainAngleRad = autoTrimScratch.mainSailAngleRad;
    jibAngleRad = autoTrimScratch.jibSailAngleRad;
  } else {
    mainAngleRad = controls.mainSailAngleRad;
    jibAngleRad = controls.jibSailAngleRad;
  }

  computeRigSailState(awa, speed, mainAngleRad, jibAngleRad, vessel.noGoRad, sailState);

  const reef = REEF_FACTORS[reefLevel];
  const cosRoll = Math.cos(s.rollRad);
  const heelProjection = cosRoll * cosRoll;
  const clampedSpeed = Math.min(speed, 45);
  const pressure = 0.5 * 1.225 * clampedSpeed * clampedSpeed * heelProjection;
  const filled = smoothstep01((Math.abs(awa) - vessel.noGoRad) / 0.14);
  const across = Math.sin(awa);
  const along = Math.cos(awa);
  const ceHeight = vessel.sailCeHeightM * reef.ceHeightScale;

  // Separate centers of effort let main and jib trim shift the helm balance.
  applySailSheet(
    loads,
    mainAngleRad,
    vessel.mainSailAreaM2 * reef.mainAreaScale,
    vessel.mainCeZM,
    ceHeight,
    awa,
    pressure,
    filled,
    across,
    along,
  );
  applySailSheet(
    loads,
    jibAngleRad,
    vessel.jibSailAreaM2 * reef.jibAreaScale,
    vessel.jibCeZM,
    ceHeight,
    awa,
    pressure,
    filled,
    across,
    along,
  );
}
