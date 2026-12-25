import type {
  ControlInputs,
  ForceTorqueResult,
  SailboatPoseSnapshot,
  SeaStateParams,
  Vec3,
  WindParams,
} from "@/contracts";
import { addBuoyancy } from "./buoyancy";
import { createAttitudeConverter } from "./coordinates";
import { addKeelResistance } from "./keel";
import { addRudder } from "./rudder";
import { addSails } from "./sail";
import type { WaveFieldSampler } from "./waves";

export interface HullState extends SailboatPoseSnapshot {
  readonly timestampSec: number;
  /** World-frame angular velocity in rad/s. */
  readonly angularVelocityWorld: Vec3;
}

export interface SailboatPhysicsModel {
  computeForces(
    state: HullState,
    wind: WindParams,
    seaState: SeaStateParams,
    controls: ControlInputs,
    waves: WaveFieldSampler,
  ): ForceTorqueResult;
}

/** Principal moments in kg·m² about the waterline origin (pitch, yaw, roll). */
export const BOAT_INERTIA_DIAGONAL: Vec3 = { x: 46_000, y: 51_000, z: 10_500 };

const attitude = createAttitudeConverter();

// One transform for every load. Keep arms relative to the CG, including far from origin.
export class HullLoads {
  readonly sinH: number;
  readonly cosH: number;
  readonly starboard: Vec3;
  readonly up: Vec3;
  readonly stern: Vec3;
  readonly velocity: Vec3;
  readonly omega: Vec3;
  /** Depth-attenuated world-frame horizontal water orbital velocity accumulated by buoyancy. */
  readonly waterVelocity = { x: 0, y: 0, z: 0 };
  readonly forceWorld = { x: 0, y: 0, z: 0 };
  readonly torqueWorld = { x: 0, y: 0, z: 0 };

  constructor(readonly state: HullState) {
    // Bound transient inputs before the quadratic and cubic drag laws.
    this.velocity = saturate({ x: state.vx, y: state.vy, z: state.vz }, 60);
    this.omega = saturate(state.angularVelocityWorld, 30);
    const { x, y, z } = attitude.toEulerYXZ(state);
    const sx = Math.sin(x),
      cx = Math.cos(x);
    const sy = Math.sin(y),
      cy = Math.cos(y);
    const sz = Math.sin(z),
      cz = Math.cos(z);
    this.sinH = -sy;
    this.cosH = cy;
    // Columns of Ry(y) Rx(x) Rz(z).
    this.starboard = { x: cy * cz + sy * sx * sz, y: cx * sz, z: cy * sx * sz - sy * cz };
    this.up = { x: sy * sx * cz - cy * sz, y: cx * cz, z: cy * sx * cz + sy * sz };
    this.stern = { x: sy * cx, y: -sx, z: cy * cx };
  }

  arm(x: number, y: number, z: number): Vec3 {
    const { starboard: a, up: b, stern: c } = this;
    return {
      x: a.x * x + b.x * y + c.x * z,
      y: a.y * x + b.y * y + c.y * z,
      z: a.z * x + b.z * y + c.z * z,
    };
  }

  addHorizontal(forward: number, side: number, r: Vec3) {
    this.addAt(
      side * this.cosH + forward * this.sinH,
      0,
      side * this.sinH - forward * this.cosH,
      r,
    );
  }

  addAt(fx: number, fy: number, fz: number, r: Vec3) {
    const { forceWorld: f, torqueWorld: t } = this;
    f.x += fx;
    f.y += fy;
    f.z += fz;
    t.x += r.y * fz - r.z * fy;
    t.y += r.z * fx - r.x * fz;
    t.z += r.x * fy - r.y * fx;
  }

  addMoment(axis: Vec3, moment: number) {
    this.torqueWorld.x += axis.x * moment;
    this.torqueWorld.y += axis.y * moment;
    this.torqueWorld.z += axis.z * moment;
  }
}

function saturate(v: Vec3, max: number): Vec3 {
  return {
    x: Math.max(-max, Math.min(max, v.x)),
    y: Math.max(-max, Math.min(max, v.y)),
    z: Math.max(-max, Math.min(max, v.z)),
  };
}

/** Gravity is supplied by the rigid-body integrator. */
export function createSailboatPhysicsModel(): SailboatPhysicsModel {
  return {
    computeForces(state, wind, seaState, controls, waves) {
      const loads = new HullLoads(state);
      addBuoyancy(loads, seaState, waves);
      addKeelResistance(loads);
      addSails(loads, wind, controls);
      addRudder(loads, controls.rudderAngleRad);
      return {
        forceWorld: saturate(loads.forceWorld, 230_000),
        torqueWorld: saturate(loads.torqueWorld, 450_000),
      };
    },
  };
}
