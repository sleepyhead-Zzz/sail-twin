import { Euler, Quaternion, type QuaternionLike } from "three";
import type {
  CanonicalTelemetryFrame,
  MutableTelemetryFrame,
  SailboatPoseSnapshot,
  Vec3,
} from "@/contracts";
import { createAttitudeConverter, normalizeAngle2Pi } from "@/domain";
import type { TelemetryChannel } from "@/store";

const MAX_HANDOFF_ANGVEL_RAD_S = 2;
const MIN_HISTORY_DT_SEC = 1e-4;
const MAX_HISTORY_DT_SEC = 0.5;
const ZERO_VEC: Vec3 = { x: 0, y: 0, z: 0 };

const attitude = createAttitudeConverter();

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function handoffPose(pose: SailboatPoseSnapshot) {
  const { x, y, z, order } = attitude.toThreeEulerYXZ(pose);
  const ang = pose.angularVelocityWorld;
  return {
    translation: { x: pose.x, y: pose.y, z: pose.z },
    rotation: new Quaternion().setFromEuler(new Euler(x, y, z, order)),
    linvel: { x: pose.vx, y: pose.vy, z: pose.vz },
    angvel: ang ? { x: ang.x, y: ang.y, z: ang.z } : ZERO_VEC,
  };
}

/**
 * Estimates world-frame angular velocity from the last two consecutive telemetry history frames
 * so a replay -> simulation switch preserves roll/pitch/yaw momentum instead of snapping to zero.
 */
export function estimateAngularVelocityFromHistory(channel: TelemetryChannel): Vec3 {
  let prev: CanonicalTelemetryFrame | null = null;
  let curr: CanonicalTelemetryFrame | null = null;
  channel.forEachHistory((frame) => {
    prev = curr;
    curr = frame;
  });
  if (prev === null || curr === null) return ZERO_VEC;

  const prevFrame: CanonicalTelemetryFrame = prev;
  const currFrame: CanonicalTelemetryFrame = curr;
  const dt = currFrame.timestampSec - prevFrame.timestampSec;
  if (!Number.isFinite(dt) || dt < MIN_HISTORY_DT_SEC || dt > MAX_HISTORY_DT_SEC) {
    return ZERO_VEC;
  }

  const prevEuler = attitude.toThreeEulerYXZ(prevFrame);
  const currEuler = attitude.toThreeEulerYXZ(currFrame);
  const qPrev = new Quaternion().setFromEuler(
    new Euler(prevEuler.x, prevEuler.y, prevEuler.z, prevEuler.order),
  );
  const qCurr = new Quaternion().setFromEuler(
    new Euler(currEuler.x, currEuler.y, currEuler.z, currEuler.order),
  );

  // World-frame delta rotation: qDelta * qPrev = qCurr => qDelta = qCurr * qPrev^-1.
  const qDelta = qCurr.multiply(qPrev.invert());
  if (qDelta.w < 0) {
    qDelta.set(-qDelta.x, -qDelta.y, -qDelta.z, -qDelta.w);
  }
  const sinHalf = Math.hypot(qDelta.x, qDelta.y, qDelta.z);
  if (sinHalf < 1e-6) return ZERO_VEC;

  const angle = 2 * Math.atan2(sinHalf, qDelta.w);
  const scale = angle / dt / sinHalf;
  return {
    x: clamp(qDelta.x * scale, -MAX_HANDOFF_ANGVEL_RAD_S, MAX_HANDOFF_ANGVEL_RAD_S),
    y: clamp(qDelta.y * scale, -MAX_HANDOFF_ANGVEL_RAD_S, MAX_HANDOFF_ANGVEL_RAD_S),
    z: clamp(qDelta.z * scale, -MAX_HANDOFF_ANGVEL_RAD_S, MAX_HANDOFF_ANGVEL_RAD_S),
  };
}

export function createPoseReader() {
  const quaternion = new Quaternion();
  const euler = Object.assign(new Euler(), { order: "YXZ" as const });
  return (out: MutableTelemetryFrame, position: Vec3, rotation: QuaternionLike, velocity: Vec3) => {
    euler.setFromQuaternion(quaternion.copy(rotation), "YXZ");
    const angles = attitude.fromThreeEulerYXZ(euler);
    out.x = position.x;
    out.y = position.y;
    out.z = position.z;
    out.headingRad = normalizeAngle2Pi(angles.headingRad);
    out.pitchRad = angles.pitchRad;
    out.rollRad = angles.rollRad;
    out.vx = velocity.x;
    out.vy = velocity.y;
    out.vz = velocity.z;
  };
}
