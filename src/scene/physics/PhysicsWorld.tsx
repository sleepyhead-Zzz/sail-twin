import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CapsuleCollider,
  CuboidCollider,
  CylinderCollider,
  Physics,
  RigidBody,
  useAfterPhysicsStep,
  useBeforePhysicsStep,
  type CollisionEnterPayload,
  type RapierRigidBody,
} from "@react-three/rapier";
import {
  GRAVITY_MPS2,
  type CollisionKind,
  type HarborObstacleSpec,
  type Vec3,
  type VesselProfile,
} from "@/contracts";
import {
  computeHullColliderGeometry,
  getChannelPostCollisionRadiusM,
  getObstacleCollisionPaddingM,
  getVesselProfile,
} from "@/domain";
import { collisionChannel, telemetryChannel, useAppStore } from "@/store";
import { TetheredBuoyBody, type PhysicsUserData, type SimClock } from "./TetheredBuoyBody";
import { STEP_SEC, ZERO, createSimulation, isPhysicsMode } from "./simulationStepper";

const OBSTACLE_COLLISION_COOLDOWN_SEC = 0.35;
/** Collider top for floating docks, above the hull's widest line on a 3 m wave crest. */
const MIN_DOCK_COLLIDER_TOP_M = 2.4;
const IDENTITY_QUAT = { x: 0, y: 0, z: 0, w: 1 };

function applyVesselMassProperties(body: RapierRigidBody, vessel: VesselProfile): void {
  body.setAdditionalMassProperties(
    vessel.dimensions.displacementKg,
    ZERO,
    vessel.inertiaDiagonal,
    IDENTITY_QUAT,
    true,
  );
  body.recomputeMassPropertiesFromColliders();
}

/** Raises low docks so storm waves cannot lift the hull over their edge onto the deck. */
export function computeObstacleColliderGeometry(obstacle: HarborObstacleSpec) {
  const isDock = obstacle.kind !== "breakwater" && obstacle.kind !== "channel-post";
  const bottomY = obstacle.center.y - obstacle.halfExtents.y;
  const nominalTopY = obstacle.center.y + obstacle.halfExtents.y;
  const topY = isDock ? Math.max(nominalTopY, MIN_DOCK_COLLIDER_TOP_M) : nominalTopY;
  const paddingM = getObstacleCollisionPaddingM(obstacle);
  return {
    halfX: obstacle.halfExtents.x + paddingM,
    halfY: (topY - bottomY) / 2,
    halfZ: obstacle.halfExtents.z + paddingM,
    offsetY: (topY + bottomY) / 2 - obstacle.center.y,
  };
}

function FixedHarborObstacle({ obstacle }: { readonly obstacle: HarborObstacleSpec }) {
  const collisionRole: CollisionKind = obstacle.kind === "breakwater" ? "breakwater" : "dock";
  const userData = useMemo<PhysicsUserData>(
    () => ({ collisionRole, targetId: obstacle.id }),
    [collisionRole, obstacle.id],
  );
  const geom = computeObstacleColliderGeometry(obstacle);
  return (
    <RigidBody
      name={`physics-obstacle-${obstacle.id}`}
      type="fixed"
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
      colliders={false}
      userData={userData}
    >
      {obstacle.kind === "channel-post" ? (
        <CylinderCollider
          args={[geom.halfY, getChannelPostCollisionRadiusM(obstacle)]}
          restitution={0.2}
          friction={0.4}
        />
      ) : (
        <CuboidCollider
          args={[geom.halfX, geom.halfY, geom.halfZ]}
          position={[0, geom.offsetY, 0]}
          restitution={0.2}
          friction={0.4}
        />
      )}
    </RigidBody>
  );
}

