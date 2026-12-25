import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CapsuleCollider,
  CuboidCollider,
  Physics,
  RigidBody,
  useAfterPhysicsStep,
  useBeforePhysicsStep,
  type CollisionEnterPayload,
  type RapierRigidBody,
} from "@react-three/rapier";
import {
  DEFAULT_CONTROL_INPUTS,
  DEFAULT_WIND_PARAMS,
  DEFAULT_WIND_VARIATION,
  GRAVITY_MPS2,
  createNeutralTelemetryFrame,
  type AppMode,
  type CollisionKind,
  type CurrentParams,
  type HarborObstacleSpec,
  type ReefLevel,
  type Vec3,
  type VesselProfile,
  type WindFieldParams,
} from "@/contracts";
import {
  createAutopilotController,
  createMutableForceTorqueResult,
  createSailboatPhysicsModel,
  createWaveFieldSampler,
  createWindModel,
  evaluateWindAt,
  getVesselProfile,
  isOutOfCourseBounds,
  normalizeAngle2Pi,
} from "@/domain";
import {
  collisionChannel,
  multiVesselChannel,
  recordingBuffer,
  telemetryChannel,
  useAppStore,
  type AppState,
} from "@/store";
import {
  clearMultiVesselStepper,
  createMultiVesselStepperState,
  stepMultiVesselTracks,
} from "../drivers/multiVesselStepper";
import { TetheredBuoyBody, type PhysicsUserData, type SimClock } from "./TetheredBuoyBody";
import { createPoseReader, estimateAngularVelocityFromHistory, handoffPose } from "./poseHandoff";
import { gamepadHelmInput } from "./useGamepadHelm";
import { MAX_JIB_SAIL_RAD, MAX_MAIN_SAIL_RAD } from "./useKeyboardHelm";

const STEP_SEC = 1 / 60;
const TRIM_BLEND = 1 - Math.exp(-STEP_SEC / 0.4);
const RUDDER_SERVO_BLEND = 1 - Math.exp(-STEP_SEC / 0.15);
const OBSTACLE_COLLISION_COOLDOWN_SEC = 0.35;
const BOUNDARY_COLLISION_COOLDOWN_SEC = 6.0;
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const IDENTITY_QUAT = { x: 0, y: 0, z: 0, w: 1 };

const windModel = createWindModel();
const physicsModel = createSailboatPhysicsModel();

type MutableWindFieldParams = {
  -readonly [K in keyof WindFieldParams]: WindFieldParams[K];
};

function isPhysicsMode(mode: AppMode): boolean {
  return mode === "simulation" || mode === "training";
}

