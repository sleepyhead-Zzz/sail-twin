import {
  BOAT_RIG_DIMENSIONS,
  type ControlInputs,
  type CurrentParams,
  type ForceTorqueResult,
  type MutableForceBreakdownSnapshot,
  type MutableVec3,
  type ReefLevel,
  type SailboatPoseSnapshot,
  type SeaStateParams,
  type Vec3,
  type VesselProfile,
  type WindFieldParams,
  type WindParams,
} from "@/contracts";
import { addBuoyancy } from "./buoyancy";
import { createAttitudeConverter, type MutableEulerYXZ } from "./coordinates";
import { evaluateCurrentVector, evaluateWindAt, type MutableWindSample } from "./environment";
import { addKeelResistance } from "./keel";
import { addRudder } from "./rudder";
import { addSails, type MutableSailAerodynamicState } from "./sail";
import { VESSEL_PROFILES } from "./vessels";
import type { WaveFieldSampler } from "./waves";
import type { MutableApparentWindResult, MutableSailTrimResult } from "./wind";

export interface HullState extends SailboatPoseSnapshot {
  readonly timestampSec: number;
  /** World-frame angular velocity in rad/s. */
  readonly angularVelocityWorld: Vec3;
}

export interface HydrodynamicsOptions {
  readonly vessel?: VesselProfile;
  readonly current?: CurrentParams;
  readonly reefLevel?: ReefLevel;
}

export interface MutableForceTorqueResult {
  readonly forceWorld: MutableVec3;
  readonly torqueWorld: MutableVec3;
  submersionRatio: number;
  readonly sailState: MutableSailAerodynamicState;
}

export interface SailboatPhysicsModel {
  computeForces(
    state: HullState,
    wind: WindParams | WindFieldParams,
    seaState: SeaStateParams,
    controls: ControlInputs,
    waves: WaveFieldSampler,
    options?: HydrodynamicsOptions,
  ): ForceTorqueResult;
  /** Allocation-free per-step force solver writing directly into a pre-allocated target. */
  computeForcesInto(
    target: MutableForceTorqueResult,
    state: HullState,
    wind: WindParams | WindFieldParams,
    seaState: SeaStateParams,
    controls: ControlInputs,
    waves: WaveFieldSampler,
    options?: HydrodynamicsOptions,
  ): void;
}

/** Principal moments in kg·m² about the waterline origin (pitch, yaw, roll) for the 11m baseline. */
export const BOAT_INERTIA_DIAGONAL: Vec3 = VESSEL_PROFILES["racer-11m"].inertiaDiagonal;

const DEFAULT_VESSEL = VESSEL_PROFILES["racer-11m"];
const BASE_FORCE_LIMIT_N = 230_000;
const BASE_TORQUE_LIMIT_NM = 450_000;
const attitude = createAttitudeConverter();

const NEUTRAL_HULL_STATE: HullState = {
  x: 0,
  y: 0,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  headingRad: 0,
  pitchRad: 0,
  rollRad: 0,
  timestampSec: 0,
  angularVelocityWorld: { x: 0, y: 0, z: 0 },
};

export function createMutableForceTorqueResult(): MutableForceTorqueResult {
  return {
    forceWorld: { x: 0, y: 0, z: 0 },
    torqueWorld: { x: 0, y: 0, z: 0 },
    submersionRatio: 0,
    sailState: { mainFill: 0, mainLuff: 0, jibFill: 0, jibLuff: 0 },
  };
}

function clampInto(target: MutableVec3, source: Vec3, max: number): void {
  target.x = Math.max(-max, Math.min(max, source.x));
  target.y = Math.max(-max, Math.min(max, source.y));
  target.z = Math.max(-max, Math.min(max, source.z));
}

