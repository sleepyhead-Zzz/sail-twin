import { describe, expect, it } from "vitest";
import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_CONTROL_INPUTS,
  DEFAULT_SEA_STATE,
  MAX_RUDDER_RAD,
  type Vec3,
} from "@/contracts";
import {
  BOAT_INERTIA_DIAGONAL,
  createSailboatPhysicsModel,
  createWaveFieldSampler,
  createWindModel,
  normalizeAngle2Pi,
  shortestAngleDelta,
  type HullState,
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

function angularVelocity(s: HullState, momentum: Vec3): Vec3 {
  const omega = { x: 0, y: 0, z: 0 };
  for (const axis of ["x", "y", "z"] as const) {
    const b = rotate(s, { x: 0, y: 0, z: 0, [axis]: 1 });
    const rate =
      (b.x * momentum.x + b.y * momentum.y + b.z * momentum.z) / BOAT_INERTIA_DIAGONAL[axis];
    omega.x += b.x * rate;
    omega.y += b.y * rate;
    omega.z += b.z * rate;
  }
  return omega;
}

// Semi-implicit 6DOF step. Integrate world angular momentum, then resolve ω
// along the intrinsic Y, rotated X and twice-rotated Z Euler axes.
function simulate(initial: HullState, steps: number, wind = calm, sea = flat, input = controls) {
  const model = createSailboatPhysicsModel();
  const momentum = { x: 0, y: 0, z: 0 };
  let s = initial;
  let peakRoll = 0;
  for (let i = 0; i < steps; i++) {
    const { forceWorld: f, torqueWorld: t } = model.computeForces(s, wind, sea, input, waves);
    const vx = s.vx + (dt * f.x) / mass;
    const vy = s.vy + dt * (f.y / mass - 9.81);
    const vz = s.vz + (dt * f.z) / mass;
    momentum.x += dt * t.x;
    momentum.y += dt * t.y;
    momentum.z += dt * t.z;
    const w = angularVelocity(s, momentum);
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
    s = { ...next, angularVelocityWorld: angularVelocity(next, momentum) };
    const { angularVelocityWorld, ...pose } = s;
    expect(
      [...Object.values(pose), ...Object.values(angularVelocityWorld)].every(Number.isFinite),
    ).toBe(true);
    expect(Math.hypot(vx, vy, vz)).toBeLessThan(10);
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
    expect(equilibrium.forceWorld.y).toBeCloseTo(mass * 9.81, 6);
    const { state } = simulate({ ...rest, y: 0.75, rollRad: -0.28, pitchRad: 0.14 }, 600);
    expect(Math.abs(state.y)).toBeLessThan(0.1);
    expect(Math.abs(state.rollRad)).toBeLessThan(0.05);
    expect(Math.abs(state.pitchRad)).toBeLessThan(0.05);
    expect(model.computeForces(state, calm, flat, controls, waves).forceWorld.y).toBeCloseTo(
      mass * 9.81,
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
    expect(
      [
        ...Object.values(movingAirborne.forceWorld),
        ...Object.values(movingAirborne.torqueWorld),
      ].every(Number.isFinite),
    ).toBe(true);
  });
});