function finite(v: Vec3): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function createSimulation(simClock: SimClock) {
  const readPose = createPoseReader();
  const waves = createWaveFieldSampler();
  const autopilotController = createAutopilotController();
  const hullAngvel = { x: 0, y: 0, z: 0 };
  const hull = Object.assign(createNeutralTelemetryFrame(), { angularVelocityWorld: hullAngvel });
  const frame = createNeutralTelemetryFrame();
  // The force model must use the actual sheet angles, not recalculate instantaneous auto trim.
  const sheets = { ...DEFAULT_CONTROL_INPUTS, autoTrim: false };
  const forceResult = createMutableForceTorqueResult();
  const windField: MutableWindFieldParams = {
    ...DEFAULT_WIND_PARAMS,
    ...DEFAULT_WIND_VARIATION,
  };
  const localWind = { trueWindSpeedMps: 0, trueWindDirRad: 0 };
  const apparent = { apparentWindSpeedMps: 0, apparentWindAngleRad: 0 };
  const autoTrimTarget = { mainSailAngleRad: 0, jibSailAngleRad: 0 };
  const waveSample = { elevationM: 0, slopeX: 0, slopeZ: 0 };
  const boatPosXZ = { x: 0, z: 0 };
  const fleetStepper = createMultiVesselStepperState();
  let runStartTimeSec = 0;
  let lastBoundaryEventSec = Number.NEGATIVE_INFINITY;
  let lastStoreMainSailRad = DEFAULT_CONTROL_INPUTS.mainSailAngleRad;
  let lastStoreJibSailRad = DEFAULT_CONTROL_INPUTS.jibSailAngleRad;
  let manualMainTargetRad = DEFAULT_CONTROL_INPUTS.mainSailAngleRad;
  let manualJibTargetRad = DEFAULT_CONTROL_INPUTS.jibSailAngleRad;
  const hydroOptions: {
    vessel: VesselProfile;
    current: CurrentParams;
    reefLevel: ReefLevel;
  } = {
    vessel: getVesselProfile("racer-11m"),
    current: { speedMps: 0, setDirRad: 0 },
    reefLevel: 0,
  };

  function copyWindField(state: AppState): void {
    windField.trueWindSpeedMps = state.wind.trueWindSpeedMps;
    windField.trueWindDirRad = state.wind.trueWindDirRad;
    windField.gustAmplitudeMps = state.windVariation.gustAmplitudeMps;
    windField.gustPeriodSec = state.windVariation.gustPeriodSec;
    windField.shiftAmplitudeRad = state.windVariation.shiftAmplitudeRad;
    windField.shiftPeriodSec = state.windVariation.shiftPeriodSec;
    windField.seed = state.windVariation.seed;
  }

  function synchronize(body: RapierRigidBody, state: AppState): void {
    autopilotController.reset();
    // No handoff pose means a start at the origin. Reading that from the store, not from a version
    // change, honors a reset requested before this body existed (Rapier loads behind Suspense).
    const atOrigin = state.handoffPose === null;
    if (atOrigin) telemetryChannel.reset();
    const live = telemetryChannel.getLiveFrame();
    const sourcePose = state.handoffPose ?? live;
    const pose = handoffPose(sourcePose);
    const handoffAngvel = atOrigin
      ? ZERO
      : (state.handoffPose?.angularVelocityWorld ??
        estimateAngularVelocityFromHistory(telemetryChannel));

    body.setTranslation(pose.translation, true);
    body.setRotation(pose.rotation, true);
    body.setLinvel(pose.linvel, true);
    body.setAngvel(handoffAngvel, true);
    body.resetForces(false);
    body.resetTorques(false);

    frame.timestampSec = live.timestampSec;
    simClock.timeSec = live.timestampSec;
    runStartTimeSec = frame.timestampSec;
    lastBoundaryEventSec = Number.NEGATIVE_INFINITY;
    sheets.mainSailAngleRad = atOrigin
      ? live.mainSailAngleRad
      : (state.handoffPose?.mainSailAngleRad ?? live.mainSailAngleRad);
    sheets.jibSailAngleRad = atOrigin
      ? live.jibSailAngleRad
      : (state.handoffPose?.jibSailAngleRad ?? live.jibSailAngleRad);
    lastStoreMainSailRad = state.controls.mainSailAngleRad;
    lastStoreJibSailRad = state.controls.jibSailAngleRad;
    manualMainTargetRad = state.controls.mainSailAngleRad;
    manualJibTargetRad = state.controls.jibSailAngleRad;

    if (atOrigin) {
      sheets.rudderAngleRad = state.controls.rudderAngleRad;
      publish(body, state);
    } else {
      const handoffRudder = state.handoffPose?.rudderAngleRad ?? live.rudderAngleRad;
      sheets.rudderAngleRad = handoffRudder;
      // Runs inside useEffect / store subscription (never inside useFrame) so manual helm starts smoothly.
      if (Math.abs(handoffRudder - state.controls.rudderAngleRad) > 1e-6) {
        useAppStore.getState().setControls({ rudderAngleRad: handoffRudder });
      }
      stepMultiVesselTracks(
        fleetStepper,
        multiVesselChannel,
        state.datasetRegistry,
        state.comparisonTracks,
        state.ghostDatasetId,
        null,
        0,
        0,
        "start",
      );
    }
  }

  function beforeStep(body: RapierRigidBody, state: AppState): void {
    const velocity = body.linvel();
    const angvel = body.angvel();
    readPose(hull, body.translation(), body.rotation(), velocity);
    hullAngvel.x = angvel.x;
    hullAngvel.y = angvel.y;
    hullAngvel.z = angvel.z;
    hull.timestampSec = frame.timestampSec;

    copyWindField(state);
    evaluateWindAt(windField, hull.timestampSec, hull.x, hull.z, localWind);

    if (state.controls.mainSailAngleRad !== lastStoreMainSailRad) {
      lastStoreMainSailRad = state.controls.mainSailAngleRad;
      manualMainTargetRad = state.controls.mainSailAngleRad;
    }
    if (state.controls.jibSailAngleRad !== lastStoreJibSailRad) {
      lastStoreJibSailRad = state.controls.jibSailAngleRad;
      manualJibTargetRad = state.controls.jibSailAngleRad;
    }

    if (state.controls.autoTrim) {
      windModel.computeApparentWind(localWind, velocity, hull.headingRad, apparent);
      windModel.computeAutoSailTrim(apparent.apparentWindAngleRad, autoTrimTarget);
      sheets.mainSailAngleRad +=
        (autoTrimTarget.mainSailAngleRad - sheets.mainSailAngleRad) * TRIM_BLEND;
      sheets.jibSailAngleRad +=
        (autoTrimTarget.jibSailAngleRad - sheets.jibSailAngleRad) * TRIM_BLEND;
      manualMainTargetRad = state.controls.mainSailAngleRad;
      manualJibTargetRad = state.controls.jibSailAngleRad;
    } else {
      if (gamepadHelmInput.connected && gamepadHelmInput.mainTrimDeltaRad !== 0) {
        manualMainTargetRad = Math.max(
          -MAX_MAIN_SAIL_RAD,
          Math.min(MAX_MAIN_SAIL_RAD, manualMainTargetRad + gamepadHelmInput.mainTrimDeltaRad),
        );
      }
      if (gamepadHelmInput.connected && gamepadHelmInput.jibTrimDeltaRad !== 0) {
        manualJibTargetRad = Math.max(
          -MAX_JIB_SAIL_RAD,
          Math.min(MAX_JIB_SAIL_RAD, manualJibTargetRad + gamepadHelmInput.jibTrimDeltaRad),
        );
      }
      sheets.mainSailAngleRad += (manualMainTargetRad - sheets.mainSailAngleRad) * TRIM_BLEND;
      sheets.jibSailAngleRad += (manualJibTargetRad - sheets.jibSailAngleRad) * TRIM_BLEND;
    }

    if (gamepadHelmInput.connected && gamepadHelmInput.hasRudderInput) {
      autopilotController.reset();
      sheets.rudderAngleRad +=
        (gamepadHelmInput.rudderAngleRad - sheets.rudderAngleRad) * RUDDER_SERVO_BLEND;
    } else if (state.autopilot.mode !== "off") {
      const targetRudder = autopilotController.computeRudder(
        hull,
        localWind,
        state.autopilot,
        STEP_SEC,
      );
      sheets.rudderAngleRad += (targetRudder - sheets.rudderAngleRad) * RUDDER_SERVO_BLEND;
    } else {
      autopilotController.reset();
      sheets.rudderAngleRad = state.controls.rudderAngleRad;
    }

    hydroOptions.vessel = getVesselProfile(state.vesselProfileId);
    hydroOptions.current = state.current;
    hydroOptions.reefLevel = state.reefLevel;

    physicsModel.computeForcesInto(
      forceResult,
      hull,
      windField,
      state.seaState,
      sheets,
      waves,
      hydroOptions,
    );
    if (!finite(forceResult.forceWorld) || !finite(forceResult.torqueWorld)) {
      throw new RangeError("Non-finite hull load");
    }
    body.resetForces(false);
    body.resetTorques(false);
    body.addForce(forceResult.forceWorld, true);
    body.addTorque(forceResult.torqueWorld, true);
    frame.timestampSec += STEP_SEC;
    simClock.timeSec = frame.timestampSec;
  }

  function publish(body: RapierRigidBody, state: AppState): void {
    const velocity = body.linvel();
    readPose(frame, body.translation(), body.rotation(), velocity);
    frame.sogMps = Math.hypot(frame.vx, frame.vz);
    frame.cogRad = frame.sogMps === 0 ? 0 : normalizeAngle2Pi(Math.atan2(frame.vx, -frame.vz));

    copyWindField(state);
    evaluateWindAt(windField, frame.timestampSec, frame.x, frame.z, localWind);
    windModel.computeApparentWind(localWind, velocity, frame.headingRad, apparent);

    frame.trueWindSpeedMps = localWind.trueWindSpeedMps;
    frame.trueWindDirRad = localWind.trueWindDirRad;
    frame.apparentWindSpeedMps = apparent.apparentWindSpeedMps;
    frame.apparentWindAngleRad = apparent.apparentWindAngleRad;
    frame.mainSailAngleRad = sheets.mainSailAngleRad;
    frame.jibSailAngleRad = sheets.jibSailAngleRad;
    frame.rudderAngleRad = sheets.rudderAngleRad;
    waves.sampleInto(waveSample, frame.x, frame.z, frame.timestampSec, state.seaState);
    frame.waveHeightM = waveSample.elevationM;

    telemetryChannel.publishFrame(frame);
    if (state.isRecording && recordingBuffer.isRecording()) {
      recordingBuffer.recordFrame(frame);
    }

    boatPosXZ.x = frame.x;
    boatPosXZ.z = frame.z;
    if (
      isOutOfCourseBounds(boatPosXZ, state.activeCourse) &&
      frame.timestampSec - lastBoundaryEventSec >= BOUNDARY_COLLISION_COOLDOWN_SEC
    ) {
      lastBoundaryEventSec = frame.timestampSec;
      collisionChannel.pushFields(
        "boundary",
        state.activeCourse.id,
        frame.sogMps,
        frame.timestampSec,
        frame.x,
        frame.z,
      );
    }

    const elapsedRunSec = Math.max(0, frame.timestampSec - runStartTimeSec);
    stepMultiVesselTracks(
      fleetStepper,
      multiVesselChannel,
      state.datasetRegistry,
      state.comparisonTracks,
      state.ghostDatasetId,
      null,
      elapsedRunSec,
      0,
      "start",
    );
  }

  function clearFleet(): void {
    clearMultiVesselStepper(fleetStepper, multiVesselChannel);
  }

  return { synchronize, beforeStep, publish, clearFleet };
}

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