// One reusable scratch workspace for every load, achieving zero per-step heap allocations.
export class HullLoads {
  state: HullState = NEUTRAL_HULL_STATE;
  vessel: VesselProfile = DEFAULT_VESSEL;
  sinH = 0;
  cosH = 1;
  submersionRatio = 0;
  sailForwardN = 0;
  sailSideN = 0;
  keelLateralN = 0;
  readonly starboard: MutableVec3 = { x: 1, y: 0, z: 0 };
  readonly up: MutableVec3 = { x: 0, y: 1, z: 0 };
  readonly stern: MutableVec3 = { x: 0, y: 0, z: 1 };
  readonly velocity: MutableVec3 = { x: 0, y: 0, z: 0 };
  readonly omega: MutableVec3 = { x: 0, y: 0, z: 0 };
  /** Depth-attenuated world-frame horizontal water velocity (orbital + steady ocean current). */
  readonly waterVelocity: MutableVec3 = { x: 0, y: 0, z: 0 };
  readonly currentVelocity: MutableVec3 = { x: 0, y: 0, z: 0 };
  readonly forceWorld: MutableVec3 = { x: 0, y: 0, z: 0 };
  readonly torqueWorld: MutableVec3 = { x: 0, y: 0, z: 0 };
  readonly sailState: MutableSailAerodynamicState = {
    mainFill: 0,
    mainLuff: 0,
    jibFill: 0,
    jibLuff: 0,
  };
  readonly waveTarget = {
    elevationM: 0,
    slopeX: 0,
    slopeZ: 0,
    orbitalVelocity: { x: 0, y: 0, z: 0 },
    crestFactor: 0,
  };
  readonly windSampleScratch: MutableWindSample = {
    trueWindSpeedMps: 0,
    trueWindDirRad: 0,
  };
  readonly apparentWindScratch: MutableApparentWindResult = {
    apparentWindSpeedMps: 0,
    apparentWindAngleRad: 0,
  };
  readonly autoTrimScratch: MutableSailTrimResult = {
    mainSailAngleRad: 0,
    jibSailAngleRad: 0,
  };
  private readonly armScratch: MutableVec3 = { x: 0, y: 0, z: 0 };
  private readonly eulerScratch: MutableEulerYXZ = { x: 0, y: 0, z: 0, order: "YXZ" };

  constructor(initialState?: HullState, initialVessel?: VesselProfile) {
    if (initialState) this.reset(initialState, initialVessel ?? DEFAULT_VESSEL);
  }

  reset(state: HullState, vessel: VesselProfile, current?: CurrentParams): void {
    this.state = state;
    this.vessel = vessel;
    this.submersionRatio = 0;
    this.sailForwardN = 0;
    this.sailSideN = 0;
    this.keelLateralN = 0;

    // Bound transient inputs before the quadratic and cubic drag laws.
    this.velocity.x = Math.max(-60, Math.min(60, state.vx));
    this.velocity.y = Math.max(-60, Math.min(60, state.vy));
    this.velocity.z = Math.max(-60, Math.min(60, state.vz));
    clampInto(this.omega, state.angularVelocityWorld, 30);

    attitude.toEulerYXZ(state, this.eulerScratch);
    const { x, y, z } = this.eulerScratch;
    const sx = Math.sin(x);
    const cx = Math.cos(x);
    const sy = Math.sin(y);
    const cy = Math.cos(y);
    const sz = Math.sin(z);
    const cz = Math.cos(z);
    this.sinH = -sy;
    this.cosH = cy;

    // Columns of Ry(y) Rx(x) Rz(z).
    this.starboard.x = cy * cz + sy * sx * sz;
    this.starboard.y = cx * sz;
    this.starboard.z = cy * sx * sz - sy * cz;

    this.up.x = sy * sx * cz - cy * sz;
    this.up.y = cx * cz;
    this.up.z = cy * sx * cz + sy * sz;

    this.stern.x = sy * cx;
    this.stern.y = -sx;
    this.stern.z = cy * cx;

    this.waterVelocity.x = 0;
    this.waterVelocity.y = 0;
    this.waterVelocity.z = 0;
    evaluateCurrentVector(current, this.currentVelocity);

    this.forceWorld.x = 0;
    this.forceWorld.y = 0;
    this.forceWorld.z = 0;
    this.torqueWorld.x = 0;
    this.torqueWorld.y = 0;
    this.torqueWorld.z = 0;
    this.sailState.mainFill = 0;
    this.sailState.mainLuff = 0;
    this.sailState.jibFill = 0;
    this.sailState.jibLuff = 0;
  }

