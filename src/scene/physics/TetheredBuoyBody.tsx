import { Suspense, useCallback, useEffect, useMemo, useRef } from "react";
import { useGLTF } from "@react-three/drei";
import {
  CuboidCollider,
  CylinderCollider,
  RigidBody,
  useBeforePhysicsStep,
  type CollisionEnterPayload,
  type RapierRigidBody,
} from "@react-three/rapier";
import { Quaternion, Vector3 } from "three";
import { GRAVITY_MPS2, type CourseMarkSpec } from "@/contracts";
import {
  createWaveFieldSampler,
  evaluateCurrentVector,
  resolveCourseMarkPhysicsGeometry,
  type WaveSlopeTarget,
} from "@/domain";
import { collisionChannel, telemetryChannel, useAppStore, type AppState } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";
import {
  resolveMarkHeadingRad,
  resolveMarkModelUrl,
  resolveMarkThreeYawRad,
  resolveMarkWaveTiltFollow,
  type MarkModelUrl,
} from "../effects/markAssets";

const ZERO = { x: 0, y: 0, z: 0 };
const UP_AXIS = new Vector3(0, 1, 0);
/** Minimum sim-time gap between collision events emitted for the same mark. */
const COLLISION_COOLDOWN_SEC = 0.35;

export interface PhysicsUserData {
  readonly collisionRole?: "vessel" | "buoy" | "dock" | "breakwater" | "boundary";
  readonly targetId?: string;
}

export interface SimClock {
  timeSec: number;
}