function computeHullColliderGeometry(vessel: VesselProfile) {
  const { loaM, beamM, draftM, freeboardM } = vessel.dimensions;
  const hullRadius = Math.min(beamM * 0.48, 1.8);
  const hullHalfLength = Math.max(0.25, loaM * 0.5 - hullRadius);
  const hullCenterY = freeboardM * 0.15;
  const keelHalfWidth = Math.max(0.12, beamM * 0.08);
  const keelHalfHeight = Math.max(0.2, draftM * 0.45);
  const keelHalfLength = Math.max(0.35, loaM * 0.14);
  const keelCenterY = -draftM * 0.5;
  return {
    hullRadius,
    hullHalfLength,
    hullCenterY,
    keelHalfWidth,
    keelHalfHeight,
    keelHalfLength,
    keelCenterY,
  };
}

function FixedHarborObstacle({ obstacle }: { readonly obstacle: HarborObstacleSpec }) {
  const collisionRole: CollisionKind = obstacle.kind === "breakwater" ? "breakwater" : "dock";
  const userData = useMemo<PhysicsUserData>(
    () => ({ collisionRole, targetId: obstacle.id }),
    [collisionRole, obstacle.id],
  );
  return (
    <RigidBody
      name={`physics-obstacle-${obstacle.id}`}
      type="fixed"
      position={[obstacle.center.x, obstacle.center.y, obstacle.center.z]}
      rotation={[0, -obstacle.yawRad, 0]}
      colliders={false}
      userData={userData}
    >
      <CuboidCollider
        args={[obstacle.halfExtents.x, obstacle.halfExtents.y, obstacle.halfExtents.z]}
        restitution={0.2}
        friction={0.4}
      />
    </RigidBody>
  );
}

