import { Suspense, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  Physics,
  RigidBody,
  useAfterPhysicsStep,
  useBeforePhysicsStep,
  type RapierRigidBody,
} from "@react-three/rapier";
import { Euler, Quaternion, type QuaternionLike } from "three";
import {
  BOAT_RIG_DIMENSIONS,
  DEFAULT_CONTROL_INPUTS,
  createNeutralTelemetryFrame,
  type MutableTelemetryFrame,
  type SailboatPoseSnapshot,
  type Vec3,
} from "@/contracts";
import {
  BOAT_INERTIA_DIAGONAL,
  computeAutopilotRudder,
  createAttitudeConverter,
  createSailboatPhysicsModel,
  createWaveFieldSampler,
  createWindModel,
  normalizeAngle2Pi,
} from "@/domain";
import { recordingBuffer, telemetryChannel, useAppStore, type AppState } from "@/store";

const STEP_SEC = 1 / 60;
const TRIM_BLEND = 1 - Math.exp(-STEP_SEC / 0.4);
const RUDDER_SERVO_BLEND = 1 - Math.exp(-STEP_SEC / 0.15);
const ZERO = { x: 0, y: 0, z: 0 };
const attitude = createAttitudeConverter();
const windModel = createWindModel();
const physicsModel = createSailboatPhysicsModel();

