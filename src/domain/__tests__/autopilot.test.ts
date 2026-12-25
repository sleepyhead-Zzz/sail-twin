import { describe, expect, it } from "vitest";
import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_CONTROL_INPUTS,
  DEFAULT_SEA_STATE,
  MAX_RUDDER_RAD,
  type AutopilotState,
  type Vec3,
  type WindParams,
} from "@/contracts";
import {
  BOAT_INERTIA_DIAGONAL,
  computeAutopilotRudder,
  computeVmgMps,
  createSailboatPhysicsModel,
  createWaveFieldSampler,
  createWindModel,
  normalizeAngle2Pi,
  shortestAngleDelta,
  type HullState,
} from "../index";

const dt = 1 / 60;
const mass = BOAT_RIG_DIMENSIONS.displacementKg;
const flat = { ...DEFAULT_SEA_STATE, waveHeightM: 0 };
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

function simulateAutopilot(
  initial: HullState,
  steps: number,
  wind: WindParams,
  autopilot: AutopilotState,
): HullState {
  const model = createSailboatPhysicsModel();
  const momentum = { x: 0, y: 0, z: 0 };
  let s = initial;
  for (let i = 0; i < steps; i++) {
    const rudderAngleRad = computeAutopilotRudder(s, wind, autopilot);
    const { forceWorld: f, torqueWorld: t } = model.computeForces(
      s,
      wind,
      flat,
      { ...DEFAULT_CONTROL_INPUTS, rudderAngleRad },
      waves,
    );
    const vx = s.vx + (dt * f.x) / mass;
    const vy = s.vy + dt * (f.y / mass - 9.81);
    const vz = s.vz + (dt * f.z) / mass;
    momentum.x += dt * t.x;
    momentum.y += dt * t.y;
    momentum.z += dt * t.z;
    const w = angularVelocity(s, momentum);
    const c = Math.cos(s.headingRad);
    const h = Math.sin(s.headingRad);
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
  }
  return s;
}