export function createBuoyController(mark: CourseMarkSpec, simClock: SimClock) {
  const waves = createWaveFieldSampler();
  const water: Required<WaveSlopeTarget> = {
    elevationM: 0,
    slopeX: 0,
    slopeZ: 0,
    orbitalVelocity: { x: 0, y: 0, z: 0 },
    crestFactor: 0,
  };
  const geometry = resolveCourseMarkPhysicsGeometry(mark);
  const isBoatHull = geometry.kind === "boat-hull";
  const tiltFollow = resolveMarkWaveTiltFollow(mark.role);
  const targetHeadingRad = resolveMarkHeadingRad(mark);
  const targetYawRad = resolveMarkThreeYawRad(mark);
  const initialQuatObj = new Quaternion().setFromAxisAngle(UP_AXIS, targetYawRad);
  const initialQuat = {
    x: initialQuatObj.x,
    y: initialQuatObj.y,
    z: initialQuatObj.z,
    w: initialQuatObj.w,
  };
  const targetForwardX = Math.sin(targetHeadingRad);
  const targetForwardZ = -Math.cos(targetHeadingRad);

  const quat = new Quaternion();
  const currentUp = new Vector3();
  const currentForward = new Vector3();
  const targetUp = new Vector3();
  const rightingAxis = new Vector3();
  const force = { x: 0, y: 0, z: 0 };
  const torque = { x: 0, y: 0, z: 0 };
  const currentVel = { x: 0, y: 0, z: 0 };
  let lastCollisionTimeSec = Number.NEGATIVE_INFINITY;

  function reset(body: RapierRigidBody): void {
    body.setTranslation({ x: mark.anchorX, y: 0, z: mark.anchorZ }, true);
    body.setRotation(initialQuat, true);
    body.setLinvel(ZERO, true);
    body.setAngvel(ZERO, true);
    body.resetForces(false);
    body.resetTorques(false);
    lastCollisionTimeSec = Number.NEGATIVE_INFINITY;
  }

  function step(body: RapierRigidBody, state: AppState): void {
    if (state.mode !== "simulation" && state.mode !== "training") return;

    const pos = body.translation();
    const vel = body.linvel();
    const rot = body.rotation();
    const angvel = body.angvel();
    const timeSec = simClock.timeSec;

    waves.sampleInto(water, pos.x, pos.z, timeSec, state.seaState);
    const mass = mark.massKg;
    const weightN = mass * GRAVITY_MPS2;

    // Heave buoyancy + vertical wave-following damping.
    const immersionM = water.elevationM - pos.y;
    const submersion = Math.max(0, Math.min(1, (immersionM + 0.55) / 0.75));
    const kHeave = weightN / 0.35;
    const fBuoyY = Math.max(0, Math.min(weightN * 3.2, weightN + kHeave * immersionM)) * submersion;
    const cHeave = 1.15 * Math.sqrt(kHeave * mass);
    const fHeaveDampY = -cHeave * (vel.y - water.orbitalVelocity.y) * submersion;

    // Horizontal water drag (relative to steady ocean current), scaled for heavy moored hulls.
    evaluateCurrentVector(state.current, currentVel);
    const relVx = vel.x - currentVel.x;
    const relVz = vel.z - currentVel.z;
    const dragScale = isBoatHull ? Math.sqrt(mass / 140) : 1;
    const dragLin = 35 * dragScale * submersion;
    const dragQuad = 70 * dragScale * submersion;
    const fDragX = -(dragLin * relVx + dragQuad * Math.abs(relVx) * relVx);
    const fDragZ = -(dragLin * relVz + dragQuad * Math.abs(relVz) * relVz);

    // Mooring tether spring-damper pulling back toward (anchorX, anchorZ).
    const dx = pos.x - mark.anchorX;
    const dz = pos.z - mark.anchorZ;
    const dist = Math.hypot(dx, dz);
    let fTetherX = -mark.tetherStiffnessNpm * dx - mark.tetherDampingNspm * vel.x;
    let fTetherZ = -mark.tetherStiffnessNpm * dz - mark.tetherDampingNspm * vel.z;
    if (dist > mark.tetherLengthM && dist > 1e-6) {
      const overshoot = dist - mark.tetherLengthM;
      const snubber = mark.tetherStiffnessNpm * 6 * overshoot;
      fTetherX -= (dx / dist) * snubber;
      fTetherZ -= (dz / dist) * snubber;
    }

    force.x = fDragX + fTetherX;
    force.y = fBuoyY + fHeaveDampY;
    force.z = fDragZ + fTetherZ;

    // 3D righting torque aligning +Y with damped wave surface normal.
    quat.set(rot.x, rot.y, rot.z, rot.w);
    currentUp.set(0, 1, 0).applyQuaternion(quat);
    targetUp.set(-water.slopeX * tiltFollow, 1, -water.slopeZ * tiltFollow).normalize();
    rightingAxis.crossVectors(currentUp, targetUp);
    const kRighting = weightN * (isBoatHull ? 1.1 : 0.65);
    const cAngular = mass * (isBoatHull ? 3.8 : 0.9);
    torque.x = rightingAxis.x * kRighting - angvel.x * cAngular;
    torque.z = rightingAxis.z * kRighting - angvel.z * cAngular;

    if (isBoatHull) {
      // Gentle bow-anchor yaw station-keeping so the committee launch holds its start-line heading.
      currentForward.set(0, 0, -1).applyQuaternion(quat);
      const fwdLen = Math.hypot(currentForward.x, currentForward.z);
      const yawCrossY =
        fwdLen > 1e-4
          ? (currentForward.z * targetForwardX - currentForward.x * targetForwardZ) / fwdLen
          : 0;
      const kYaw = weightN * 0.45;
      const cYaw = mass * 5.5;
      torque.y = rightingAxis.y * kRighting + yawCrossY * kYaw - angvel.y * cYaw;
    } else {
      torque.y = rightingAxis.y * kRighting - angvel.y * (cAngular * 0.5);
    }

    body.resetForces(false);
    body.resetTorques(false);
    body.addForce(force, true);
    body.addTorque(torque, true);
  }

  function handleCollisionEnter(buoyBody: RapierRigidBody, payload: CollisionEnterPayload): void {
    const otherData = payload.other.rigidBodyObject?.userData as PhysicsUserData | undefined;
    if (otherData?.collisionRole !== "vessel") return;

    const timestampSec = simClock.timeSec;
    if (timestampSec - lastCollisionTimeSec < COLLISION_COOLDOWN_SEC) return;
    lastCollisionTimeSec = timestampSec;

    const bv = buoyBody.linvel();
    const vv = payload.other.rigidBody?.linvel();
    const live = telemetryChannel.getLiveFrame();
    const impactSpeedMps = vv
      ? Math.hypot(vv.x - bv.x, vv.y - bv.y, vv.z - bv.z)
      : Math.hypot(live.vx - bv.x, live.vy - bv.y, live.vz - bv.z);
    const pos = buoyBody.translation();

    collisionChannel.pushFields("buoy", mark.id, impactSpeedMps, timestampSec, pos.x, pos.z);
  }

  return { reset, step, handleCollisionEnter };
}

