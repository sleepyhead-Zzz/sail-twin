import { act, createRoot, extend } from "@react-three/fiber";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Euler, Object3D, type WebGLRenderer } from "three";
import { createNeutralTelemetryFrame, MAX_RUDDER_RAD } from "@/contracts";
import { recordingBuffer, telemetryChannel, useAppStore } from "@/store";
import { createPoseReader, handoffPose, PhysicsRig } from "../physics/PhysicsRig";
import { handleHelmKeyDown, nextRudderAngle } from "../physics/useKeyboardHelm";

const initialState = useAppStore.getInitialState();

afterEach(() => {
  vi.unstubAllGlobals();
  useAppStore.setState(initialState, true);
  telemetryChannel.reset();
  recordingBuffer.clear();
});

describe("replay handoff", () => {
  it("preserves an off-origin pose, a western heading and world velocity through YXZ", () => {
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
    const { translation, rotation, linvel } = handoffPose(source);
    const angles = new Euler().setFromQuaternion(rotation, "YXZ");
    expect(angles.x).toBeCloseTo(source.pitchRad, 10);
    expect(angles.y).toBeCloseTo(2 * Math.PI - source.headingRad, 10);
    expect(angles.z).toBeCloseTo(-source.rollRad, 10);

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
});

describe("simulation start", () => {
  const replayFrame = createNeutralTelemetryFrame({
    timestampSec: 42,
    x: 175.5,
    z: -320,
    headingRad: 5.83,
    vx: -2.5,
    vz: -4,
  });

  /** Mounts the real rig and Rapier on a canvas that never draws. */
  async function mountRig() {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    extend({ Object3D });
    const canvas = Object.assign(new EventTarget(), { width: 1, height: 1 });
    const root = createRoot(canvas as unknown as HTMLCanvasElement);
    await root.configure({
      frameloop: "never",
      size: { width: 1, height: 1, top: 0, left: 0 },
      gl: { render() {}, setSize() {}, setPixelRatio() {} } as unknown as WebGLRenderer,
    });
    const store = await act(async () => root.render(createElement(PhysicsRig)));
    const isLoaded = () => store.getState().scene.children.length > 0;
    return {
      isLoaded,
      hullPosition: () => store.getState().scene.children[0]!.position.toArray(),
      async load() {
        while (!isLoaded()) await act(() => new Promise<void>((done) => setTimeout(done, 10)));
      },
      advance: (timeSec: number) => act(async () => store.getState().advance(timeSec)),
      unmount: () => act(async () => root.unmount()),
    };
  }

  // Must stay first: the Rapier module is cached once loaded, and later mounts never suspend.
  it("honors a reset requested before Rapier has loaded", async () => {
    telemetryChannel.publishFrame(replayFrame);
    useAppStore.getState().setMode("simulation");
    const rig = await mountRig();
    expect(rig.isLoaded()).toBe(false);
    useAppStore.getState().requestSimReset();
    await rig.load();

    const { timestampSec, x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz } =
      telemetryChannel.getLiveFrame();
    for (const value of [timestampSec, x, y, z, headingRad, pitchRad, rollRad, vx, vy, vz])
      expect(value).toBeCloseTo(0, 10);
    await rig.advance(0.02);
    const live = telemetryChannel.getLiveFrame();
    expect(live.timestampSec).toBeCloseTo(1 / 60, 10);
    expect(Math.hypot(live.x, live.y, live.z)).toBeLessThan(0.01);
    expect(Math.hypot(live.vx, live.vy, live.vz)).toBeLessThan(0.5);
    await rig.unmount();
  });

  it("continues from the replay pose when the last reset predates the switch", async () => {
    useAppStore.getState().requestSimReset();
    telemetryChannel.publishFrame(replayFrame);
    useAppStore.getState().setMode("simulation");
    const rig = await mountRig();
    await rig.load();
    await rig.advance(0.02);

    const live = telemetryChannel.getLiveFrame();
    expect(live.timestampSec).toBeCloseTo(42 + 1 / 60, 10);
    expect(Math.hypot(live.x - replayFrame.x, live.z - replayFrame.z)).toBeLessThan(0.2);
    expect(live.headingRad).toBeCloseTo(replayFrame.headingRad, 1);
    await rig.unmount();
  });

  it("resets a body that is already sailing", async () => {
    telemetryChannel.publishFrame(replayFrame);
    useAppStore.getState().setMode("simulation");
    const rig = await mountRig();
    await rig.load();
    await rig.advance(0.1);
    useAppStore.getState().requestSimReset();
    expect(telemetryChannel.size).toBe(1);
    expect(telemetryChannel.getLiveFrame()).toMatchObject({ timestampSec: 0, x: 0, z: 0, vx: 0 });
    await rig.unmount();
  });

  it("neither steps nor publishes in replay mode", async () => {
    telemetryChannel.publishFrame(replayFrame);
    useAppStore.getState().setMode("simulation");
    const rig = await mountRig();
    await rig.load();
    const start = rig.hullPosition();
    await rig.advance(0.1);
    const sailed = rig.hullPosition();
    expect(sailed).not.toEqual(start);

    await act(async () => useAppStore.getState().setMode("replay"));
    telemetryChannel.reset();
    telemetryChannel.publishFrame(replayFrame);
    for (const timeSec of [0.2, 0.3, 0.4]) await rig.advance(timeSec);
    expect(telemetryChannel.size).toBe(1);
    expect(telemetryChannel.getLiveFrame()).toEqual(replayFrame);
    // Gravity alone would move an unpaused body, even with every load and publish skipped.
    expect(rig.hullPosition()).toEqual(sailed);
    await rig.unmount();
  });

  it("splices no frames after a reset onto the take before it", async () => {
    telemetryChannel.publishFrame(replayFrame);
    useAppStore.getState().setMode("simulation");
    const rig = await mountRig();
    await rig.load();
    recordingBuffer.start();
    useAppStore.getState().setRecording(true);
    await rig.advance(0.2);
    const beforeReset = recordingBuffer.getFrames();
    expect(beforeReset.length).toBeGreaterThan(1);

    useAppStore.getState().requestSimReset();
    expect(recordingBuffer.isRecording()).toBe(false);
    // A clock ahead of the take gets past the buffer's own check for increasing timestamps.
    telemetryChannel.publishFrame({ ...replayFrame, timestampSec: 100 });
    useAppStore.setState({ handoffPose: replayFrame, simResetVersion: 99 });
    await rig.advance(0.4);
    expect(telemetryChannel.getLiveFrame().timestampSec).toBeGreaterThan(100);
    expect(recordingBuffer.getFrames()).toEqual(beforeReset);
    await rig.unmount();
  });

  it("drives rudder smoothly via autopilot without mutating store controls", async () => {
    const sailingFrame = createNeutralTelemetryFrame({
      timestampSec: 10,
      headingRad: 0,
      vz: -4,
      trueWindSpeedMps: 8,
      trueWindDirRad: Math.PI / 4,
    });
    telemetryChannel.publishFrame(sailingFrame);
    useAppStore.getState().setMode("simulation");
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    useAppStore.getState().setAutopilot({ mode: "heading", targetRad: Math.PI / 4 });

    const rig = await mountRig();
    await rig.load();

    // First physics step blends toward starboard target without jumping straight to MAX_RUDDER_RAD.
    await rig.advance(0.02);
    const afterOneStep = telemetryChannel.getLiveFrame().rudderAngleRad;
    expect(afterOneStep).toBeGreaterThan(0);
    expect(afterOneStep).toBeLessThan(MAX_RUDDER_RAD * 0.5);
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(0);

    // Continued stepping smoothly increases servo deflection while keeping Zustand untouched.
    await rig.advance(0.15);
    const afterServo = telemetryChannel.getLiveFrame().rudderAngleRad;
    expect(afterServo).toBeGreaterThan(afterOneStep);
    expect(afterServo).toBeLessThanOrEqual(MAX_RUDDER_RAD);
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(0);

    // Switching to AWA hold with a wider starboard target steers port (< 0) smoothly.
    useAppStore.getState().setAutopilot({ mode: "awa", targetRad: Math.PI / 2 });
    await rig.advance(0.5);
    expect(telemetryChannel.getLiveFrame().rudderAngleRad).toBeLessThan(0);
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(0);

    // Disengaging autopilot immediately yields direct control back to manual controls.
    useAppStore.getState().setAutopilot({ mode: "off" });
    useAppStore.getState().setControls({ rudderAngleRad: -0.18 });
    await rig.advance(0.52);
    expect(telemetryChannel.getLiveFrame().rudderAngleRad).toBeCloseTo(-0.18, 10);
    await rig.unmount();
  });
});

describe("keyboard helm", () => {
  it.each(["a", "A", "ArrowLeft"])("steers port with %s", (key) => {
    expect(nextRudderAngle("simulation", key, 0, null)).toBe(-Math.PI / 72);
    expect(nextRudderAngle("simulation", key, -MAX_RUDDER_RAD + 0.01, null)).toBe(-MAX_RUDDER_RAD);
  });
  it.each(["d", "D", "ArrowRight"])("steers starboard with %s", (key) => {
    expect(nextRudderAngle("simulation", key, 0, null)).toBe(Math.PI / 72);
    expect(nextRudderAngle("simulation", key, MAX_RUDDER_RAD - 0.01, null)).toBe(MAX_RUDDER_RAD);
  });
  it("centers on Space and ignores unrelated keys", () => {
    expect(nextRudderAngle("simulation", " ", 0.35, null)).toBe(0);
    expect(nextRudderAngle("simulation", "w", 0.35, null)).toBeNull();
  });
  it.each(["a", "d", "ArrowLeft", "ArrowRight", " "])("leaves %s to replay and editors", (key) => {
    expect(nextRudderAngle("replay", key, 0.1, null)).toBeNull();
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT", "DIV"]) {
      const target = { tagName, isContentEditable: tagName === "DIV", role: null };
      expect(nextRudderAngle("simulation", key, 0.1, target)).toBeNull();
    }
  });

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
  });
});