  /** Computes a world-frame lever arm into an internal scratch vector (zero alloc). */
  setArm(x: number, y: number, z: number): MutableVec3 {
    const { starboard: a, up: b, stern: c, armScratch: out } = this;
    out.x = a.x * x + b.x * y + c.x * z;
    out.y = a.y * x + b.y * y + c.y * z;
    out.z = a.z * x + b.z * y + c.z * z;
    return out;
  }

  addHorizontal(forward: number, side: number, r: Vec3): void {
    this.addAt(
      side * this.cosH + forward * this.sinH,
      0,
      side * this.sinH - forward * this.cosH,
      r,
    );
  }

  addAt(fx: number, fy: number, fz: number, r: Vec3): void {
    const { forceWorld: f, torqueWorld: t } = this;
    f.x += fx;
    f.y += fy;
    f.z += fz;
    t.x += r.y * fz - r.z * fy;
    t.y += r.z * fx - r.x * fz;
    t.z += r.x * fy - r.y * fx;
  }

  addMoment(axis: Vec3, moment: number): void {
    this.torqueWorld.x += axis.x * moment;
    this.torqueWorld.y += axis.y * moment;
    this.torqueWorld.z += axis.z * moment;
  }
}

/** Gravity is supplied by the rigid-body integrator. */
export function createSailboatPhysicsModel(): SailboatPhysicsModel {
  const loads = new HullLoads();

  function evaluate(
    state: HullState,
    wind: WindParams | WindFieldParams,
    seaState: SeaStateParams,
    controls: ControlInputs,
    waves: WaveFieldSampler,
    options?: HydrodynamicsOptions,
  ): number {
    const vessel = options?.vessel ?? DEFAULT_VESSEL;
    const reefLevel = options?.reefLevel ?? 0;
    loads.reset(state, vessel, options?.current);
    const resolvedWind = evaluateWindAt(
      wind,
      state.timestampSec,
      state.x,
      state.z,
      loads.windSampleScratch,
    );
    addBuoyancy(loads, seaState, waves);
    addKeelResistance(loads);
    addSails(loads, resolvedWind, controls, reefLevel);
    addRudder(loads, controls.rudderAngleRad);

    return Math.max(1, vessel.dimensions.displacementKg / BOAT_RIG_DIMENSIONS.displacementKg);
  }

  return {
    computeForcesInto(target, state, wind, seaState, controls, waves, options) {
      const massScale = evaluate(state, wind, seaState, controls, waves, options);
      clampInto(target.forceWorld, loads.forceWorld, BASE_FORCE_LIMIT_N * massScale);
      clampInto(target.torqueWorld, loads.torqueWorld, BASE_TORQUE_LIMIT_NM * massScale);
      target.submersionRatio = loads.submersionRatio;
      target.sailState.mainFill = loads.sailState.mainFill;
      target.sailState.mainLuff = loads.sailState.mainLuff;
      target.sailState.jibFill = loads.sailState.jibFill;
      target.sailState.jibLuff = loads.sailState.jibLuff;
    },

    computeForces(state, wind, seaState, controls, waves, options) {
      const massScale = evaluate(state, wind, seaState, controls, waves, options);
      const forceWorld = { x: 0, y: 0, z: 0 };
      const torqueWorld = { x: 0, y: 0, z: 0 };
      clampInto(forceWorld, loads.forceWorld, BASE_FORCE_LIMIT_N * massScale);
      clampInto(torqueWorld, loads.torqueWorld, BASE_TORQUE_LIMIT_NM * massScale);
      return {
        forceWorld,
        torqueWorld,
        submersionRatio: loads.submersionRatio,
        sailState: {
          mainFill: loads.sailState.mainFill,
          mainLuff: loads.sailState.mainLuff,
          jibFill: loads.sailState.jibFill,
          jibLuff: loads.sailState.jibLuff,
        },
      };
    },
  };
}

const breakdownLoads = new HullLoads();
const MIN_ACTIVE_FORCE_N = 1;
const MIN_ACTIVE_AWS_MPS = 0.05;

function clampScalar(value: number, limit: number): number {
  const clamped = Math.max(-limit, Math.min(limit, value));
  return clamped === 0 ? 0 : clamped;
}

