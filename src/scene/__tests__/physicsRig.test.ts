import { createElement } from "react";
import { act } from "@react-three/fiber";
import { Euler, Group, Mesh, Quaternion, Vector3 } from "three";
import {
  DEFAULT_COURSE_SPEC,
  DEG_TO_RAD,
  GRAVITY_MPS2,
  MAX_RUDDER_RAD,
  createNeutralTelemetryFrame,
  type CollisionEvent,
  type CourseMarkSpec,
  type Vec3,
} from "@/contracts";
import { makeTestDataset } from "@/testHelpers/telemetryFixtures";
import {
  computeOptimalVmgAngles,
  computeTackTargetHeading,
  doesHullOverlapAnyObstacle,
  getCoursePreset,
  getVesselProfile,
  shortestAngleDelta,
} from "@/domain";
import {
  collisionChannel,
  forceChannel,
  multiVesselChannel,
  recordingBuffer,
  telemetryChannel,
  useAppStore,
} from "@/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PhysicsRig,
  createPoseReader,
  estimateAngularVelocityFromHistory,
  handoffPose,
} from "../physics/PhysicsRig";
import { createBuoyController } from "../physics/TetheredBuoyBody";
import { handleHelmKeyDown, nextRudderAngle } from "../physics/useKeyboardHelm";
import { flushMicrotasks, mountHeadlessR3f } from "./helpers/headlessR3f";

const initialState = useAppStore.getInitialState();

afterEach(() => {
  vi.unstubAllGlobals();
  useAppStore.setState(initialState, true);
  telemetryChannel.reset();
  collisionChannel.reset();
  forceChannel.clear();
  multiVesselChannel.clearAll();
  recordingBuffer.clear();
});

describe("replay handoff", () => {
  it("preserves an off-origin pose, a western heading, angular velocity and world velocity through YXZ", () => {
    const source = createNeutralTelemetryFrame({
      x: 175.5,
      y: -0.35,
      z: -320,
      headingRad: 5.83,
      pitchRad: 0.13,
      rollRad: -0.28,
      vx: -2.5,
      vy: 0.35,
      vz: -4,
    });
    const angvel = { x: 0.05, y: -0.22, z: 0.11 };
    const {
      translation,
      rotation,
      linvel,
      angvel: outAngvel,
    } = handoffPose({ ...source, angularVelocityWorld: angvel });
    const angles = new Euler().setFromQuaternion(rotation, "YXZ");
    expect(angles.x).toBeCloseTo(source.pitchRad, 10);
    expect(angles.y).toBeCloseTo(2 * Math.PI - source.headingRad, 10);
    expect(angles.z).toBeCloseTo(-source.rollRad, 10);
    expect(outAngvel).toEqual(angvel);

    const frame = createNeutralTelemetryFrame();
    const readPose = createPoseReader();
    readPose(frame, translation, rotation, linvel);
    for (const key of [
      "x",
      "y",
      "z",
      "vx",
      "vy",
      "vz",
      "headingRad",
      "pitchRad",
      "rollRad",
    ] as const) {
      expect(frame[key]).toBeCloseTo(source[key], 10);
    }
  });

  it("estimates world-frame angular velocity from consecutive replay history frames", () => {
    const dt = 0.05;
    const yawRateRadPerSec = 0.4; // Turning starboard (+heading => -Y world rotation)
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({ timestampSec: 10, headingRad: 0.5 }),
    );
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        timestampSec: 10 + dt,
        headingRad: 0.5 + yawRateRadPerSec * dt,
      }),
    );

    const estimated = estimateAngularVelocityFromHistory(telemetryChannel);
    expect(estimated.y).toBeCloseTo(-yawRateRadPerSec, 2);
    expect(Math.abs(estimated.x)).toBeLessThan(1e-3);
    expect(Math.abs(estimated.z)).toBeLessThan(1e-3);
  });
});