describe("autopilot rudder controller", () => {
  const beamWind: WindParams = { trueWindSpeedMps: 8, trueWindDirRad: Math.PI / 2 };

  it("returns zero when mode is off", () => {
    expect(
      computeAutopilotRudder(
        { ...rest, headingRad: 1.5, angularVelocityWorld: { x: 0, y: 0.4, z: 0 } },
        beamWind,
        { mode: "off", targetRad: 0.2 },
      ),
    ).toBe(0);
  });

  it("takes the shortest arc across the 0/2π seam and clamps to MAX_RUDDER_RAD", () => {
    const turnRight = computeAutopilotRudder(
      { ...rest, headingRad: 2 * Math.PI - 0.15 },
      beamWind,
      { mode: "heading", targetRad: 0.15 },
    );
    const turnLeft = computeAutopilotRudder({ ...rest, headingRad: 0.15 }, beamWind, {
      mode: "heading",
      targetRad: 2 * Math.PI - 0.15,
    });
    expect(turnRight).toBeGreaterThan(0);
    expect(turnLeft).toBeLessThan(0);
    expect(turnRight).toBeCloseTo(-turnLeft, 12);

    const saturatedPos = computeAutopilotRudder(rest, beamWind, {
      mode: "heading",
      targetRad: Math.PI / 2,
    });
    const saturatedNeg = computeAutopilotRudder(rest, beamWind, {
      mode: "heading",
      targetRad: (3 * Math.PI) / 2,
    });
    expect(saturatedPos).toBe(MAX_RUDDER_RAD);
    expect(saturatedNeg).toBe(-MAX_RUDDER_RAD);
  });

  it("damps positive yaw rate (-angularVelocityWorld.y) in heading and awa modes", () => {
    const noRate = computeAutopilotRudder(rest, beamWind, { mode: "heading", targetRad: 0.2 });
    const turningRight = computeAutopilotRudder(
      { ...rest, angularVelocityWorld: { x: 0, y: -0.15, z: 0 } },
      beamWind,
      { mode: "heading", targetRad: 0.2 },
    );
    expect(turningRight).toBeLessThan(noRate);

    const awaNoRate = computeAutopilotRudder(rest, beamWind, { mode: "awa", targetRad: 1.2 });
    const awaTurningRight = computeAutopilotRudder(
      { ...rest, angularVelocityWorld: { x: 0, y: -0.15, z: 0 } },
      beamWind,
      { mode: "awa", targetRad: 1.2 },
    );
    expect(awaTurningRight).toBeLessThan(awaNoRate);
  });

  it("converges heading across the 0/2π seam in closed-loop 6DOF simulation", () => {
    const start: HullState = {
      ...rest,
      headingRad: normalizeAngle2Pi(-0.35),
      vx: -3 * Math.sin(0.35),
      vz: -3 * Math.cos(0.35),
    };
    const final = simulateAutopilot(start, 900, beamWind, { mode: "heading", targetRad: 0.25 });
    expect(Math.abs(shortestAngleDelta(final.headingRad, 0.25))).toBeLessThan(0.08);
  });

  it.each([1, -1])("holds target apparent wind angle symmetrically on tack %i", (side) => {
    const wind: WindParams = {
      trueWindSpeedMps: 9,
      trueWindDirRad: normalizeAngle2Pi((side * Math.PI) / 2),
    };
    const targetAwa = side * 1.15;
    // Start slightly off target AWA with forward motion.
    const start: HullState = { ...rest, vz: -2.5 };
    const initialRudder = computeAutopilotRudder(start, wind, {
      mode: "awa",
      targetRad: targetAwa,
    });
    // At heading=0 with beam wind (AWA ≈ ±90° = ±1.57), tightening to ±1.15 heads UP into the wind:
    // starboard tack heads right (+rudder), port tack heads left (-rudder).
    expect(side * initialRudder).toBeGreaterThan(0);

    const final = simulateAutopilot(start, 900, wind, { mode: "awa", targetRad: targetAwa });
    const { apparentWindAngleRad } = windModel.computeApparentWind(
      wind,
      { x: final.vx, y: final.vy, z: final.vz },
      final.headingRad,
    );
    expect(Math.abs(shortestAngleDelta(targetAwa, apparentWindAngleRad))).toBeLessThan(0.12);
  });

  it("takes the shortest arc across the dead-downwind ±π seam in awa mode", () => {
    const portDownwind: WindParams = {
      trueWindSpeedMps: 8,
      trueWindDirRad: normalizeAngle2Pi(-3.0),
    };
    const starboardDownwind: WindParams = {
      trueWindSpeedMps: 8,
      trueWindDirRad: 3.0,
    };
    // Current AWA = -3.0 rad, target = +3.0 rad -> shortest arc is +2π - 6 ≈ +0.283 rad (turn right).
    const crossRight = computeAutopilotRudder(rest, portDownwind, { mode: "awa", targetRad: 3.0 });
    // Current AWA = +3.0 rad, target = -3.0 rad -> shortest arc is -(2π - 6) ≈ -0.283 rad (turn left).
    const crossLeft = computeAutopilotRudder(rest, starboardDownwind, {
      mode: "awa",
      targetRad: -3.0,
    });
    expect(Number.isFinite(crossRight)).toBe(true);
    expect(Number.isFinite(crossLeft)).toBe(true);
    expect(crossRight).toBeGreaterThan(0);
    expect(crossRight).toBeLessThan(MAX_RUDDER_RAD);
    expect(crossLeft).toBeCloseTo(-crossRight, 12);

    const widerPortDownwind: WindParams = {
      trueWindSpeedMps: 8,
      trueWindDirRad: normalizeAngle2Pi(-2.6),
    };
    expect(computeAutopilotRudder(rest, widerPortDownwind, { mode: "awa", targetRad: 2.6 })).toBe(
      MAX_RUDDER_RAD,
    );
  });
});

describe("computeVmgMps", () => {
  it("returns positive upwind, negative downwind, and zero on a beam reach", () => {
    // Wind coming from north (0): north is -Z.
    expect(computeVmgMps({ vx: 0, vz: -4, trueWindDirRad: 0 })).toBeCloseTo(4, 12);
    expect(computeVmgMps({ vx: 0, vz: 4, trueWindDirRad: 0 })).toBeCloseTo(-4, 12);
    expect(computeVmgMps({ vx: 4, vz: 0, trueWindDirRad: 0 })).toBeCloseTo(0, 12);

    // Wind coming from east (π/2): east is +X.
    expect(computeVmgMps({ vx: 3.5, vz: 0, trueWindDirRad: Math.PI / 2 })).toBeCloseTo(3.5, 12);
    expect(computeVmgMps({ vx: -3.5, vz: 0, trueWindDirRad: Math.PI / 2 })).toBeCloseTo(-3.5, 12);

    // Diagonal close-hauled beat at 45° off northeast wind (π/4): heading north (0, -4).
    expect(computeVmgMps({ vx: 0, vz: -4, trueWindDirRad: Math.PI / 4 })).toBeCloseTo(
      4 * Math.SQRT1_2,
      12,
    );
  });
});
