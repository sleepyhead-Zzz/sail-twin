import type { Object3D } from "three";
import type { CanonicalTelemetryFrame } from "@/contracts";
import { createAttitudeConverter, type MutableEulerYXZ } from "@/domain";

export type BoatPoseLike = Pick<
  CanonicalTelemetryFrame,
  "x" | "y" | "z" | "headingRad" | "pitchRad" | "rollRad"
>;

const attitude = createAttitudeConverter();
const euler: MutableEulerYXZ = { x: 0, y: 0, z: 0, order: "YXZ" };

export function applyBoatPose(target: Object3D, frame: BoatPoseLike): void {
  attitude.toEulerYXZ(frame, euler);
  target.position.set(frame.x, frame.y, frame.z);
  target.rotation.set(euler.x, euler.y, euler.z, euler.order);
}
