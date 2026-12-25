import { describe, expect, it, vi } from "vitest";
import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_CONTROL_INPUTS,
  DEFAULT_SEA_STATE,
  DEG_TO_RAD,
  GRAVITY_MPS2,
  MAX_RUDDER_RAD,
  createEmptyForceBreakdown,
  type CurrentParams,
  type ReefLevel,
  type Vec3,
  type VesselProfile,
} from "@/contracts";
import {
  BOAT_INERTIA_DIAGONAL,
  VESSEL_PROFILE_IDS,
  computeForceBreakdownInto,
  createMutableForceTorqueResult,
  createSailboatPhysicsModel,
  createWaveFieldSampler,
  createWindModel,
  evaluateGzCurve,
  getVesselProfile,
  normalizeAngle2Pi,
  shortestAngleDelta,
  type HullState,
  type HydrodynamicsOptions,
} from "../index";

const dt = 1 / 60;
const mass = BOAT_RIG_DIMENSIONS.displacementKg;
const calm = { trueWindSpeedMps: 0, trueWindDirRad: 0 };
const flat = { ...DEFAULT_SEA_STATE, waveHeightM: 0 };
const controls = DEFAULT_CONTROL_INPUTS;
const waves = createWaveFieldSampler();
const windModel = createWindModel();
const rest: HullState = {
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

// Independent sequential rotations for I_world = R I_body Rᵀ and station probes.
function rotate(s: HullState, v: Vec3): Vec3 {
  const x = v.x * Math.cos(s.rollRad) + v.y * Math.sin(s.rollRad);
  const y = v.y * Math.cos(s.rollRad) - v.x * Math.sin(s.rollRad);
  const z = v.z * Math.cos(s.pitchRad) + y * Math.sin(s.pitchRad);
  return {
    x: x * Math.cos(s.headingRad) - z * Math.sin(s.headingRad),
    y: y * Math.cos(s.pitchRad) - v.z * Math.sin(s.pitchRad),
    z: z * Math.cos(s.headingRad) + x * Math.sin(s.headingRad),
  };
}

function angularVelocity(s: HullState, momentum: Vec3, inertia = BOAT_INERTIA_DIAGONAL): Vec3 {
  const omega = { x: 0, y: 0, z: 0 };
  for (const axis of ["x", "y", "z"] as const) {
    const b = rotate(s, { x: 0, y: 0, z: 0, [axis]: 1 });
    const rate = (b.x * momentum.x + b.y * momentum.y + b.z * momentum.z) / inertia[axis];
    omega.x += b.x * rate;
    omega.y += b.y * rate;
    omega.z += b.z * rate;
  }
  return omega;
}

// Semi-implicit 6DOF step. Integrate world angular momentum, then resolve ω
// along the intrinsic Y, rotated X and twice-rotated Z Euler axes.
function simulate(
  initial: HullState,
  steps: number,
  wind = calm,
  sea = flat,
  input = controls,
  options?: HydrodynamicsOptions,
) {
  const model = createSailboatPhysicsModel();
  const vessel = options?.vessel ?? getVesselProfile("racer-11m");
  const hullMass = vessel.dimensions.displacementKg;
  const inertia = vessel.inertiaDiagonal;
  const momentum = { x: 0, y: 0, z: 0 };
  let s = initial;
  let peakRoll = 0;
  for (let i = 0; i < steps; i++) {
    const { forceWorld: f, torqueWorld: t } = model.computeForces(
      s,
      wind,
      sea,
      input,
      waves,
      options,
    );
    const vx = s.vx + (dt * f.x) / hullMass;
    const vy = s.vy + dt * (f.y / hullMass - GRAVITY_MPS2);
    const vz = s.vz + (dt * f.z) / hullMass;
    momentum.x += dt * t.x;
    momentum.y += dt * t.y;
    momentum.z += dt * t.z;
    const w = angularVelocity(s, momentum, inertia);
    const c = Math.cos(s.headingRad),
      h = Math.sin(s.headingRad);
    const dz = (c * w.z - h * w.x) / Math.cos(s.pitchRad);
    const next = {
      ...s,
      vx,
      vy,
      vz,
      x: s.x + dt * vx,
      y: s.y + dt * vy,
      z: s.z + dt * vz,
      headingRad: normalizeAngle2Pi(s.headingRad - dt * (w.y + dz * Math.sin(s.pitchRad))),
      pitchRad: s.pitchRad + dt * (c * w.x + h * w.z),
      rollRad: s.rollRad - dt * dz,
      timestampSec: (i + 1) * dt,
    };
    s = { ...next, angularVelocityWorld: angularVelocity(next, momentum, inertia) };
    const { angularVelocityWorld, ...pose } = s;
    expect(
      [...Object.values(pose), ...Object.values(angularVelocityWorld)].every(Number.isFinite),
    ).toBe(true);
    expect(Math.hypot(vx, vy, vz)).toBeLessThan(12);
    expect(Math.abs(s.pitchRad)).toBeLessThan(Math.PI / 3);
    expect(Math.abs(s.rollRad)).toBeLessThan(Math.PI / 2);
    peakRoll = Math.max(peakRoll, Math.abs(s.rollRad));
  }
  return { state: s, peakRoll };
}

describe("world-frame sailboat loads", () => {
  it("balances gravity at the waterline and recovers from displaced heave, pitch and roll", () => {
    const model = createSailboatPhysicsModel();
    const equilibrium = model.computeForces(rest, calm, flat, controls, waves);
    expect(equilibrium.forceWorld.y).toBeCloseTo(mass * GRAVITY_MPS2, 6);
    const { state } = simulate({ ...rest, y: 0.75, rollRad: -0.28, pitchRad: 0.14 }, 600);
    expect(Math.abs(state.y)).toBeLessThan(0.1);
    expect(Math.abs(state.rollRad)).toBeLessThan(0.05);
    expect(Math.abs(state.pitchRad)).toBeLessThan(0.05);
    expect(model.computeForces(state, calm, flat, controls, waves).forceWorld.y).toBeCloseTo(
      mass * GRAVITY_MPS2,
      -1,
    );
  });

  it.each([-1, 1])("resists pure beam drift %i with the keel, not just the rudder", (side) => {
    const s = { ...rest, vx: side * 2 };
    const { forceWorld } = createSailboatPhysicsModel().computeForces(
      s,
      calm,
      flat,
      controls,
      waves,
    );
    // Rudder and sails together contribute under 5 kN at this speed.
    expect(side * forceWorld.x).toBeLessThan(-50_000);
  });

  it("samples all eight rotated stations at the hull time and world position", () => {
    const s = {
      ...rest,
      x: 43,
      z: -89,
      headingRad: 1.8,
      pitchRad: 0.3,
      rollRad: -0.6,
      timestampSec: 24,
    };
    const points: number[][] = [];
    createSailboatPhysicsModel().computeForces(s, calm, DEFAULT_SEA_STATE, controls, {
      sample(x, z, time, sea) {
        points.push([x, z, time]);
        return waves.sample(x, z, time, sea);
      },
    });
    expect(points).toHaveLength(8);
    BOAT_RIG_DIMENSIONS.buoyancyStations.forEach((station, i) => {
      const r = rotate(s, station);
      expect(points[i]).toEqual([expect.closeTo(s.x + r.x, 10), expect.closeTo(s.z + r.z, 10), 24]);
    });
  });

  it.each([-1, 1])("auto-trims, drives and heels to leeward on tack %i", (side) => {
    const wind = { trueWindSpeedMps: 10, trueWindDirRad: normalizeAngle2Pi((side * Math.PI) / 2) };
    const { state: s } = simulate(rest, 900, wind);
    const { apparentWindAngleRad: awa } = windModel.computeApparentWind(
      wind,
      { x: s.vx, y: s.vy, z: s.vz },
      s.headingRad,
    );
    const trim = windModel.computeAutoSailTrim(awa);
    expect(side * awa).toBeGreaterThan(0);
    expect(side * trim.mainSailAngleRad).toBeLessThan(0);
    expect(side * trim.jibSailAngleRad).toBeLessThan(0);
    expect(side * s.rollRad).toBeLessThan(-0.02);
    expect(s.vx * Math.sin(s.headingRad) - s.vz * Math.cos(s.headingRad)).toBeGreaterThan(1);
  });

  it.each([-1, 1])(
    "drives and heels to leeward from close reach to broad reach on tack %i",
    (side) => {
      const model = createSailboatPhysicsModel();
      for (const angle of [0.72, 1.2, 1.6, 2.2, 2.4, 2.6, 2.8, 3]) {
        const wind = { trueWindSpeedMps: 10, trueWindDirRad: normalizeAngle2Pi(side * angle) };
        const { torqueWorld, forceWorld } = model.computeForces(rest, wind, flat, controls, waves);
        expect(forceWorld.z).toBeLessThan(0);
        expect(side * forceWorld.x).toBeLessThan(0);
        expect(side * torqueWorld.z).toBeGreaterThan(0);
      }
    },
  );

  it("changes drive with manual chord incidence and respects both sheet limits", () => {
    const model = createSailboatPhysicsModel();
    const wind = { trueWindSpeedMps: 10, trueWindDirRad: 1.2 };
    function manual(mainSailAngleRad: number, jibSailAngleRad: number) {
      return model.computeForces(
        rest,
        wind,
        flat,
        { ...controls, autoTrim: false, mainSailAngleRad, jibSailAngleRad },
        waves,
      );
    }
    const feathered = manual(-1.2, -1.2).forceWorld.z;
    expect(feathered).toBeGreaterThan(0);
    expect(manual(-0.5, -1.2).forceWorld.z).toBeLessThan(0);
    expect(manual(-1.2, -0.5).forceWorld.z).toBeLessThan(0);
    expect(manual(3, -3)).toStrictEqual(manual(Math.PI / 2, -Math.PI / 2));
  });

  it("keeps saturated forces and moments finite even at extreme transient speeds", () => {
    const s = {
      ...rest,
      vx: 1e150,
      vy: -1e150,
      vz: -1e150,
      angularVelocityWorld: { x: 100, y: 100, z: 100 },
    };
    const { forceWorld, torqueWorld } = createSailboatPhysicsModel().computeForces(
      s,
      calm,
      flat,
      controls,
      waves,
    );
    expect(Math.hypot(forceWorld.x, forceWorld.y, forceWorld.z)).toBeLessThan(5e5);
    expect(Math.hypot(torqueWorld.x, torqueWorld.y, torqueWorld.z)).toBeLessThan(1e6);
  });

  it("produces no forward thrust inside the no-go zone, even sheeted manually", () => {
    const model = createSailboatPhysicsModel();
    const headingRad = 1.23;
    for (const angle of [-0.54, -0.43, -0.2, 0, 0.2, 0.43, 0.54]) {
      const wind = { trueWindSpeedMps: 12, trueWindDirRad: headingRad + angle };
      for (const input of [
        controls,
        { ...controls, autoTrim: false, mainSailAngleRad: 1, jibSailAngleRad: -0.5 },
      ]) {
        const { forceWorld: f } = model.computeForces(
          { ...rest, headingRad },
          wind,
          flat,
          input,
          waves,
        );
        expect(f.x * Math.sin(headingRad) - f.z * Math.cos(headingRad)).toBeLessThanOrEqual(0);
      }
    }
    const { state } = simulate(rest, 300, { trueWindSpeedMps: 12, trueWindDirRad: 0 });
    expect(-state.vz).toBeLessThanOrEqual(0);
    const closeHauled = { trueWindSpeedMps: 12, trueWindDirRad: 0.6 };
    expect(model.computeForces(rest, closeHauled, flat, controls, waves).forceWorld.z).toBeLessThan(
      0,
    );
  });

  it.each([-1, 1])("turns with rudder %i and saturates at the physical stop", (side) => {
    const s = { ...rest, headingRad: Math.PI / 2, vx: 3 };
    const model = createSailboatPhysicsModel();
    const input = { ...controls, rudderAngleRad: side * MAX_RUDDER_RAD };
    const loads = model.computeForces(s, calm, flat, input, waves);
    expect(side * loads.torqueWorld.y).toBeLessThan(0);
    expect(
      model.computeForces(s, calm, flat, { ...input, rudderAngleRad: side * 2 }, waves),
    ).toStrictEqual(loads);
    const { state } = simulate(s, 180, calm, flat, input);
    expect(side * shortestAngleDelta(s.headingRad, state.headingRad)).toBeGreaterThan(0.05);
  });

  it("keeps a moving hull bounded for 3600 steps at a distant origin", () => {
    const { state } = simulate(
      { ...rest, x: 1e5, z: 1e5 },
      3600,
      { trueWindSpeedMps: 9, trueWindDirRad: 1.6 },
      DEFAULT_SEA_STATE,
    );
    expect(Math.hypot(state.x - 1e5, state.z - 1e5)).toBeGreaterThan(30);
  });

  it("heels without capsizing for 3600 steps in heavy beam wind and seas", () => {
    const wind = { trueWindSpeedMps: 22, trueWindDirRad: Math.PI / 2 };
    const { peakRoll } = simulate(rest, 3600, wind, { ...DEFAULT_SEA_STATE, waveHeightM: 3.5 });
    expect(peakRoll).toBeGreaterThan(Math.PI / 12);
    expect(peakRoll).toBeLessThan((2 * Math.PI) / 9);
  });

  it("surfs downhill on a following wave face and resists climbing a head-sea slope", () => {
    const model = createSailboatPhysicsModel();
    const sea = { waveHeightM: 2.0, wavePeriodSec: 6.0, waveDirRad: 0 };
    // Boat faces north (-Z). Positive slopeZ means water rises toward stern (+Z) and drops toward bow (-Z) -> surfing downhill.
    const downhillWave = {
      sample: () => ({
        elevationM: 0,
        slopeX: 0,
        slopeZ: 0.15,
        normal: { x: 0, y: 1 / Math.hypot(1, 0.15), z: -0.15 / Math.hypot(1, 0.15) },
        orbitalVelocity: { x: 0, y: 0, z: 0 },
        crestFactor: 0,
      }),
    };
    const uphillWave = {
      sample: () => ({
        elevationM: 0,
        slopeX: 0,
        slopeZ: -0.15,
        normal: { x: 0, y: 1 / Math.hypot(1, 0.15), z: 0.15 / Math.hypot(1, 0.15) },
        orbitalVelocity: { x: 0, y: 0, z: 0 },
        crestFactor: 0,
      }),
    };
    const surfLoad = model.computeForces(rest, calm, sea, controls, downhillWave);
    const headLoad = model.computeForces(rest, calm, sea, controls, uphillWave);
    // Forward is -Z, so surfing forward produces forceWorld.z < 0 and climbing produces forceWorld.z > 0.
    expect(surfLoad.forceWorld.z).toBeLessThan(-1000);
    expect(headLoad.forceWorld.z).toBeGreaterThan(1000);
  });

  it("couples vertical and horizontal orbital velocities into buoyancy, keel drag and head/following speed", () => {
    const model = createSailboatPhysicsModel();
    const sea = { waveHeightM: 2.0, wavePeriodSec: 6.0, waveDirRad: 0 };
    const movingNorth: HullState = { ...rest, vz: -3 };
    const flatLoad = model.computeForces(movingNorth, calm, flat, controls, waves);

    // Rising water (orbitalVelocity.y > 0) increases upward buoyancy damping lift.
    const risingWater = {
      sample: () => ({
        elevationM: 0,
        slopeX: 0,
        slopeZ: 0,
        normal: { x: 0, y: 1, z: 0 },
        orbitalVelocity: { x: 0, y: 0.6, z: 0 },
        crestFactor: 0,
      }),
    };
    const risingLoad = model.computeForces(movingNorth, calm, sea, controls, risingWater);
    expect(risingLoad.forceWorld.y).toBeGreaterThan(flatLoad.forceWorld.y + 5000);

    // Following horizontal current (vz < 0, same as boat) lowers drag; opposing current (vz > 0) increases drag.
    const followingCurrent = {
      sample: () => ({
        elevationM: 0,
        slopeX: 0,
        slopeZ: 0,
        normal: { x: 0, y: 1, z: 0 },
        orbitalVelocity: { x: 0, y: 0, z: -0.8 },
        crestFactor: 0,
      }),
    };
    const opposingCurrent = {
      sample: () => ({
        elevationM: 0,
        slopeX: 0,
        slopeZ: 0,
        normal: { x: 0, y: 1, z: 0 },
        orbitalVelocity: { x: 0, y: 0, z: 0.8 },
        crestFactor: 0,
      }),
    };
    const followingLoad = model.computeForces(movingNorth, calm, sea, controls, followingCurrent);
    const opposingLoad = model.computeForces(movingNorth, calm, sea, controls, opposingCurrent);
    // Forward drag opposes -Z motion, so forceWorld.z > 0. Lower drag = smaller positive forceWorld.z.
    expect(followingLoad.forceWorld.z).toBeLessThan(flatLoad.forceWorld.z);
    expect(opposingLoad.forceWorld.z).toBeGreaterThan(flatLoad.forceWorld.z);

    // Rudder authority also tracks relative flow velocity (higher in opposing current, lower in following current).
    const helm = { ...controls, rudderAngleRad: 0.35 };
    const flatRudder = model.computeForces(movingNorth, calm, flat, helm, waves);
    const followingRudder = model.computeForces(movingNorth, calm, sea, helm, followingCurrent);
    const opposingRudder = model.computeForces(movingNorth, calm, sea, helm, opposingCurrent);
    expect(Math.abs(opposingRudder.torqueWorld.y)).toBeGreaterThan(
      Math.abs(flatRudder.torqueWorld.y),
    );
    expect(Math.abs(followingRudder.torqueWorld.y)).toBeLessThan(
      Math.abs(flatRudder.torqueWorld.y),
    );

    // Full 6DOF run: beam wind heading north (-Z) with following seas (from south, π) vs flat vs head seas (from north, 0).
    const beamWind = { trueWindSpeedMps: 10, trueWindDirRad: Math.PI / 2 };
    const flatRun = simulate(rest, 900, beamWind, flat);
    const followingRun = simulate(rest, 900, beamWind, {
      waveHeightM: 2.2,
      wavePeriodSec: 6.0,
      waveDirRad: Math.PI,
    });
    const headRun = simulate(rest, 900, beamWind, {
      waveHeightM: 2.2,
      wavePeriodSec: 6.0,
      waveDirRad: 0,
    });
    // Following seas surf faster than flat water; head seas add resistance and slow the hull.
    expect(-followingRun.state.z).toBeGreaterThan(-flatRun.state.z + 0.5);
    expect(-flatRun.state.z).toBeGreaterThan(-headRun.state.z + 0.4);
    expect(-followingRun.state.z).toBeGreaterThan(-headRun.state.z + 1);
  });

  it("keeps buoyancy and waterVelocity finite when the hull is completely airborne", () => {
    const model = createSailboatPhysicsModel();
    const airborne = model.computeForces(
      { ...rest, y: 20 },
      calm,
      DEFAULT_SEA_STATE,
      controls,
      waves,
    );
    expect(airborne.forceWorld).toEqual({ x: 0, y: 0, z: 0 });
    expect(airborne.torqueWorld).toEqual({ x: 0, y: 0, z: 0 });

    const movingAirborne = model.computeForces(
      { ...rest, y: 20, vx: 2, vz: -3 },
      calm,
      DEFAULT_SEA_STATE,
      { ...controls, rudderAngleRad: 0.3 },
      waves,
    );
    expect(movingAirborne.forceWorld.y).toBe(0);
    expect(movingAirborne.submersionRatio).toBe(0);
    expect(
      [
        ...Object.values(movingAirborne.forceWorld),
        ...Object.values(movingAirborne.torqueWorld),
      ].every(Number.isFinite),
    ).toBe(true);
  });

  it("produces strictly zero underwater keel and rudder horizontal forces when airborne (submersionRatio === 0)", () => {
    const model = createSailboatPhysicsModel();
    const barePoles: VesselProfile = {
      ...getVesselProfile("racer-11m"),
      mainSailAreaM2: 0,
      jibSailAreaM2: 0,
    };
    const airborneFast: HullState = {
      ...rest,
      y: 20,
      vx: 3,
      vz: -5,
      rollRad: 0.4,
      angularVelocityWorld: { x: 0.3, y: 0.5, z: -0.2 },
    };
    const strongCurrent: CurrentParams = { speedMps: 2.5, setDirRad: Math.PI / 2 };

    // With bare poles, every force and torque in air must be strictly 0.
    const loads = model.computeForces(
      airborneFast,
      calm,
      DEFAULT_SEA_STATE,
      { ...controls, rudderAngleRad: MAX_RUDDER_RAD },
      waves,
      { vessel: barePoles, current: strongCurrent },
    );
    expect(loads.submersionRatio).toBe(0);
    expect(loads.forceWorld.x).toBe(0);
    expect(loads.forceWorld.y).toBe(0);
    expect(loads.forceWorld.z).toBe(0);
    expect(loads.torqueWorld).toEqual({ x: 0, y: 0, z: 0 });

    // Even with full sails, rudder and ocean current have zero effect while airborne.
    const noRudderNoCurrent = model.computeForces(
      airborneFast,
      calm,
      DEFAULT_SEA_STATE,
      { ...controls, rudderAngleRad: 0 },
      waves,
    );
    const maxRudderAndCurrent = model.computeForces(
      airborneFast,
      calm,
      DEFAULT_SEA_STATE,
      { ...controls, rudderAngleRad: MAX_RUDDER_RAD },
      waves,
      { current: strongCurrent },
    );
    expect(maxRudderAndCurrent.forceWorld).toStrictEqual(noRudderNoCurrent.forceWorld);
    expect(maxRudderAndCurrent.torqueWorld).toStrictEqual(noRudderNoCurrent.torqueWorld);
  });

  it("drifts the hull in steady ocean current even in calm air", () => {
    const model = createSailboatPhysicsModel();
    const eastCurrent: CurrentParams = { speedMps: 1.5, setDirRad: Math.PI / 2 };
    const initialLoad = model.computeForces(rest, calm, flat, controls, waves, {
      current: eastCurrent,
    });
    expect(initialLoad.forceWorld.x).toBeGreaterThan(5000);

    const { state } = simulate(rest, 600, calm, flat, controls, { current: eastCurrent });
    expect(state.x).toBeGreaterThan(10);
    expect(state.vx).toBeGreaterThan(1.2);
    expect(state.vx).toBeLessThan(1.6);
  });

  it("uses a realistic GZ stability curve with peak righting arm, knockdown softening, recovery, and negative stability beyond AVS", () => {
    const racer = getVesselProfile("racer-11m");
    const { stability } = racer;

    expect(evaluateGzCurve(0, stability)).toBe(0);
    // Initial slope matches GM.
    expect(evaluateGzCurve(0.01, stability) / 0.01).toBeCloseTo(stability.gmM, 1);
    // Exact peak at maxGzAngleRad.
    const atPeak = evaluateGzCurve(stability.maxGzAngleRad, stability);
    expect(atPeak).toBeCloseTo(stability.maxGzM, 10);
    // Knockdown softening past maxGzAngleRad (strictly less than peak, unlike cubic stiffness).
    const atKnockdown = evaluateGzCurve(85 * DEG_TO_RAD, stability);
    expect(atKnockdown).toBeGreaterThan(0);
    expect(atKnockdown).toBeLessThan(atPeak);
    // Zero at AVS, negative bounded pocket past AVS, zero at 180°.
    expect(evaluateGzCurve(stability.avsRad, stability)).toBeCloseTo(0, 10);
    const pastAvs = evaluateGzCurve(140 * DEG_TO_RAD, stability);
    expect(pastAvs).toBeLessThan(0);
    expect(Math.abs(pastAvs)).toBeLessThan(stability.maxGzM);
    expect(evaluateGzCurve(Math.PI, stability)).toBeCloseTo(0, 10);

    // Full hull knockdown at 82° recovers upright smoothly without numerical blowup.
    const { state } = simulate({ ...rest, rollRad: 82 * DEG_TO_RAD }, 900, calm, flat);
    expect(Math.abs(state.rollRad)).toBeLessThan(15 * DEG_TO_RAD);
  });

  it("scales sail power and heeling with reefLevel and computes independent main/jib fill and luff from trim", () => {
    const model = createSailboatPhysicsModel();
    const strongBeam = { trueWindSpeedMps: 14, trueWindDirRad: Math.PI / 2 };

    const loadsByReef = ([0, 1, 2] as readonly ReefLevel[]).map((reefLevel) =>
      model.computeForces(rest, strongBeam, flat, controls, waves, { reefLevel }),
    );
    // Higher reef levels monotonically reduce drive (-forceWorld.z) and heeling torque (+torqueWorld.z).
    expect(-loadsByReef[1]!.forceWorld.z).toBeLessThan(-loadsByReef[0]!.forceWorld.z);
    expect(-loadsByReef[2]!.forceWorld.z).toBeLessThan(-loadsByReef[1]!.forceWorld.z);
    expect(loadsByReef[1]!.torqueWorld.z).toBeLessThan(loadsByReef[0]!.torqueWorld.z);
    expect(loadsByReef[2]!.torqueWorld.z).toBeLessThan(loadsByReef[1]!.torqueWorld.z);

    // Heel-projected attenuation: 45° heel halves drive compared to upright; 90° heel drops drive to ~0.
    const upright = model.computeForces(rest, strongBeam, flat, controls, waves);
    const heeled45 = model.computeForces(
      { ...rest, rollRad: -Math.PI / 4 },
      strongBeam,
      flat,
      controls,
      waves,
    );
    expect(-heeled45.forceWorld.z).toBeCloseTo(-upright.forceWorld.z * 0.5, -1);

    // Independent main/jib fill & luff driven by manual sail angles (not just AWA!).
    const wind = { trueWindSpeedMps: 10, trueWindDirRad: 1.1 };
    const bothTrimmed = model.computeForces(
      rest,
      wind,
      flat,
      { ...controls, autoTrim: false, mainSailAngleRad: -0.45, jibSailAngleRad: -0.45 },
      waves,
    );
    const mainFeathered = model.computeForces(
      rest,
      wind,
      flat,
      { ...controls, autoTrim: false, mainSailAngleRad: -1.1, jibSailAngleRad: -0.45 },
      waves,
    );
    const jibFeathered = model.computeForces(
      rest,
      wind,
      flat,
      { ...controls, autoTrim: false, mainSailAngleRad: -0.45, jibSailAngleRad: -1.1 },
      waves,
    );

    expect(bothTrimmed.sailState!.mainFill).toBeLessThan(-0.4);
    expect(bothTrimmed.sailState!.mainLuff).toBe(0);
    expect(bothTrimmed.sailState!.jibFill).toBeLessThan(-0.4);
    expect(bothTrimmed.sailState!.jibLuff).toBe(0);

    // Feathering ONLY main raises mainLuff and collapses mainFill while jib stays identical.
    expect(mainFeathered.sailState!.mainLuff).toBeGreaterThan(0.8);
    expect(Math.abs(mainFeathered.sailState!.mainFill)).toBeLessThan(0.1);
    expect(mainFeathered.sailState!.jibFill).toBeCloseTo(bothTrimmed.sailState!.jibFill, 12);
    expect(mainFeathered.sailState!.jibLuff).toBeCloseTo(bothTrimmed.sailState!.jibLuff, 12);

    // Feathering ONLY jib raises jibLuff and collapses jibFill while main stays identical.
    expect(jibFeathered.sailState!.jibLuff).toBeGreaterThan(0.8);
    expect(Math.abs(jibFeathered.sailState!.jibFill)).toBeLessThan(0.1);
    expect(jibFeathered.sailState!.mainFill).toBeCloseTo(bothTrimmed.sailState!.mainFill, 12);
    expect(jibFeathered.sailState!.mainLuff).toBeCloseTo(bothTrimmed.sailState!.mainLuff, 12);
  });

  it("simulates all three vessel profiles stably with distinct hydrostatic weights and sailing dynamics", () => {
    const model = createSailboatPhysicsModel();
    const beamWind = { trueWindSpeedMps: 9, trueWindDirRad: Math.PI / 2 };
    const distances: Record<string, number> = {};

    for (const id of VESSEL_PROFILE_IDS) {
      const vessel = getVesselProfile(id);
      const eq = model.computeForces(rest, calm, flat, controls, waves, { vessel });
      expect(eq.forceWorld.y).toBeCloseTo(vessel.dimensions.displacementKg * GRAVITY_MPS2, 5);

      const { state, peakRoll } = simulate(rest, 900, beamWind, DEFAULT_SEA_STATE, controls, {
        vessel,
      });
      const dist = Math.hypot(state.x, state.z);
      distances[id] = dist;
      expect(dist).toBeGreaterThan(15);
      expect(-state.z).toBeGreaterThan(12);
      expect(peakRoll).toBeGreaterThan(0.05);
      expect(state.rollRad).toBeLessThan(0);
    }

    // Light 7m trainer accelerates quicker off the line from standstill than heavy 13m cruiser.
    expect(distances["trainer-7m"]!).toBeGreaterThan(distances["cruiser-13m"]!);
  });

  it("uses sampleInto and pre-allocated targets with zero reference churn in computeForcesInto", () => {
    const model = createSailboatPhysicsModel();
    const inPlaceSampler = createWaveFieldSampler();
    const sampleSpy = vi.spyOn(inPlaceSampler, "sample");
    const sampleIntoSpy = vi.spyOn(inPlaceSampler, "sampleInto");

    const target = createMutableForceTorqueResult();
    const forceRef = target.forceWorld;
    const torqueRef = target.torqueWorld;
    const sailRef = target.sailState;

    const wind = { trueWindSpeedMps: 9, trueWindDirRad: Math.PI / 2 };
    for (let i = 0; i < 60; i++) {
      model.computeForcesInto(
        target,
        { ...rest, timestampSec: i * dt, vz: -2.5 },
        wind,
        DEFAULT_SEA_STATE,
        controls,
        inPlaceSampler,
      );
      expect(target.forceWorld).toBe(forceRef);
      expect(target.torqueWorld).toBe(torqueRef);
      expect(target.sailState).toBe(sailRef);
    }

    // Must use in-place wave sampling (8 stations * 60 steps = 480) and never allocate via sample().
    expect(sampleSpy).not.toHaveBeenCalled();
    expect(sampleIntoSpy).toHaveBeenCalledTimes(480);

    // Matches snapshot API exactly.
    const snapshot = model.computeForces(
      { ...rest, timestampSec: 59 * dt, vz: -2.5 },
      wind,
      DEFAULT_SEA_STATE,
      controls,
      inPlaceSampler,
    );
    expect(target.forceWorld).toStrictEqual(snapshot.forceWorld);
    expect(target.torqueWorld).toStrictEqual(snapshot.torqueWorld);
    expect(target.submersionRatio).toBe(snapshot.submersionRatio);
    expect(target.sailState).toStrictEqual(snapshot.sailState);
  });

  it("computes real zero-alloc world-space force breakdown matching sail/keel/wind physics", () => {
    const inPlaceSampler = createWaveFieldSampler();
    const sampleSpy = vi.spyOn(inPlaceSampler, "sample");
    const breakdown = createEmptyForceBreakdown();
    const driveRef = breakdown.sailDriveWorld;
    const sideRef = breakdown.sailSideWorld;
    const keelRef = breakdown.keelSideWorld;
    const windRef = breakdown.apparentWindWorld;

    // Heading 30 deg clockwise from North, wind from East (90 deg -> starboard reach), slight leeway to port.
    const headingRad = Math.PI / 6;
    const sinH = Math.sin(headingRad);
    const cosH = Math.cos(headingRad);
    const forwardSpeed = 3.5;
    const portLeeway = -0.35; // slipping to port
    const hull: HullState = {
      ...rest,
      headingRad,
      vx: forwardSpeed * sinH + portLeeway * cosH,
      vz: -forwardSpeed * cosH + portLeeway * sinH,
      rollRad: -0.22,
    };
    const wind = { trueWindSpeedMps: 9, trueWindDirRad: Math.PI / 2 };
    const calmSea = { waveHeightM: 0, wavePeriodSec: 6, waveDirRad: 0 };

    computeForceBreakdownInto(breakdown, hull, wind, calmSea, controls, inPlaceSampler);

    expect(sampleSpy).not.toHaveBeenCalled();
    expect(breakdown.sailDriveWorld).toBe(driveRef);
    expect(breakdown.sailSideWorld).toBe(sideRef);
    expect(breakdown.keelSideWorld).toBe(keelRef);
    expect(breakdown.apparentWindWorld).toBe(windRef);
    expect(breakdown.active).toBe(true);

    // Sail drive points forward along heading; sail side is strictly orthogonal and pushes leeward (port).
    const driveAlongHeading = breakdown.sailDriveWorld.x * sinH - breakdown.sailDriveWorld.z * cosH;
    const driveDotSide =
      breakdown.sailDriveWorld.x * breakdown.sailSideWorld.x +
      breakdown.sailDriveWorld.z * breakdown.sailSideWorld.z;
    expect(driveAlongHeading).toBeGreaterThan(500);
    expect(Math.abs(driveDotSide)).toBeLessThan(1e-6);

    // Keel lateral force resists port leeway, opposing sail side force.
    const keelDotSailSide =
      breakdown.keelSideWorld.x * breakdown.sailSideWorld.x +
      breakdown.keelSideWorld.z * breakdown.sailSideWorld.z;
    expect(keelDotSailSide).toBeLessThan(0);

    // Apparent wind vector equals v_wind_flow - v_hull in world coordinates.
    expect(breakdown.apparentWindWorld.x).toBeCloseTo(-9 - hull.vx, 6);
    expect(breakdown.apparentWindWorld.z).toBeCloseTo(0 - hull.vz, 6);

    // Total horizontal sail force equals full solver horizontal force when keel/rudder velocity is zero.
    const stationaryHull: HullState = { ...rest, headingRad };
    const model = createSailboatPhysicsModel();
    const flatCalmWaves = {
      sample: () => ({
        elevationM: 0,
        slopeX: 0,
        slopeZ: 0,
        normal: { x: 0, y: 1, z: 0 },
        orbitalVelocity: { x: 0, y: 0, z: 0 },
        crestFactor: 0,
      }),
    };
    const full = model.computeForces(stationaryHull, wind, calmSea, controls, flatCalmWaves);
    computeForceBreakdownInto(breakdown, stationaryHull, wind, calmSea, controls, flatCalmWaves);
    expect(breakdown.sailDriveWorld.x + breakdown.sailSideWorld.x).toBeCloseTo(
      full.forceWorld.x,
      4,
    );
    expect(breakdown.sailDriveWorld.z + breakdown.sailSideWorld.z).toBeCloseTo(
      full.forceWorld.z,
      4,
    );

    // Calm wind + stationary hull -> safe zero vectors & active === false.
    computeForceBreakdownInto(
      breakdown,
      rest,
      { trueWindSpeedMps: 0, trueWindDirRad: 0 },
      calmSea,
      controls,
      flatCalmWaves,
    );
    expect(breakdown.active).toBe(false);
    expect(breakdown.sailDriveWorld).toEqual({ x: 0, y: 0, z: 0 });
    expect(breakdown.sailSideWorld).toEqual({ x: 0, y: 0, z: 0 });
    expect(breakdown.keelSideWorld).toEqual({ x: 0, y: 0, z: 0 });
    expect(breakdown.apparentWindWorld).toEqual({ x: 0, y: 0, z: 0 });

    // Airborne hull -> safe zero vectors & active === false.
    computeForceBreakdownInto(breakdown, { ...hull, y: 6 }, wind, calmSea, controls, flatCalmWaves);
    expect(breakdown.active).toBe(false);
    expect(breakdown.sailDriveWorld).toEqual({ x: 0, y: 0, z: 0 });
    expect(breakdown.sailSideWorld).toEqual({ x: 0, y: 0, z: 0 });
    expect(breakdown.keelSideWorld).toEqual({ x: 0, y: 0, z: 0 });
    expect(breakdown.apparentWindWorld).toEqual({ x: 0, y: 0, z: 0 });
  });
});
