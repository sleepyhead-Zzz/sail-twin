import type {
  ControlInputs,
  ForceTorqueResult,
  SailboatPoseSnapshot,
  SeaStateParams,
  Vec3,
  WindParams,
} from "@/contracts";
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