describe("simulation start and Rapier 3D world", () => {
  const MAX_LOAD_ATTEMPTS = 250;
  const LOAD_POLL_MS = 10;

  // Kept in sync across `vi.resetModules()` so cold-start lazy tests stay order-independent
  // without breaking module-graph identity between `PhysicsRig`, lazy `PhysicsWorld`, and `@/store`.
  let sim = {
    Rig: PhysicsRig,
    store: useAppStore,
    telemetry: telemetryChannel,
    collisions: collisionChannel,
    forces: forceChannel,
    fleet: multiVesselChannel,
    recorder: recordingBuffer,
    initial: initialState,
  };

  afterEach(() => {
    vi.doUnmock("../physics/PhysicsWorld");
    sim.store.setState(sim.initial, true);
    sim.telemetry.reset();
    sim.collisions.reset();
    sim.forces.clear();
    sim.fleet.clearAll();
    sim.recorder.clear();
  });

  async function resetPhysicsStack(beforeImport?: () => void) {
    vi.resetModules();
    vi.doUnmock("../physics/PhysicsWorld");
    beforeImport?.();
    const [storeMod, rigMod] = await Promise.all([
      import("@/store"),
      import("../physics/PhysicsRig"),
    ]);
    sim = {
      Rig: rigMod.PhysicsRig,
      store: storeMod.useAppStore,
      telemetry: storeMod.telemetryChannel,
      collisions: storeMod.collisionChannel,
      forces: storeMod.forceChannel,
      fleet: storeMod.multiVesselChannel,
      recorder: storeMod.recordingBuffer,
      initial: storeMod.useAppStore.getInitialState(),
    };
  }

  const replayFrame = createNeutralTelemetryFrame({
    timestampSec: 42,
    x: 175.5,
    z: -320,
    headingRad: 5.83,
    vx: -2.5,
    vz: -4,
  });

  /** Mounts the real lazy PhysicsRig and Rapier on a canvas that never draws. */
  async function mountRig() {
    const mounted = await mountHeadlessR3f(createElement(sim.Rig), { Group, Mesh });
    const vesselObject = () => mounted.scene.getObjectByName("physics-vessel");
    const buoyObject = (id: string) => mounted.scene.getObjectByName(`physics-buoy-${id}`);
    const isLoaded = () => vesselObject() !== undefined;
    return {
      isLoaded,
      sceneChildCount: () => mounted.scene.children.length,
      vesselObject,
      buoyObject,
      hullPosition: () => vesselObject()!.position.toArray(),
      async load() {
        for (let turn = 0; turn < 6 && !isLoaded(); turn++) {
          await act(async () => flushMicrotasks(2));
        }
        for (let attempt = 0; attempt < MAX_LOAD_ATTEMPTS && !isLoaded(); attempt++) {
          await act(() => new Promise<void>((done) => setTimeout(done, LOAD_POLL_MS)));
        }
        if (!isLoaded()) {
          throw new Error(
            `PhysicsRig failed to mount "physics-vessel" after ${MAX_LOAD_ATTEMPTS} attempts (${MAX_LOAD_ATTEMPTS * LOAD_POLL_MS}ms)`,
          );
        }
      },
      advance: mounted.advance,
      unmount: mounted.unmount,
    };
  }

  it("lazy shell does not mount PhysicsWorld in replay or live mode", async () => {
    const physicsWorldImported = vi.fn();
    await resetPhysicsStack(() => {
      vi.doMock("../physics/PhysicsWorld", () => {
        physicsWorldImported();
        return vi.importActual("../physics/PhysicsWorld");
      });
    });
    sim.store.getState().setMode("replay");
    const rig = await mountRig();
    await act(async () => flushMicrotasks(6));
    expect(rig.isLoaded()).toBe(false);
    expect(rig.sceneChildCount()).toBe(0);
    expect(physicsWorldImported).not.toHaveBeenCalled();
    expect(sim.store.getState().physicsEngineStatus).toBe("idle");

    await rig.advance(0.1);
    expect(rig.isLoaded()).toBe(false);
    expect(sim.telemetry.size).toBe(0);

    await act(async () => sim.store.getState().setMode("live"));
    await act(async () => flushMicrotasks(6));
    expect(rig.isLoaded()).toBe(false);
    expect(physicsWorldImported).not.toHaveBeenCalled();
    expect(sim.store.getState().physicsEngineStatus).toBe("idle");
    await rig.unmount();
  });

  it("honors a reset requested before Rapier has loaded and transitions status to ready", async () => {
    let releaseWorld!: () => void;
    const worldGate = new Promise<void>((resolve) => {
      releaseWorld = resolve;
    });
    await resetPhysicsStack(() => {
      vi.doMock("../physics/PhysicsWorld", async () => {
        await worldGate;
        return vi.importActual("../physics/PhysicsWorld");
      });
    });
    sim.telemetry.publishFrame(replayFrame);
    sim.store.getState().setMode("simulation");
    const rig = await mountRig();
    expect(rig.isLoaded()).toBe(false);
    expect(sim.store.getState().physicsEngineStatus).toBe("loading");
    sim.store.getState().requestSimReset();
    releaseWorld();
    await rig.load();

    expect(sim.store.getState().physicsEngineStatus).toBe("ready");
    const { timestampSec, x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz } =
      sim.telemetry.getLiveFrame();
    for (const value of [timestampSec, x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz])
      expect(value).toBeCloseTo(0, 10);
    await rig.advance(0.02);
    const live = sim.telemetry.getLiveFrame();
    expect(live.timestampSec).toBeCloseTo(1 / 60, 10);
    expect(Math.hypot(live.x, live.y, live.z)).toBeLessThan(0.01);
    expect(Math.hypot(live.vx, live.vy, live.vz)).toBeLessThan(0.5);
    await rig.unmount();
  });

  it("continues from the replay pose with smooth rudder and angular velocity handoff", async () => {
    sim.store.getState().requestSimReset();
    const dt = 0.05;
    sim.telemetry.publishFrame(
      createNeutralTelemetryFrame({
        timestampSec: 42 - dt,
        x: 175.6,
        z: -319.8,
        headingRad: 5.81,
        vx: -2.5,
        vz: -4,
        rudderAngleRad: 0.22,
      }),
    );
    sim.telemetry.publishFrame(
      createNeutralTelemetryFrame({
        timestampSec: 42,
        x: 175.5,
        z: -320,
        headingRad: 5.83,
        vx: -2.5,
        vz: -4,
        rudderAngleRad: 0.24,
      }),
    );
    sim.store.getState().setMode("simulation");
    const rig = await mountRig();
    await rig.load();
    await rig.advance(0.02);

    const live = sim.telemetry.getLiveFrame();
    expect(live.timestampSec).toBeCloseTo(42 + 1 / 60, 10);
    expect(Math.hypot(live.x - replayFrame.x, live.z - replayFrame.z)).toBeLessThan(0.2);
    expect(live.headingRad).toBeCloseTo(replayFrame.headingRad, 1);
    // Rudder preserves the live replay deflection rather than snapping to zero.
    expect(live.rudderAngleRad).toBeCloseTo(0.24, 5);
    expect(sim.store.getState().controls.rudderAngleRad).toBeCloseTo(0.24, 5);
    await rig.unmount();
  });

  it("resets a body that is already sailing", async () => {
    sim.telemetry.publishFrame(replayFrame);
    sim.store.getState().setMode("simulation");
    const rig = await mountRig();
    await rig.load();
    await rig.advance(0.1);
    sim.store.getState().requestSimReset();
    expect(sim.telemetry.size).toBe(1);
    expect(sim.telemetry.getLiveFrame()).toMatchObject({ timestampSec: 0, x: 0, z: 0, vx: 0 });
    await rig.unmount();
  });

  it("unmounts PhysicsWorld and neither steps nor publishes when returning to replay mode", async () => {
    sim.telemetry.publishFrame(replayFrame);
    sim.store.getState().setMode("simulation");
    const rig = await mountRig();
    await rig.load();
    const start = rig.hullPosition();
    await rig.advance(0.1);
    const sailed = rig.hullPosition();
    expect(sailed).not.toEqual(start);

    await act(async () => sim.store.getState().setMode("replay"));
    expect(rig.isLoaded()).toBe(false);
    expect(sim.store.getState().physicsEngineStatus).toBe("idle");
    sim.telemetry.reset();
    sim.telemetry.publishFrame(replayFrame);
    for (const timeSec of [0.2, 0.3, 0.4]) await rig.advance(timeSec);
    expect(sim.telemetry.size).toBe(1);
    expect(sim.telemetry.getLiveFrame()).toEqual(replayFrame);
    await rig.unmount();
  });

  it("splices no frames after a reset onto the take before it", async () => {
    sim.telemetry.publishFrame(replayFrame);
    sim.store.getState().setMode("simulation");
    const rig = await mountRig();
    await rig.load();
    sim.recorder.start();
    sim.store.getState().setRecording(true);
    await rig.advance(0.2);
    const beforeReset = sim.recorder.getFrames();
    expect(beforeReset.length).toBeGreaterThan(1);

    sim.store.getState().requestSimReset();
    expect(sim.recorder.isRecording()).toBe(false);
    // A clock ahead of the take gets past the buffer's own check for increasing timestamps.
    sim.telemetry.publishFrame({ ...replayFrame, timestampSec: 100 });
    sim.store.setState({ handoffPose: replayFrame, simResetVersion: 99 });
    await rig.advance(0.4);
    expect(sim.telemetry.getLiveFrame().timestampSec).toBeGreaterThan(100);
    expect(sim.recorder.getFrames()).toEqual(beforeReset);
    await rig.unmount();
  });

  it("drives rudder smoothly via PID autopilot without mutating store controls", async () => {
    const sailingFrame = createNeutralTelemetryFrame({
      timestampSec: 10,
      headingRad: 0,
      vz: -4,
      trueWindSpeedMps: 8,
      trueWindDirRad: Math.PI / 4,
    });
    sim.telemetry.publishFrame(sailingFrame);
    sim.store.getState().setMode("simulation");
    sim.store.getState().setControls({ rudderAngleRad: 0 });
    sim.store.getState().setAutopilot({ mode: "heading", targetRad: Math.PI / 4 });

    const rig = await mountRig();
    await rig.load();

    // First physics step blends toward starboard target without jumping straight to MAX_RUDDER_RAD.
    await rig.advance(0.02);
    const afterOneStep = sim.telemetry.getLiveFrame().rudderAngleRad;
    expect(afterOneStep).toBeGreaterThan(0);
    expect(afterOneStep).toBeLessThan(MAX_RUDDER_RAD * 0.5);
    expect(sim.store.getState().controls.rudderAngleRad).toBe(0);

    // Continued stepping smoothly increases servo deflection while keeping Zustand untouched.
    await rig.advance(0.15);
    const afterServo = sim.telemetry.getLiveFrame().rudderAngleRad;
    expect(afterServo).toBeGreaterThan(afterOneStep);
    expect(afterServo).toBeLessThanOrEqual(MAX_RUDDER_RAD);
    expect(sim.store.getState().controls.rudderAngleRad).toBe(0);

    // Switching to AWA hold with a wider starboard target steers port (< 0) smoothly.
    sim.store.getState().setAutopilot({ mode: "awa", targetRad: Math.PI / 2 });
    await rig.advance(0.5);
    expect(sim.telemetry.getLiveFrame().rudderAngleRad).toBeLessThan(0);
    expect(sim.store.getState().controls.rudderAngleRad).toBe(0);

    // Disengaging autopilot immediately yields direct control back to manual controls.
    sim.store.getState().setAutopilot({ mode: "off" });
    sim.store.getState().setControls({ rudderAngleRad: -0.18 });
    await rig.advance(0.52);
    expect(sim.telemetry.getLiveFrame().rudderAngleRad).toBeCloseTo(-0.18, 10);
    await rig.unmount();
  });

  it("displaces a tethered course buoy > 0.5m on boat collision and records kind 'buoy' in collisionChannel", async () => {
    const targetMark = DEFAULT_COURSE_SPEC.marks[0]!;
    // Spawn directly south of the windward mark, sailing straight north into it at 6 m/s.
    const collisionStart = createNeutralTelemetryFrame({
      timestampSec: 5,
      x: targetMark.anchorX + 0.35,
      y: 0,
      z: targetMark.anchorZ + 7.5,
      headingRad: 0,
      vx: 0,
      vy: 0,
      vz: -6.0,
      trueWindSpeedMps: 6,
      trueWindDirRad: Math.PI / 2,
    });
    sim.telemetry.publishFrame(collisionStart);
    sim.store.getState().setSeaState({ waveHeightM: 0, wavePeriodSec: 6, waveDirRad: 0 });
    sim.store.getState().enterSimulation({
      mode: "simulation",
      handoffPose: collisionStart,
    });

    const rig = await mountRig();
    await rig.load();

    const buoy = rig.buoyObject(targetMark.id);
    expect(buoy).toBeDefined();

    let maxDisplacementM = 0;
    let maxTiltMag = 0;
    for (let step = 1; step <= 110; step++) {
      await rig.advance(step / 60);
      const dx = buoy!.position.x - targetMark.anchorX;
      const dz = buoy!.position.z - targetMark.anchorZ;
      const dist = Math.hypot(dx, dz);
      if (dist > maxDisplacementM) maxDisplacementM = dist;
      const tilt = Math.hypot(buoy!.quaternion.x, buoy!.quaternion.z);
      if (tilt > maxTiltMag) maxTiltMag = tilt;
    }

    expect(maxDisplacementM).toBeGreaterThan(0.5);
    expect(maxTiltMag).toBeGreaterThan(0.05);

    const events: CollisionEvent[] = [];
    sim.collisions.peek((ev) => events.push({ ...ev }));
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "buoy",
        targetId: targetMark.id,
      }),
    );
    const buoyHit = events.find((e) => e.kind === "buoy" && e.targetId === targetMark.id)!;
    expect(buoyHit.impactSpeedMps).toBeGreaterThan(0.5);

    // Advance further after the boat passes; the mooring tether must keep the buoy bounded and pull back.
    for (let step = 111; step <= 260; step++) {
      await rig.advance(step / 60);
    }
    const settledDist = Math.hypot(
      buoy!.position.x - targetMark.anchorX,
      buoy!.position.z - targetMark.anchorZ,
    );
    expect(settledDist).toBeLessThan(maxDisplacementM);
    await rig.unmount();
  });

  it("updates Rapier rigid-body mass and principal inertia dynamically when VesselProfile changes", async () => {
    sim.telemetry.publishFrame(replayFrame);
    sim.store.getState().enterSimulation({ mode: "training", handoffPose: null });

    const rig = await mountRig();
    await rig.load();

    const readMassProps = () => {
      const vessel = rig.vesselObject()!;
      const getter = vessel.userData.getMassProperties as
        | (() => { mass: number; inertia: Vec3 })
        | undefined;
      expect(getter).toBeTypeOf("function");
      return getter!();
    };

    const racer = getVesselProfile("racer-11m");
    const racerProps = readMassProps();
    expect(racerProps.mass).toBeCloseTo(racer.dimensions.displacementKg, 1);
    expect(racerProps.inertia.x).toBeCloseTo(racer.inertiaDiagonal.x, 0);
    expect(racerProps.inertia.y).toBeCloseTo(racer.inertiaDiagonal.y, 0);
    expect(racerProps.inertia.z).toBeCloseTo(racer.inertiaDiagonal.z, 0);

    await act(async () => sim.store.getState().setVesselProfileId("trainer-7m"));
    const trainer = getVesselProfile("trainer-7m");
    const trainerProps = readMassProps();
    expect(trainerProps.mass).toBeCloseTo(trainer.dimensions.displacementKg, 1);
    expect(trainerProps.inertia.x).toBeCloseTo(trainer.inertiaDiagonal.x, 0);
    expect(trainerProps.inertia.y).toBeCloseTo(trainer.inertiaDiagonal.y, 0);
    expect(trainerProps.inertia.z).toBeCloseTo(trainer.inertiaDiagonal.z, 0);

    await act(async () => sim.store.getState().setVesselProfileId("cruiser-13m"));
    const cruiser = getVesselProfile("cruiser-13m");
    const cruiserProps = readMassProps();
    expect(cruiserProps.mass).toBeCloseTo(cruiser.dimensions.displacementKg, 1);
    expect(cruiserProps.inertia.x).toBeCloseTo(cruiser.inertiaDiagonal.x, 0);
    expect(cruiserProps.inertia.y).toBeCloseTo(cruiser.inertiaDiagonal.y, 0);
    expect(cruiserProps.inertia.z).toBeCloseTo(cruiser.inertiaDiagonal.z, 0);
    expect(cruiserProps.mass).toBeGreaterThan(racerProps.mass);
    expect(racerProps.mass).toBeGreaterThan(trainerProps.mass);

    await rig.unmount();
  });

  it("stops the hull on nearshore breakwater & dock fixed colliders and records breakwater/dock CollisionEvents", async () => {
    const harbor = getCoursePreset("nearshore-harbor");
    sim.store.getState().setActiveCourse(harbor);
    sim.store.getState().setSeaState({ waveHeightM: 0, wavePeriodSec: 6, waveDirRad: 0 });

    // 1. Drive straight south into West Breakwater (x=-88, z=0, halfLengthM=6 => north face at z=-6).
    const bwApproach = createNeutralTelemetryFrame({
      timestampSec: 1,
      x: -88,
      y: 0,
      z: -15,
      headingRad: Math.PI,
      vx: 0,
      vy: 0,
      vz: 6.5,
      trueWindSpeedMps: 4,
      trueWindDirRad: Math.PI / 2,
    });
    sim.telemetry.publishFrame(bwApproach);
    sim.store.getState().enterSimulation({ mode: "training", handoffPose: bwApproach });

    const rig = await mountRig();
    await rig.load();

    for (let step = 1; step <= 90; step++) {
      await rig.advance(step / 60);
    }

    // Hull must be blocked on the north side of the breakwater wall (never tunneling past z=0).
    expect(sim.telemetry.getLiveFrame().z).toBeLessThan(0);

    const bwEvents: CollisionEvent[] = [];
    sim.collisions.peek((ev) => bwEvents.push({ ...ev }));
    expect(bwEvents).toContainEqual(
      expect.objectContaining({ kind: "breakwater", targetId: "bw-west" }),
    );
    expect(bwEvents.find((e) => e.kind === "breakwater")!.impactSpeedMps).toBeGreaterThan(0.5);

    // 2. Drive straight south into Main Marina Pier (x=0, z=108, halfLengthM=5.5 => north face at z=102.5).
    sim.collisions.reset();
    const dockApproach = createNeutralTelemetryFrame({
      timestampSec: 5,
      x: 0,
      y: 0,
      z: 93,
      headingRad: Math.PI,
      vx: 0,
      vy: 0,
      vz: 6.5,
      trueWindSpeedMps: 4,
      trueWindDirRad: Math.PI / 2,
    });
    sim.telemetry.publishFrame(dockApproach);
    sim.store.setState((s) => ({
      handoffPose: dockApproach,
      simResetVersion: s.simResetVersion + 1,
    }));

    for (let step = 91; step <= 180; step++) {
      await rig.advance(step / 60);
    }

    expect(sim.telemetry.getLiveFrame().z).toBeLessThan(108);
    const dockEvents: CollisionEvent[] = [];
    sim.collisions.peek((ev) => dockEvents.push({ ...ev }));
    expect(dockEvents).toContainEqual(
      expect.objectContaining({ kind: "dock", targetId: "dock-main" }),
    );

    await rig.unmount();
  });

  describe("harbor obstacle containment", () => {
    const harbor = getCoursePreset("nearshore-harbor");
    const racer = getVesselProfile("racer-11m");
    const overlapped = (pose: { x: number; z: number; headingRad: number }) =>
      doesHullOverlapAnyObstacle(pose, racer, harbor.obstacles)?.id ?? null;
    const hullXZ = (rig: Awaited<ReturnType<typeof mountRig>>) => {
      const { x, z } = rig.vesselObject()!.position;
      return { x, z };
    };

    it("relocates a handoff pose inside the east breakwater to the harbor spawn at rest", async () => {
      const embedded = createNeutralTelemetryFrame({
        timestampSec: 9,
        x: 32,
        z: 2,
        headingRad: Math.PI / 2,
        vx: 3,
        rudderAngleRad: 0.1,
      });
      expect(overlapped(embedded)).toBe("bw-east");
      sim.telemetry.publishFrame({ ...embedded, timestampSec: 8.95, x: 31.85 });
      sim.telemetry.publishFrame(embedded);
      sim.store.getState().setActiveCourse(harbor);
      sim.store.getState().setMode("simulation");
      const rig = await mountRig();
      await rig.load();

      // The old track is dropped so no line is drawn from the wall to the new position.
      expect(sim.telemetry.size).toBe(1);
      const live = sim.telemetry.getLiveFrame();
      expect(live).toMatchObject({ timestampSec: 9, x: 0, z: -95, vx: 0, vy: 0, vz: 0 });
      expect(live.headingRad).toBeCloseTo(Math.PI, 6);
      expect(live.rudderAngleRad).toBeCloseTo(0.1, 6);

      await rig.advance(0.02);
      expect(sim.telemetry.getLiveFrame().timestampSec).toBeCloseTo(9 + 1 / 60, 10);
      expect(overlapped(sim.telemetry.getLiveFrame())).toBeNull();
      await rig.unmount();
    });

    it("resets to the spawn on a harbor course", async () => {
      sim.telemetry.publishFrame(replayFrame);
      sim.store.getState().setActiveCourse(harbor);
      sim.store.getState().setMode("simulation");
      const rig = await mountRig();
      await rig.load();
      await rig.advance(0.1);
      sim.store.getState().requestSimReset();
      expect(sim.telemetry.size).toBe(1);
      const live = sim.telemetry.getLiveFrame();
      expect(live).toMatchObject({ timestampSec: 0, x: 0, z: -95, vx: 0, vz: 0 });
      expect(live.headingRad).toBeCloseTo(Math.PI, 6);
      await rig.unmount();
    });

    it("frees the boat when a harbor course is applied on top of it mid-simulation", async () => {
      const sailing = createNeutralTelemetryFrame({
        timestampSec: 3,
        x: 60,
        z: 0,
        headingRad: Math.PI / 2,
        vx: 4,
      });
      sim.telemetry.publishFrame(sailing);
      sim.store.getState().setMode("simulation");
      const rig = await mountRig();
      await rig.load();
      await rig.advance(0.1);
      const before = sim.telemetry.getLiveFrame().timestampSec;
      expect(overlapped(sim.telemetry.getLiveFrame())).toBe("bw-east");

      await act(async () => sim.store.getState().setActiveCourse(harbor));
      const live = sim.telemetry.getLiveFrame();
      expect(live).toMatchObject({ timestampSec: before, x: 0, z: -95, vx: 0, vy: 0, vz: 0 });
      expect(sim.telemetry.size).toBe(1);

      for (const timeSec of [0.2, 0.3, 0.4]) await rig.advance(timeSec);
      expect(overlapped(sim.telemetry.getLiveFrame())).toBeNull();
      expect(hullXZ(rig).z).toBeLessThan(-90);
      await rig.unmount();
    });

    it("leaves a boat in clear water alone when the course changes", async () => {
      sim.telemetry.publishFrame(createNeutralTelemetryFrame({ x: 0, z: 30, vz: -2 }));
      sim.store.getState().setMode("simulation");
      const rig = await mountRig();
      await rig.load();
      await rig.advance(0.1);
      const { x, z, vz } = sim.telemetry.getLiveFrame();
      const size = sim.telemetry.size;
      await act(async () => sim.store.getState().setActiveCourse(harbor));
      expect(sim.telemetry.getLiveFrame()).toMatchObject({ x, z, vz });
      expect(sim.telemetry.size).toBe(size);
      await rig.unmount();
    });

    it("frees a boat stopped at the breakwater when a longer vessel is selected", async () => {
      const cruiser = getVesselProfile("cruiser-13m");
      const stopped = createNeutralTelemetryFrame({ x: 24.3, z: 0, headingRad: Math.PI / 2 });
      const overlappedAs = (vessel: typeof cruiser) =>
        doesHullOverlapAnyObstacle(sim.telemetry.getLiveFrame(), vessel, harbor.obstacles)?.id;
      sim.store.getState().setVesselProfileId("trainer-7m");
      sim.store.getState().setActiveCourse(harbor);
      sim.telemetry.publishFrame(stopped);
      sim.store.getState().setMode("simulation");
      const rig = await mountRig();
      await rig.load();
      await rig.advance(0.02);
      expect(sim.telemetry.getLiveFrame().x).toBeCloseTo(24.3, 1);
      expect(overlappedAs(getVesselProfile("trainer-7m"))).toBeUndefined();
      expect(overlappedAs(cruiser)).toBe("bw-east");

      await act(async () => sim.store.getState().setVesselProfileId("cruiser-13m"));
      expect(sim.telemetry.getLiveFrame()).toMatchObject({ x: 0, z: -95, vx: 0, vy: 0, vz: 0 });
      expect(sim.telemetry.size).toBe(1);

      sim.collisions.reset();
      for (const timeSec of [0.1, 0.2, 0.3]) {
        await rig.advance(timeSec);
        expect(overlappedAs(cruiser)).toBeUndefined();
      }
      expect(hullXZ(rig).z).toBeLessThan(-90);
      const hitIds: string[] = [];
      sim.collisions.peek((ev) => hitIds.push(ev.targetId));
      expect(hitIds).toEqual([]);
      await rig.unmount();
    });

    /** Drives the hull at a wall in storm conditions and returns its extreme positions. */
    async function ram(start: { x: number; z: number; headingRad: number }, speedMps: number) {
      sim.store.getState().setActiveCourse(harbor);
      sim.store.getState().setSeaState({
        waveHeightM: 3,
        wavePeriodSec: 7.6,
        waveDirRad: start.headingRad + Math.PI,
      });
      const approach = createNeutralTelemetryFrame({
        ...start,
        vx: Math.sin(start.headingRad) * speedMps,
        vz: -Math.cos(start.headingRad) * speedMps,
      });
      sim.telemetry.publishFrame(approach);
      sim.store.getState().enterSimulation({
        mode: "simulation",
        handoffPose: approach,
        wind: { trueWindSpeedMps: 20, trueWindDirRad: start.headingRad + Math.PI / 2 },
      });
      const rig = await mountRig();
      await rig.load();
      let maxX = -Infinity;
      let maxZ = -Infinity;
      let maxY = -Infinity;
      const breaches: string[] = [];
      for (let step = 1; step <= 600; step++) {
        await rig.advance(step / 60);
        const live = sim.telemetry.getLiveFrame();
        maxX = Math.max(maxX, live.x);
        maxZ = Math.max(maxZ, live.z);
        maxY = Math.max(maxY, live.y);
        // Allows for contact softness and hull tilt, but not for a visible intrusion.
        const hit = doesHullOverlapAnyObstacle(live, racer, harbor.obstacles, -0.15);
        if (hit) breaches.push(`${hit.id}@${step}`);
      }
      const hits: CollisionEvent[] = [];
      sim.collisions.peek((ev) => hits.push({ ...ev }));
      await rig.unmount();
      return { maxX, maxZ, maxY, breaches, hits, hitIds: hits.map((ev) => ev.targetId) };
    }

    it("stops the visual hull at the breakwater end in a storm", async () => {
      const { maxX, breaches, hitIds } = await ram({ x: 12, z: 0, headingRad: Math.PI / 2 }, 9);
      expect(hitIds).toContain("bw-east");
      expect(breaches).toEqual([]);
      expect(maxX).toBeLessThan(27.85);
    }, 20_000);

    it("keeps 3 m storm waves from lifting the hull onto the low marina pier", async () => {
      const { maxZ, maxY, breaches, hitIds } = await ram({ x: 0, z: 88, headingRad: Math.PI }, 9);
      expect(hitIds).toContain("dock-main");
      expect(maxY).toBeGreaterThan(0.5);
      expect(breaches).toEqual([]);
      expect(maxZ).toBeLessThan(102.25);
    }, 20_000);

    it("stops the hull at the collision radius of a channel post", async () => {
      const { breaches, hits } = await ram({ x: 26, z: -20, headingRad: Math.PI }, 9);
      expect(hits[0]?.targetId).toBe("post-entrance-port");
      // Bow contact: post center z -7, minus the 1.25 m post radius and the 5.5 m half hull length.
      expect(Math.abs(hits[0]!.worldZ + 13.75)).toBeLessThan(0.3);
      expect(breaches).toEqual([]);
    }, 20_000);

    it("fits colliders around every obstacle and raises low docks above wave crests", async () => {
      const { computeObstacleColliderGeometry } = await import("../physics/PhysicsWorld");
      const docks = harbor.obstacles.filter((o) => o.kind === "dock");
      expect(docks).toHaveLength(3);
      for (const obstacle of harbor.obstacles) {
        const geom = computeObstacleColliderGeometry(obstacle);
        const centerY = obstacle.center.y + geom.offsetY;
        const nominalTopY = obstacle.center.y + obstacle.halfExtents.y;
        const topY = obstacle.kind === "dock" ? 2.4 : nominalTopY;
        expect(centerY + geom.halfY).toBeCloseTo(topY, 10);
        expect(centerY - geom.halfY).toBeCloseTo(obstacle.center.y - obstacle.halfExtents.y, 10);
        expect(geom.halfX).toBeGreaterThan(obstacle.halfWidthM);
        expect(geom.halfZ).toBeGreaterThan(obstacle.halfLengthM);
      }
    });

    it("does not tunnel through a breakwater at extreme speed", async () => {
      const { maxZ, breaches, hitIds } = await ram({ x: 88, z: -40, headingRad: Math.PI }, 900);
      expect(hitIds).toContain("bw-east");
      expect(breaches).toEqual([]);
      expect(maxZ).toBeLessThan(-6.15);
    }, 20_000);
  });

  it("emits deduplicated boundary events outside course bounds and steps coach ghost in training mode", async () => {
    const harbor = getCoursePreset("nearshore-harbor");
    sim.store.getState().setActiveCourse(harbor);
    sim.store.getState().setSeaState({ waveHeightM: 0, wavePeriodSec: 6, waveDirRad: 0 });

    const coachTrack = makeTestDataset({
      id: "coach-harbor",
      name: "Coach Reference",
      source: "recorded",
      originGeo: { latDeg: 36, lonDeg: 120 },
      provenance: "derived",
      frames: [
        createNeutralTelemetryFrame({ timestampSec: 0, x: 0, z: -90, headingRad: Math.PI }),
        createNeutralTelemetryFrame({ timestampSec: 20, x: 0, z: 10, headingRad: Math.PI }),
      ],
    });
    sim.store.getState().registerDataset(coachTrack);
    sim.store.getState().setGhostDatasetId("coach-harbor");

    // Spawn just outside harbor's 280m boundary radius.
    const outsidePose = createNeutralTelemetryFrame({
      timestampSec: 0,
      x: 0,
      y: 0,
      z: -295,
      headingRad: 0,
      vx: 0,
      vy: 0,
      vz: -3,
    });
    sim.telemetry.publishFrame(outsidePose);
    sim.store.getState().enterSimulation({ mode: "training", handoffPose: outsidePose });

    const rig = await mountRig();
    await rig.load();

    for (let step = 1; step <= 60; step++) {
      await rig.advance(step / 60);
    }

    const boundaryEvents: CollisionEvent[] = [];
    sim.collisions.peek((ev) => {
      if (ev.kind === "boundary") boundaryEvents.push({ ...ev });
    });
    // Fired once on excursion, then deduplicated across the 1-second window.
    expect(boundaryEvents).toHaveLength(1);
    expect(boundaryEvents[0]!.targetId).toBe(harbor.id);

    // Coach ghost advanced ~1s along the 5 m/s reference track from z=-90 toward z=-85.
    expect(sim.fleet.getActiveCount()).toBe(1);
    const ghostSlot = sim.fleet.getSlot(0)!;
    expect(ghostSlot.isGhost).toBe(true);
    expect(ghostSlot.pose.z).toBeGreaterThan(-88);
    expect(ghostSlot.pose.z).toBeLessThan(-82);

    // Unmounting PhysicsWorld clears the ghost fleet cleanly.
    await rig.unmount();
    expect(sim.fleet.getActiveCount()).toBe(0);
  });

  it("executes 1-click Tack across the wind axis, auto-releases maneuverAssist, and publishes real forces to forceChannel", async () => {
    const vessel = getVesselProfile("racer-11m");
    const windDirRad = 0; // Wind blowing from due North
    const windSpeedMps = 8;
    const optimal = computeOptimalVmgAngles(vessel, windSpeedMps);
    const startHeading = 315 * DEG_TO_RAD; // Close-hauled on starboard tack (wind 45° to starboard)
    const targetHeading = computeTackTargetHeading(startHeading, windDirRad, optimal.upwindTwaRad);
    // Target must lie on the opposite (port) tack (> 0° east of wind).
    expect(shortestAngleDelta(windDirRad, targetHeading)).toBeGreaterThan(25 * DEG_TO_RAD);

    const tackStart = createNeutralTelemetryFrame({
      timestampSec: 0,
      x: 0,
      y: 0,
      z: 0,
      headingRad: startHeading,
      vx: Math.sin(startHeading) * 4.5,
      vy: 0,
      vz: -Math.cos(startHeading) * 4.5,
      trueWindSpeedMps: windSpeedMps,
      trueWindDirRad: windDirRad,
    });
    sim.telemetry.publishFrame(tackStart);
    sim.store.getState().setSeaState({ waveHeightM: 0, wavePeriodSec: 6, waveDirRad: 0 });
    sim.store.getState().setLayers({ forceVectors: true });
    sim.store.getState().enterSimulation({
      mode: "simulation",
      handoffPose: tackStart,
      wind: { trueWindSpeedMps: windSpeedMps, trueWindDirRad: windDirRad },
    });
    sim.store.getState().triggerManeuverAssist("tack", targetHeading, 0);

    const rig = await mountRig();
    await rig.load();

    let sawActiveForce = false;
    let releasedStep = -1;
    // Step up to 20s of simulation time (timeout safety is 18s, normal convergence ~6-12s).
    for (let step = 1; step <= 1200; step++) {
      await rig.advance(step / 60);
      if (sim.forces.live.active) {
        const driveMag = Math.hypot(
          sim.forces.live.sailDriveWorld.x,
          sim.forces.live.sailDriveWorld.z,
        );
        if (driveMag > 50) sawActiveForce = true;
      }
      if (sim.store.getState().maneuverAssist === null) {
        releasedStep = step;
        break;
      }
    }

    expect(sawActiveForce).toBe(true);
    expect(releasedStep).toBeGreaterThan(0);
    expect(sim.store.getState().maneuverAssist).toBeNull();
    // Boat crossed the wind axis onto the opposite tack (east of North).
    const finalHeading = sim.telemetry.getLiveFrame().headingRad;
    expect(shortestAngleDelta(windDirRad, finalHeading)).toBeGreaterThan(15 * DEG_TO_RAD);
    expect(Math.abs(shortestAngleDelta(finalHeading, targetHeading))).toBeLessThan(20 * DEG_TO_RAD);

    await rig.unmount();
  });

  it("mounts an anisotropic CuboidCollider for start-committee marks and CylinderCollider for circular buoys in Rapier", async () => {
    const wl = getCoursePreset("windward-leeward");
    const committee = wl.marks.find((m) => m.id === "wl-start-stbd")!;
    const startPin = wl.marks.find((m) => m.id === "wl-start-port")!;

    async function sailTestRun(start: { x: number; z: number; vz: number }, steps: number) {
      sim.collisions.reset();
      sim.store.getState().setActiveCourse(wl);
      sim.store.getState().setSeaState({ waveHeightM: 0, wavePeriodSec: 6, waveDirRad: 0 });
      const pose = createNeutralTelemetryFrame({
        timestampSec: 0,
        x: start.x,
        y: 0,
        z: start.z,
        headingRad: 0,
        vx: 0,
        vy: 0,
        vz: start.vz,
      });
      sim.telemetry.publishFrame(pose);
      sim.store.getState().enterSimulation({
        mode: "simulation",
        handoffPose: pose,
        wind: { trueWindSpeedMps: 0, trueWindDirRad: 0 },
      });
      const rig = await mountRig();
      await rig.load();
      let firstHit: { targetId: string; vesselZ: number } | null = null;
      for (let step = 1; step <= steps; step++) {
        await rig.advance(step / 60);
        if (!firstHit) {
          sim.collisions.peek((ev) => {
            if (ev.kind === "buoy" && !firstHit) {
              firstHit = { targetId: ev.targetId, vesselZ: sim.telemetry.getLiveFrame().z };
            }
          });
        }
      }
      await rig.unmount();
      return firstHit as { targetId: string; vesselZ: number } | null;
    }

    // 1. Bow-on approach along committee centerline (x=28): CuboidCollider (halfZ=4.5) meets the
    // 11m vessel bow (half-length 5.5) at z = 35 + 4.5 + 5.5 = 45.0, strictly BEFORE z = 43.9
    // (any CylinderCollider with radius <= 3.2 would not contact until z <= 43.7).
    const bowHit = await sailTestRun(
      { x: committee.anchorX, z: committee.anchorZ + 11, vz: -4 },
      45,
    );
    expect(bowHit).not.toBeNull();
    expect(bowHit!.targetId).toBe(committee.id);
    expect(bowHit!.vesselZ).toBeGreaterThan(44.0);

    // 2. Beam-on pass 3.9m west of committee centerline (x = 24.1): CuboidCollider halfX=1.45 +
    // vessel half-beam 1.85 = 3.30m < 3.9m passes cleanly with zero collision (reverted
    // CylinderCollider with collisionRadiusM=3.2 would collide at 5.05m > 3.9m).
    const beamPass = await sailTestRun(
      { x: committee.anchorX - 3.9, z: committee.anchorZ + 10, vz: -8 },
      160,
    );
    expect(beamPass).toBeNull();

    // 3. Circular start-pin buoy uses CylinderCollider (radius 0.75): collides on direct centerline
    // impact around z = 35 + 0.75 + 5.5 = 41.25 and emits a "buoy" event.
    const pinHit = await sailTestRun(
      { x: startPin.anchorX, z: startPin.anchorZ + 7.2, vz: -4 },
      45,
    );
    expect(pinHit).not.toBeNull();
    expect(pinHit!.targetId).toBe(startPin.id);
    expect(pinHit!.vesselZ).toBeLessThan(42.2);
  }, 20_000);

  it("initializes and holds a non-zero committee boat heading across Rapier reset and stepping", async () => {
    const wl = getCoursePreset("windward-leeward");
    const angledHeadingRad = Math.PI / 3;
    const angledCourse = {
      ...wl,
      id: "angled-committee-test",
      marks: wl.marks.map((mark) =>
        mark.role === "start-committee"
          ? { ...mark, id: "rc-angled", headingRad: angledHeadingRad }
          : mark,
      ),
    };
    sim.store.getState().setActiveCourse(angledCourse);
    sim.store.getState().setSeaState({ waveHeightM: 0, wavePeriodSec: 6, waveDirRad: 0 });
    sim.store.getState().setMode("simulation");

    const rig = await mountRig();
    await rig.load();
    sim.store.getState().requestSimReset();
    for (let step = 1; step <= 30; step++) {
      await rig.advance(step / 60);
    }

    const boatObj = rig.buoyObject("rc-angled");
    expect(boatObj).toBeDefined();
    const expectedQuat = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -angledHeadingRad);
    const angleFromTarget = boatObj!.quaternion.angleTo(expectedQuat);
    const angleFromIdentity = boatObj!.quaternion.angleTo(new Quaternion());
    expect(angleFromTarget).toBeLessThan(0.05);
    expect(angleFromIdentity).toBeGreaterThan(0.9);
    await rig.unmount();
  });
});

