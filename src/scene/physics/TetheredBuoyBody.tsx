import { Suspense, useCallback, useEffect, useMemo, useRef } from "react";
import { useGLTF } from "@react-three/drei";
import {
  CylinderCollider,
  RigidBody,
  useBeforePhysicsStep,
  type CollisionEnterPayload,
  type RapierRigidBody,
} from "@react-three/rapier";
import { Quaternion, Vector3 } from "three";
import { GRAVITY_MPS2, type CourseMarkSpec } from "@/contracts";
import { createWaveFieldSampler, evaluateCurrentVector, type WaveSlopeTarget } from "@/domain";
import { collisionChannel, telemetryChannel, useAppStore, type AppState } from "@/store";
import { ErrorBoundary } from "../ErrorBoundary";

const MODEL_URL = "/models/buoy.glb";
const ZERO = { x: 0, y: 0, z: 0 };
const IDENTITY_QUAT = { x: 0, y: 0, z: 0, w: 1 };
/** A ballasted racing buoy leans with wave slope without lying flat on it. */
const WAVE_TILT_FOLLOW = 0.8;
/** Minimum sim-time gap between collision events emitted for the same buoy. */
const COLLISION_COOLDOWN_SEC = 0.35;

export interface PhysicsUserData {
  readonly collisionRole?: "vessel" | "buoy" | "dock" | "breakwater" | "boundary";
  readonly targetId?: string;
}

export interface SimClock {
  timeSec: number;
}

function createBuoyController(mark: CourseMarkSpec, simClock: SimClock) {
  const waves = createWaveFieldSampler();
  const water: Required<WaveSlopeTarget> = {
    elevationM: 0,
    slopeX: 0,
    slopeZ: 0,
    orbitalVelocity: { x: 0, y: 0, z: 0 },
    crestFactor: 0,
  };
  const quat = new Quaternion();
  const currentUp = new Vector3();
  const targetUp = new Vector3();
  const rightingAxis = new Vector3();
  const force = { x: 0, y: 0, z: 0 };
  const torque = { x: 0, y: 0, z: 0 };
  const currentVel = { x: 0, y: 0, z: 0 };
  let lastCollisionTimeSec = Number.NEGATIVE_INFINITY;

  function reset(body: RapierRigidBody): void {
    body.setTranslation({ x: mark.anchorX, y: 0, z: mark.anchorZ }, true);
    body.setRotation(IDENTITY_QUAT, true);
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

    // Horizontal water drag (relative to steady ocean current).
    evaluateCurrentVector(state.current, currentVel);
    const relVx = vel.x - currentVel.x;
    const relVz = vel.z - currentVel.z;
    const dragLin = 35 * submersion;
    const dragQuad = 70 * submersion;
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

    // 3D righting torque aligning buoy +Y with damped wave surface normal.
    quat.set(rot.x, rot.y, rot.z, rot.w);
    currentUp.set(0, 1, 0).applyQuaternion(quat);
    targetUp.set(-water.slopeX * WAVE_TILT_FOLLOW, 1, -water.slopeZ * WAVE_TILT_FOLLOW).normalize();
    rightingAxis.crossVectors(currentUp, targetUp);
    const kRighting = weightN * 0.65;
    const cAngular = mass * 0.9;
    torque.x = rightingAxis.x * kRighting - angvel.x * cAngular;
    torque.y = rightingAxis.y * kRighting - angvel.y * (cAngular * 0.5);
    torque.z = rightingAxis.z * kRighting - angvel.z * cAngular;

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

function BuoyGlbVisual() {
  const { scene } = useGLTF(MODEL_URL, false, false);
  const cloned = useMemo(() => scene.clone(), [scene]);
  return <primitive object={cloned} />;
}

function ProceduralBuoyFallback({ mark }: { readonly mark: CourseMarkSpec }) {
  const halfH = mark.heightM * 0.5;
  return (
    <mesh position={[0, halfH * 0.35, 0]} castShadow>
      <cylinderGeometry
        args={[mark.collisionRadiusM * 0.65, mark.collisionRadiusM, mark.heightM, 16]}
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
 * Dynamic Rapier rigid-body buoy moored to `(anchorX, anchorZ)` with live wave buoyancy,
 * spring-damper mooring tether, righting torque, and real collision events into `collisionChannel`.
 */
export function TetheredBuoyBody({ mark, simClock }: Props) {
  const bodyRef = useRef<RapierRigidBody>(null);
  const controller = useMemo(() => createBuoyController(mark, simClock), [mark, simClock]);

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

  const halfHeight = mark.heightM * 0.5;
  const hasDom = typeof document !== "undefined";

  return (
    <RigidBody
      ref={bodyRef}
      name={`physics-buoy-${mark.id}`}
      type="dynamic"
      position={[mark.anchorX, 0, mark.anchorZ]}
      colliders={false}
      linearDamping={0}
      angularDamping={0}
      canSleep={false}
      userData={userData}
      onCollisionEnter={handleCollisionEnter}
    >
      <CylinderCollider
        args={[halfHeight, mark.collisionRadiusM]}
        position={[0, halfHeight * 0.35, 0]}
        mass={mark.massKg}
        restitution={0.35}
        friction={0.15}
      />
      {hasDom && (
        <ErrorBoundary fallback={<ProceduralBuoyFallback mark={mark} />}>
          <Suspense fallback={<ProceduralBuoyFallback mark={mark} />}>
            <BuoyGlbVisual />
          </Suspense>
        </ErrorBoundary>
      )}
    </RigidBody>
  );
}