function zeroBreakdownTarget(target: MutableForceBreakdownSnapshot): void {
  target.sailDriveWorld.x = 0;
  target.sailDriveWorld.y = 0;
  target.sailDriveWorld.z = 0;
  target.sailSideWorld.x = 0;
  target.sailSideWorld.y = 0;
  target.sailSideWorld.z = 0;
  target.keelSideWorld.x = 0;
  target.keelSideWorld.y = 0;
  target.keelSideWorld.z = 0;
  target.apparentWindWorld.x = 0;
  target.apparentWindWorld.y = 0;
  target.apparentWindWorld.z = 0;
  target.active = false;
}

/**
 * Zero-allocation world-space force breakdown using the exact same sail, keel, buoyancy, and wind
 * math as the rigid-body solver. Writes safe zero vectors and `active = false` when calm or airborne.
 */
export function computeForceBreakdownInto(
  target: MutableForceBreakdownSnapshot,
  hull: HullState,
  windField: WindParams | WindFieldParams,
  seaState: SeaStateParams,
  sheets: ControlInputs,
  waves: WaveFieldSampler,
  options?: HydrodynamicsOptions,
): void {
  const vessel = options?.vessel ?? DEFAULT_VESSEL;
  const reefLevel = options?.reefLevel ?? 0;
  breakdownLoads.reset(hull, vessel, options?.current);

  const resolvedWind = evaluateWindAt(
    windField,
    hull.timestampSec,
    hull.x,
    hull.z,
    breakdownLoads.windSampleScratch,
  );
  addBuoyancy(breakdownLoads, seaState, waves);

  if (breakdownLoads.submersionRatio <= 0) {
    zeroBreakdownTarget(target);
    return;
  }

  addKeelResistance(breakdownLoads);
  addSails(breakdownLoads, resolvedWind, sheets, reefLevel);

  const massScale = Math.max(
    1,
    vessel.dimensions.displacementKg / BOAT_RIG_DIMENSIONS.displacementKg,
  );
  const forceLimit = BASE_FORCE_LIMIT_N * massScale;
  const sailDriveN = clampScalar(breakdownLoads.sailForwardN, forceLimit);
  const sailSideN = clampScalar(breakdownLoads.sailSideN, forceLimit);
  const keelSideN = clampScalar(breakdownLoads.keelLateralN, forceLimit);

  // World airflow velocity vector relative to the moving hull: v_wind_flow - v_hull.
  const awFlowX =
    -resolvedWind.trueWindSpeedMps * Math.sin(resolvedWind.trueWindDirRad) -
    breakdownLoads.velocity.x;
  const awFlowZ =
    resolvedWind.trueWindSpeedMps * Math.cos(resolvedWind.trueWindDirRad) -
    breakdownLoads.velocity.z;
  const awsMps = Math.hypot(awFlowX, awFlowZ);

  const hasSignal =
    awsMps >= MIN_ACTIVE_AWS_MPS ||
    Math.abs(sailDriveN) >= MIN_ACTIVE_FORCE_N ||
    Math.abs(sailSideN) >= MIN_ACTIVE_FORCE_N ||
    Math.abs(keelSideN) >= MIN_ACTIVE_FORCE_N;

  if (!hasSignal) {
    zeroBreakdownTarget(target);
    return;
  }

  const { sinH, cosH } = breakdownLoads;
  target.sailDriveWorld.x = clampScalar(sailDriveN * sinH, forceLimit);
  target.sailDriveWorld.y = 0;
  target.sailDriveWorld.z = clampScalar(-sailDriveN * cosH, forceLimit);

  target.sailSideWorld.x = clampScalar(sailSideN * cosH, forceLimit);
  target.sailSideWorld.y = 0;
  target.sailSideWorld.z = clampScalar(sailSideN * sinH, forceLimit);

  target.keelSideWorld.x = clampScalar(keelSideN * cosH, forceLimit);
  target.keelSideWorld.y = 0;
  target.keelSideWorld.z = clampScalar(keelSideN * sinH, forceLimit);

  target.apparentWindWorld.x = awFlowX === 0 ? 0 : awFlowX;
  target.apparentWindWorld.y = 0;
  target.apparentWindWorld.z = awFlowZ === 0 ? 0 : awFlowZ;
  target.active = true;
}