function SimulationBody({ simClock }: { readonly simClock: SimClock }) {
  const bodyRef = useRef<RapierRigidBody>(null);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const vessel = getVesselProfile(vesselProfileId);
  const simulation = useMemo(() => createSimulation(simClock), [simClock]);
  const [lastObstacleHit] = useState(() => new Map<string, number>());

  const vesselUserData = useMemo<
    PhysicsUserData & { getMassProperties?: () => { mass: number; inertia: Vec3 } }
  >(
    () => ({
      collisionRole: "vessel",
      targetId: "player",
      getMassProperties: () => {
        const body = bodyRef.current;
        if (!body) return { mass: 0, inertia: ZERO };
        const inertia = body.principalInertia();
        return { mass: body.mass(), inertia: { x: inertia.x, y: inertia.y, z: inertia.z } };
      },
    }),
    [],
  );

  // Re-apply vessel mass and principal inertia whenever the selected VesselProfile changes.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    applyVesselMassProperties(body, vessel);
  }, [vessel]);

  // Rapier creates and positions the body in its child effects. Synchronize after those run.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const initial = useAppStore.getState();
    applyVesselMassProperties(body, getVesselProfile(initial.vesselProfileId));
    if (initial.physicsEngineStatus !== "ready") {
      initial.setPhysicsEngineStatus("ready");
    }
    if (isPhysicsMode(initial.mode)) {
      simulation.synchronize(body, initial);
    }
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (!isPhysicsMode(state.mode)) return;
      if (!isPhysicsMode(previous.mode) || state.simResetVersion !== previous.simResetVersion) {
        lastObstacleHit.clear();
        simulation.synchronize(body, state);
      } else if (
        state.activeCourse !== previous.activeCourse ||
        state.vesselProfileId !== previous.vesselProfileId
      ) {
        simulation.escapeObstacles(body, state);
      }
    });
    return () => {
      unsubscribe();
      simulation.clearFleet();
    };
  }, [simulation, lastObstacleHit]);

  useBeforePhysicsStep(() => {
    const state = useAppStore.getState();
    if (isPhysicsMode(state.mode) && bodyRef.current) {
      simulation.beforeStep(bodyRef.current, state);
    }
  });

  useAfterPhysicsStep(() => {
    const state = useAppStore.getState();
    if (isPhysicsMode(state.mode) && bodyRef.current) {
      simulation.publish(bodyRef.current, state);
    }
  });

  const handleCollisionEnter = useCallback(
    (payload: CollisionEnterPayload) => {
      const otherData = payload.other.rigidBodyObject?.userData as PhysicsUserData | undefined;
      const role = otherData?.collisionRole;
      // TetheredBuoyBody emits "buoy" events directly; boat handles fixed docks/breakwaters/boundaries.
      if (!role || role === "vessel" || role === "buoy") return;
      const body = bodyRef.current;
      if (!body) return;

      const targetId = otherData.targetId ?? role;
      const now = simClock.timeSec;
      const prevTime = lastObstacleHit.get(targetId) ?? Number.NEGATIVE_INFINITY;
      if (now - prevTime < OBSTACLE_COLLISION_COOLDOWN_SEC) return;
      lastObstacleHit.set(targetId, now);

      const bv = body.linvel();
      const ov = payload.other.rigidBody?.linvel();
      const postImpactSpeed = ov
        ? Math.hypot(bv.x - ov.x, bv.y - ov.y, bv.z - ov.z)
        : Math.hypot(bv.x, bv.y, bv.z);
      const impactSpeed = Math.max(postImpactSpeed, telemetryChannel.getLiveFrame().sogMps);
      const pos = body.translation();
      collisionChannel.pushFields(role, targetId, impactSpeed, now, pos.x, pos.z);
    },
    [simClock, lastObstacleHit],
  );

  const colliderGeom = computeHullColliderGeometry(vessel);

  return (
    <RigidBody
      ref={bodyRef}
      name="physics-vessel"
      type="dynamic"
      colliders={false}
      linearDamping={0}
      angularDamping={0}
      canSleep={false}
      ccd={true}
      userData={vesselUserData}
      onCollisionEnter={handleCollisionEnter}
    >
      <CapsuleCollider
        key={`hull-${vessel.id}`}
        args={[colliderGeom.hullHalfLength, colliderGeom.hullRadius]}
        position={[0, colliderGeom.hullCenterY, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        density={0}
        restitution={0.25}
        friction={0.15}
      />
      <CuboidCollider
        key={`keel-${vessel.id}`}
        args={[
          colliderGeom.keelHalfWidth,
          colliderGeom.keelHalfHeight,
          colliderGeom.keelHalfLength,
        ]}
        position={[0, colliderGeom.keelCenterY, 0.2]}
        density={0}
        restitution={0.2}
        friction={0.2}
      />
    </RigidBody>
  );
}

/**
 * Lazy-loaded Rapier 3D physics world.
 * All `@react-three/rapier` imports are strictly confined to this module and `TetheredBuoyBody`.
 */
export default function PhysicsWorld() {
  const mode = useAppStore((state) => state.mode);
  const course = useAppStore((state) => state.activeCourse);
  const [simClock] = useState<SimClock>(() => ({ timeSec: 0 }));
  const paused = !isPhysicsMode(mode);

  return (
    <Physics
      paused={paused}
      gravity={[0, -GRAVITY_MPS2, 0]}
      timeStep={STEP_SEC}
      updatePriority={-2}
      interpolate={false}
    >
      <SimulationBody simClock={simClock} />
      {course.marks.map((mark) => (
        <TetheredBuoyBody key={mark.id} mark={mark} simClock={simClock} />
      ))}
      {course.obstacles.map((obstacle) => (
        <FixedHarborObstacle key={obstacle.id} obstacle={obstacle} />
      ))}
    </Physics>
  );
}