describe("TetheredBuoyBody committee boat controller", () => {
  const wl = getCoursePreset("windward-leeward");
  const baseCommittee = wl.marks.find((m) => m.role === "start-committee")!;
  const baseBuoy = wl.marks.find((m) => m.role === "windward")!;

  function makeFakeBody(init: { pos?: Vec3; vel?: Vec3; quat?: Quaternion; angvel?: Vec3 }) {
    const q = init.quat ?? new Quaternion();
    let lastForce: Vec3 = { x: 0, y: 0, z: 0 };
    let lastTorque: Vec3 = { x: 0, y: 0, z: 0 };
    let resetRotation: { x: number; y: number; z: number; w: number } | null = null;
    const body = {
      translation: () => init.pos ?? { x: 0, y: 0, z: 0 },
      linvel: () => init.vel ?? { x: 0, y: 0, z: 0 },
      rotation: () => ({ x: q.x, y: q.y, z: q.z, w: q.w }),
      angvel: () => init.angvel ?? { x: 0, y: 0, z: 0 },
      setTranslation: vi.fn(),
      setRotation: vi.fn((rot: { x: number; y: number; z: number; w: number }) => {
        resetRotation = { ...rot };
      }),
      setLinvel: vi.fn(),
      setAngvel: vi.fn(),
      resetForces: vi.fn(),
      resetTorques: vi.fn(),
      addForce: vi.fn((f: Vec3) => {
        lastForce = { ...f };
      }),
      addTorque: vi.fn((t: Vec3) => {
        lastTorque = { ...t };
      }),
    };
    return {
      body: body as unknown as Parameters<ReturnType<typeof createBuoyController>["step"]>[0],
      getLastForce: () => lastForce,
      getLastTorque: () => lastTorque,
      getResetRotation: () => resetRotation,
    };
  }

  function calmSimState() {
    useAppStore.getState().setMode("simulation");
    useAppStore.getState().setSeaState({ waveHeightM: 0, wavePeriodSec: 6, waveDirRad: 0 });
    useAppStore.getState().setCurrent({ speedMps: 0, setDirRad: 0 });
    return useAppStore.getState();
  }

  it("restores a perturbed committee boat heading back toward headingRad with the right yaw torque sign", () => {
    const state = calmSimState();
    const perturbRad = 20 * DEG_TO_RAD;

    for (const targetHeadingRad of [0, Math.PI / 3]) {
      const mark: CourseMarkSpec = { ...baseCommittee, headingRad: targetHeadingRad };
      const controller = createBuoyController(mark, { timeSec: 0 });
      const expectedMag = Math.sin(perturbRad) * mark.massKg * GRAVITY_MPS2 * 0.45;

      // Perturbed +20 deg clockwise -> needs positive (+Y, CCW) restoring torque back to target.
      const cwPerturbed = makeFakeBody({
        pos: { x: mark.anchorX, y: 0, z: mark.anchorZ },
        quat: new Quaternion().setFromAxisAngle(
          new Vector3(0, 1, 0),
          -(targetHeadingRad + perturbRad),
        ),
      });
      controller.step(cwPerturbed.body, state);
      expect(cwPerturbed.getLastTorque().y).toBeGreaterThan(0);
      expect(cwPerturbed.getLastTorque().y).toBeCloseTo(expectedMag, 2);

      // Perturbed -20 deg counter-clockwise -> needs negative (-Y, CW) restoring torque back to target.
      const ccwPerturbed = makeFakeBody({
        pos: { x: mark.anchorX, y: 0, z: mark.anchorZ },
        quat: new Quaternion().setFromAxisAngle(
          new Vector3(0, 1, 0),
          -(targetHeadingRad - perturbRad),
        ),
      });
      controller.step(ccwPerturbed.body, state);
      expect(ccwPerturbed.getLastTorque().y).toBeLessThan(0);
      expect(ccwPerturbed.getLastTorque().y).toBeCloseTo(-expectedMag, 2);
    }

    // Circular buoys do not apply bow-anchor yaw restoring torque when rotated at rest.
    const buoyController = createBuoyController(baseBuoy, { timeSec: 0 });
    const rotatedBuoy = makeFakeBody({
      pos: { x: baseBuoy.anchorX, y: 0, z: baseBuoy.anchorZ },
      quat: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -perturbRad),
    });
    buoyController.step(rotatedBuoy.body, state);
    expect(rotatedBuoy.getLastTorque().y).toBeCloseTo(0, 10);
  });

  it("applies non-identity initialQuat matching headingRad when reset() is called", () => {
    const headingRad = Math.PI / 3;
    const mark: CourseMarkSpec = { ...baseCommittee, headingRad };
    const controller = createBuoyController(mark, { timeSec: 5 });
    const fake = makeFakeBody({});

    controller.reset(fake.body);

    const rot = fake.getResetRotation();
    expect(rot).not.toBeNull();
    const expected = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -headingRad);
    expect(rot!.x).toBeCloseTo(expected.x, 10);
    expect(rot!.y).toBeCloseTo(expected.y, 10);
    expect(rot!.z).toBeCloseTo(expected.z, 10);
    expect(rot!.w).toBeCloseTo(expected.w, 10);
    // Explicitly distinct from identity quaternion.
    expect(Math.abs(rot!.y)).toBeGreaterThan(0.45);
  });

  it("scales horizontal water drag by sqrt(mass / 140) for the 3600 kg committee boat vs a 140 kg buoy", () => {
    const state = calmSimState();
    // Isolate pure hydrodynamic drag by pinning bodies at anchor with zero tether damping.
    const boatMark: CourseMarkSpec = {
      ...baseCommittee,
      massKg: 3600,
      tetherDampingNspm: 0,
    };
    const buoyMark: CourseMarkSpec = {
      ...baseBuoy,
      massKg: 140,
      tetherDampingNspm: 0,
    };

    const boatFake = makeFakeBody({
      pos: { x: boatMark.anchorX, y: 0, z: boatMark.anchorZ },
      vel: { x: 2, y: 0, z: 0 },
    });
    const buoyFake = makeFakeBody({
      pos: { x: buoyMark.anchorX, y: 0, z: buoyMark.anchorZ },
      vel: { x: 2, y: 0, z: 0 },
    });

    createBuoyController(boatMark, { timeSec: 0 }).step(boatFake.body, state);
    createBuoyController(buoyMark, { timeSec: 0 }).step(buoyFake.body, state);

    const boatDragX = boatFake.getLastForce().x;
    const buoyDragX = buoyFake.getLastForce().x;
    expect(boatDragX).toBeLessThan(0);
    expect(buoyDragX).toBeLessThan(0);
    expect(boatDragX / buoyDragX).toBeCloseTo(Math.sqrt(3600 / 140), 6);
  });
});