function MarkGlbVisual({ url }: { readonly url: MarkModelUrl }) {
  const { scene } = useGLTF(url, false, false);
  const cloned = useMemo(() => scene.clone(), [scene]);
  return <primitive object={cloned} />;
}

function ProceduralBuoyFallback({ mark }: { readonly mark: CourseMarkSpec }) {
  const geometry = useMemo(() => resolveCourseMarkPhysicsGeometry(mark), [mark]);
  if (geometry.kind === "boat-hull") {
    const { x, y, z } = geometry.halfExtents;
    return (
      <group>
        <mesh position={[0, geometry.centerY, 0]} castShadow>
          <boxGeometry args={[x * 2, y * 1.4, z * 2]} />
          <meshStandardMaterial color="#eef2f6" roughness={0.25} metalness={0.05} />
        </mesh>
        <mesh position={[0, y * 1.65, -z * 0.05]} castShadow>
          <boxGeometry args={[x * 1.25, y * 1.15, z * 0.65]} />
          <meshStandardMaterial color={mark.color ?? "#f97316"} roughness={0.35} metalness={0.05} />
        </mesh>
      </group>
    );
  }
  return (
    <mesh position={[0, geometry.centerY, 0]} castShadow>
      <cylinderGeometry
        args={[geometry.radius * 0.65, geometry.radius, geometry.halfHeight * 2, 16]}
      />
      <meshStandardMaterial color={mark.color ?? "#f97316"} roughness={0.45} metalness={0.1} />
    </mesh>
  );
}

interface Props {
  readonly mark: CourseMarkSpec;
  readonly simClock: SimClock;
}

/**
 * Dynamic Rapier rigid-body course mark moored to `(anchorX, anchorZ)` with live wave buoyancy,
 * spring-damper mooring tether, righting torque, role-routed 3D `.glb` geometry, and real
 * collision events into `collisionChannel`.
 */
export function TetheredBuoyBody({ mark, simClock }: Props) {
  const bodyRef = useRef<RapierRigidBody>(null);
  const controller = useMemo(() => createBuoyController(mark, simClock), [mark, simClock]);
  const geometry = useMemo(() => resolveCourseMarkPhysicsGeometry(mark), [mark]);
  const modelUrl = resolveMarkModelUrl(mark.role);
  const initialYawRad = resolveMarkThreeYawRad(mark);

  const userData = useMemo<PhysicsUserData>(
    () => ({ collisionRole: "buoy", targetId: mark.id }),
    [mark.id],
  );

  useEffect(() => {
    if (bodyRef.current) controller.reset(bodyRef.current);
    return useAppStore.subscribe((state, previous) => {
      if (state.simResetVersion !== previous.simResetVersion && bodyRef.current) {
        controller.reset(bodyRef.current);
      }
    });
  }, [controller]);

  useBeforePhysicsStep(() => {
    if (bodyRef.current) controller.step(bodyRef.current, useAppStore.getState());
  });

  const handleCollisionEnter = useCallback(
    (payload: CollisionEnterPayload) => {
      if (bodyRef.current) controller.handleCollisionEnter(bodyRef.current, payload);
    },
    [controller],
  );

  const hasDom = typeof document !== "undefined";

  return (
    <RigidBody
      ref={bodyRef}
      name={`physics-buoy-${mark.id}`}
      type="dynamic"
      position={[mark.anchorX, 0, mark.anchorZ]}
      rotation={[0, initialYawRad, 0]}
      colliders={false}
      linearDamping={0}
      angularDamping={0}
      canSleep={false}
      userData={userData}
      onCollisionEnter={handleCollisionEnter}
    >
      {geometry.kind === "boat-hull" ? (
        <CuboidCollider
          args={[geometry.halfExtents.x, geometry.halfExtents.y, geometry.halfExtents.z]}
          position={[0, geometry.centerY, 0]}
          mass={mark.massKg}
          restitution={0.2}
          friction={0.2}
        />
      ) : (
        <CylinderCollider
          args={[geometry.halfHeight, geometry.radius]}
          position={[0, geometry.centerY, 0]}
          mass={mark.massKg}
          restitution={0.35}
          friction={0.15}
        />
      )}
      {hasDom && (
        <ErrorBoundary fallback={<ProceduralBuoyFallback mark={mark} />}>
          <Suspense fallback={<ProceduralBuoyFallback mark={mark} />}>
            <MarkGlbVisual url={modelUrl} />
          </Suspense>
        </ErrorBoundary>
      )}
    </RigidBody>
  );
}
