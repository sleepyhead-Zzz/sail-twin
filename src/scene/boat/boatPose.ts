import type { Object3D } from "three";
import type { CanonicalTelemetryFrame } from "@/contracts";
import { createAttitudeConverter, type MutableEulerYXZ } from "@/domain";

const attitude = createAttitudeConverter();
const euler: MutableEulerYXZ = { x: 0, y: 0, z: 0, order: "YXZ" };

export function applyBoatPose(target: Object3D, frame: CanonicalTelemetryFrame): void {
  attitude.toEulerYXZ(frame, euler);
  target.position.set(frame.x, frame.y, frame.z);
  target.rotation.set(euler.x, euler.y, euler.z, euler.order);
}