describe("keyboard helm", () => {
  it.each(["a", "A", "ArrowLeft"])("steers port with %s in simulation and training", (key) => {
    expect(nextRudderAngle("simulation", key, 0, null)).toBe(-Math.PI / 72);
    expect(nextRudderAngle("training", key, 0, null)).toBe(-Math.PI / 72);
    expect(nextRudderAngle("simulation", key, -MAX_RUDDER_RAD + 0.01, null)).toBe(-MAX_RUDDER_RAD);
  });
  it.each(["d", "D", "ArrowRight"])(
    "steers starboard with %s in simulation and training",
    (key) => {
      expect(nextRudderAngle("simulation", key, 0, null)).toBe(Math.PI / 72);
      expect(nextRudderAngle("training", key, 0, null)).toBe(Math.PI / 72);
      expect(nextRudderAngle("simulation", key, MAX_RUDDER_RAD - 0.01, null)).toBe(MAX_RUDDER_RAD);
    },
  );
  it("centers on Space and ignores unrelated keys", () => {
    expect(nextRudderAngle("simulation", " ", 0.35, null)).toBe(0);
    expect(nextRudderAngle("simulation", "w", 0.35, null)).toBeNull();
  });
  it.each(["a", "d", "ArrowLeft", "ArrowRight", " "])(
    "leaves %s to replay, live, and editors",
    (key) => {
      expect(nextRudderAngle("replay", key, 0.1, null)).toBeNull();
      expect(nextRudderAngle("live", key, 0.1, null)).toBeNull();
      for (const tagName of ["INPUT", "TEXTAREA", "SELECT", "DIV"]) {
        const target = { tagName, isContentEditable: tagName === "DIV", role: null };
        expect(nextRudderAngle("simulation", key, 0.1, target)).toBeNull();
      }
    },
  );

  describe("keydown handling", () => {
    class FakeElement {
      isContentEditable = false;
      constructor(
        readonly tagName: string,
        readonly role: string | null = null,
      ) {}
    }

    function press(
      key: string,
      init: Partial<KeyboardEvent> = {},
      target = new FakeElement("BODY"),
    ) {
      const preventDefault = vi.fn();
      handleHelmKeyDown({ key, target, preventDefault, ...init } as unknown as KeyboardEvent);
      return { preventDefault, rudderAngleRad: useAppStore.getState().controls.rudderAngleRad };
    }

    beforeEach(() => {
      vi.stubGlobal("HTMLElement", FakeElement);
      useAppStore.getState().setMode("simulation");
      useAppStore.getState().setControls({ rudderAngleRad: 0.1 });
    });

    it("steers and claims a plain helm key", () => {
      const { preventDefault, rudderAngleRad } = press("a");
      expect(rudderAngleRad).toBeCloseTo(0.1 - Math.PI / 72, 10);
      expect(preventDefault).toHaveBeenCalledOnce();
    });

    it.each([
      ["Ctrl+A", "a", { ctrlKey: true }],
      ["Meta+A", "a", { metaKey: true }],
      ["Alt+D", "d", { altKey: true }],
      ["Alt+Left", "ArrowLeft", { altKey: true }],
    ])("leaves %s to the browser", (_, key, modifier) => {
      const { preventDefault, rudderAngleRad } = press(key, modifier);
      expect(rudderAngleRad).toBe(0.1);
      expect(preventDefault).not.toHaveBeenCalled();
    });

    it.each([
      ["BUTTON", null],
      ["A", null],
      ["SUMMARY", null],
      ["DIV", "button"],
      ["DIV", "switch"],
      ["DIV", "slider"],
    ])("leaves Space to a focused %s with role %s, which still steers", (tagName, role) => {
      const target = new FakeElement(tagName, role);
      const space = press(" ", {}, target);
      expect(space.rudderAngleRad).toBe(0.1);
      expect(space.preventDefault).not.toHaveBeenCalled();
      expect(press("d", {}, target).rudderAngleRad).toBeCloseTo(0.1 + Math.PI / 72, 10);
    });

    it.each(["heading", "awa"] as const)(
      "disengages %s autopilot on helm key and steps seamlessly from live rudder",
      (mode) => {
        useAppStore.getState().setControls({ rudderAngleRad: 0 });
        useAppStore.getState().setAutopilot({ mode, targetRad: Math.PI / 3 });
        telemetryChannel.publishFrame(createNeutralTelemetryFrame({ rudderAngleRad: 0.24 }));

        const starboard = press("d");
        expect(useAppStore.getState().autopilot.mode).toBe("off");
        expect(starboard.rudderAngleRad).toBeCloseTo(0.24 + Math.PI / 72, 10);
        expect(starboard.preventDefault).toHaveBeenCalledOnce();

        useAppStore.getState().setAutopilot({ mode, targetRad: Math.PI / 3 });
        telemetryChannel.publishFrame(createNeutralTelemetryFrame({ rudderAngleRad: -0.2 }));
        const port = press("ArrowLeft");
        expect(useAppStore.getState().autopilot.mode).toBe("off");
        expect(port.rudderAngleRad).toBeCloseTo(-0.2 - Math.PI / 72, 10);
        expect(port.preventDefault).toHaveBeenCalledOnce();

        useAppStore.getState().setAutopilot({ mode, targetRad: Math.PI / 3 });
        telemetryChannel.publishFrame(createNeutralTelemetryFrame({ rudderAngleRad: 0.3 }));
        const centered = press(" ");
        expect(useAppStore.getState().autopilot.mode).toBe("off");
        expect(centered.rudderAngleRad).toBe(0);
        expect(centered.preventDefault).toHaveBeenCalledOnce();
      },
    );

    it("keeps autopilot engaged on unrelated keys, browser shortcuts, and focused buttons", () => {
      useAppStore.getState().setAutopilot({ mode: "heading", targetRad: 1.2 });
      telemetryChannel.publishFrame(createNeutralTelemetryFrame({ rudderAngleRad: 0.25 }));

      expect(press("w").preventDefault).not.toHaveBeenCalled();
      expect(useAppStore.getState().autopilot.mode).toBe("heading");

      expect(press("a", { ctrlKey: true }).preventDefault).not.toHaveBeenCalled();
      expect(useAppStore.getState().autopilot.mode).toBe("heading");

      const button = new FakeElement("BUTTON");
      expect(press(" ", {}, button).preventDefault).not.toHaveBeenCalled();
      expect(useAppStore.getState().autopilot.mode).toBe("heading");
    });

    it("immediately clears active maneuverAssist when the user sends a manual helm key", () => {
      useAppStore.getState().triggerManeuverAssist("tack", Math.PI / 4, 0);
      telemetryChannel.publishFrame(createNeutralTelemetryFrame({ rudderAngleRad: 0.2 }));
      expect(useAppStore.getState().maneuverAssist).not.toBeNull();

      const res = press("a");
      expect(res.preventDefault).toHaveBeenCalledOnce();
      expect(useAppStore.getState().maneuverAssist).toBeNull();
      expect(res.rudderAngleRad).toBeCloseTo(0.2 - Math.PI / 72, 10);
    });
  });
});