export function handoffPose(pose: SailboatPoseSnapshot) {
  const { x, y, z, order } = attitude.toThreeEulerYXZ(pose);
  return {
    translation: { x: pose.x, y: pose.y, z: pose.z },
    rotation: new Quaternion().setFromEuler(new Euler(x, y, z, order)),
    linvel: { x: pose.vx, y: pose.vy, z: pose.vz },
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

function finite(v: Vec3) {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function createSimulation() {
  const readPose = createPoseReader();
  const waves = createWaveFieldSampler();
  const hull = Object.assign(createNeutralTelemetryFrame(), { angularVelocityWorld: ZERO });
  const frame = createNeutralTelemetryFrame();
  // The force model must use the actual sheet angles, not recalculate instantaneous auto trim.
  const sheets = { ...DEFAULT_CONTROL_INPUTS, autoTrim: false };

  function synchronize(body: RapierRigidBody, state: AppState) {
    // No handoff pose means a start at the origin. Reading that from the store, not from a version
    // change, honors a reset requested before this body existed (Rapier loads behind Suspense).
    const atOrigin = state.handoffPose === null;
    if (atOrigin) telemetryChannel.reset();
    const live = telemetryChannel.getLiveFrame();
    const pose = handoffPose(state.handoffPose ?? live);
    body.setTranslation(pose.translation, true);
    body.setRotation(pose.rotation, true);
    body.setLinvel(pose.linvel, true);
    body.setAngvel(ZERO, true);
    body.resetForces(false);
    body.resetTorques(false);
    // The store snapshot holds only the pose. Time and trim belong to the same live frame.
    frame.timestampSec = live.timestampSec;
    sheets.mainSailAngleRad = live.mainSailAngleRad;
    sheets.jibSailAngleRad = live.jibSailAngleRad;
    sheets.rudderAngleRad = state.controls.rudderAngleRad;
    if (atOrigin) publish(body, state);
  }

  function beforeStep(body: RapierRigidBody, { wind, seaState, controls, autopilot }: AppState) {
    const velocity = body.linvel();
    readPose(hull, body.translation(), body.rotation(), velocity);
    hull.angularVelocityWorld = body.angvel();
    hull.timestampSec = frame.timestampSec;
    const target = controls.autoTrim
      ? windModel.computeAutoSailTrim(
          windModel.computeApparentWind(wind, velocity, hull.headingRad).apparentWindAngleRad,
        )
      : controls;
    sheets.mainSailAngleRad += (target.mainSailAngleRad - sheets.mainSailAngleRad) * TRIM_BLEND;
    sheets.jibSailAngleRad += (target.jibSailAngleRad - sheets.jibSailAngleRad) * TRIM_BLEND;
    if (autopilot.mode !== "off") {
      const targetRudder = computeAutopilotRudder(hull, wind, autopilot);
      sheets.rudderAngleRad += (targetRudder - sheets.rudderAngleRad) * RUDDER_SERVO_BLEND;
    } else {
      sheets.rudderAngleRad = controls.rudderAngleRad;
    }

    const { forceWorld, torqueWorld } = physicsModel.computeForces(
      hull,
      wind,
      seaState,
      sheets,
      waves,
    );
    if (!finite(forceWorld) || !finite(torqueWorld)) throw new RangeError("Non-finite hull load");
    body.resetForces(false);
    body.resetTorques(false);
    body.addForce(forceWorld, true);
    body.addTorque(torqueWorld, true);
    frame.timestampSec += STEP_SEC;
  }

  function publish(body: RapierRigidBody, { wind, seaState, isRecording }: AppState) {
    const velocity = body.linvel();
    readPose(frame, body.translation(), body.rotation(), velocity);
    frame.sogMps = Math.hypot(frame.vx, frame.vz);
    frame.cogRad = frame.sogMps === 0 ? 0 : normalizeAngle2Pi(Math.atan2(frame.vx, -frame.vz));
    const apparent = windModel.computeApparentWind(wind, velocity, frame.headingRad);
    frame.trueWindSpeedMps = wind.trueWindSpeedMps;
    frame.trueWindDirRad = wind.trueWindDirRad;
    frame.apparentWindSpeedMps = apparent.apparentWindSpeedMps;
    frame.apparentWindAngleRad = apparent.apparentWindAngleRad;
    frame.mainSailAngleRad = sheets.mainSailAngleRad;
    frame.jibSailAngleRad = sheets.jibSailAngleRad;
    frame.rudderAngleRad = sheets.rudderAngleRad;
    frame.waveHeightM = waves.sample(frame.x, frame.z, frame.timestampSec, seaState).elevationM;
    telemetryChannel.publishFrame(frame);
    if (isRecording && recordingBuffer.isRecording()) recordingBuffer.recordFrame(frame);
  }

  return { synchronize, beforeStep, publish };
}

function SimulationBody() {
  const bodyRef = useRef<RapierRigidBody>(null);
  const simulation = useMemo(() => createSimulation(), []);

  // Rapier creates and positions the body in its child effects. Synchronize after those run.
  useEffect(() => {
    const body = bodyRef.current!;
    body.setAdditionalMassProperties(
      BOAT_RIG_DIMENSIONS.displacementKg,
      ZERO,
      BOAT_INERTIA_DIAGONAL,
      { ...ZERO, w: 1 },
      true,
    );
    body.recomputeMassPropertiesFromColliders();
    const initial = useAppStore.getState();
    if (initial.mode === "simulation") simulation.synchronize(body, initial);
    return useAppStore.subscribe((state, previous) => {
      if (state.mode !== "simulation") return;
      if (previous.mode !== "simulation" || state.simResetVersion !== previous.simResetVersion)
        simulation.synchronize(body, state);
    });
  }, [simulation]);

  useBeforePhysicsStep(() => {
    const state = useAppStore.getState();
    if (state.mode === "simulation" && bodyRef.current)
      simulation.beforeStep(bodyRef.current, state);
  });
  useAfterPhysicsStep(() => {
    const state = useAppStore.getState();
    if (state.mode === "simulation" && bodyRef.current) simulation.publish(bodyRef.current, state);
  });

  return (
    <RigidBody
      ref={bodyRef}
      type="dynamic"
      colliders={false}
      linearDamping={0}
      angularDamping={0}
      canSleep={false}
    />
  );
}

const getMode = () => useAppStore.getState().mode;

export function PhysicsRig() {
  const mode = useSyncExternalStore(useAppStore.subscribe, getMode);
  return (
    <Suspense fallback={null}>
      <Physics
        paused={mode !== "simulation"}
        gravity={[0, -9.80665, 0]}
        timeStep={STEP_SEC}
        updatePriority={-2}
        interpolate={false}
      >
        <SimulationBody />
      </Physics>
    </Suspense>
  );
}