function SimulationBody({ simClock }: { readonly simClock: SimClock }) {
  const bodyRef = useRef<RapierRigidBody>(null);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const vessel = getVesselProfile(vesselProfileId);
  const simulation = useMemo(() => createSimulation(simClock), [simClock]);
  const lastObstacleHitRef = useRef<Map<string, number>>(new Map());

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
        lastObstacleHitRef.current.clear();
        simulation.synchronize(body, state);
      }
    });
    return () => {
      unsubscribe();
      simulation.clearFleet();
    };
  }, [simulation]);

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
      const prevTime = lastObstacleHitRef.current.get(targetId) ?? Number.NEGATIVE_INFINITY;
      if (now - prevTime < OBSTACLE_COLLISION_COOLDOWN_SEC) return;
      lastObstacleHitRef.current.set(targetId, now);

      const bv = body.linvel();
      const ov = payload.other.rigidBody?.linvel();
      const postImpactSpeed = ov
        ? Math.hypot(bv.x - ov.x, bv.y - ov.y, bv.z - ov.z)
        : Math.hypot(bv.x, bv.y, bv.z);
      const impactSpeed = Math.max(postImpactSpeed, telemetryChannel.getLiveFrame().sogMps);
      const pos = body.translation();
      collisionChannel.pushFields(role, targetId, impactSpeed, now, pos.x, pos.z);
    },
    [simClock],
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
