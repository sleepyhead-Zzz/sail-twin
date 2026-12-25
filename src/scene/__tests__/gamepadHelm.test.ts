import { createElement } from "react";
import { act, createRoot, extend } from "@react-three/fiber";
import { Object3D, type WebGLRenderer } from "three";
import { MAX_RUDDER_RAD, createNeutralTelemetryFrame } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GAMEPAD_DEADZONE,
  GamepadHelmBridge,
  applyDeadzone,
  gamepadHelmInput,
  resetGamepadHelmInput,
  sampleGamepadAxes,
  type GamepadLike,
} from "../physics/useGamepadHelm";
import {
  MAX_JIB_SAIL_RAD,
  MAX_MAIN_SAIL_RAD,
  handleHelmKeyDown,
  nextSailOrReefAction,
} from "../physics/useKeyboardHelm";

const initialState = useAppStore.getInitialState();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAppStore.setState(initialState, true);
  telemetryChannel.reset();
  resetGamepadHelmInput();
});

function makePad(overrides: Partial<GamepadLike> = {}): GamepadLike {
  return {
    id: "Xbox Wireless Controller",
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 16 }, () => ({ value: 0 })),
    ...overrides,
  };
}

describe("gamepad deadzone and axis mapping", () => {
  it("filters noise inside GAMEPAD_DEADZONE and smoothly rescales outside to [-1, 1]", () => {
    expect(applyDeadzone(0)).toBe(0);
    expect(applyDeadzone(GAMEPAD_DEADZONE * 0.9)).toBe(0);
    expect(applyDeadzone(-GAMEPAD_DEADZONE)).toBe(0);
    expect(applyDeadzone(Number.NaN)).toBe(0);

    const mid = applyDeadzone((1 + GAMEPAD_DEADZONE) / 2);
    expect(mid).toBeCloseTo(0.5, 6);
    expect(applyDeadzone(1)).toBe(1);
    expect(applyDeadzone(-1)).toBe(-1);
  });

  it("maps left stick X to rudder, triggers/right stick Y to main trim, and right stick X to jib trim", () => {
    const out = sampleGamepadAxes(
      makePad({
        axes: [1, 0, -0.6, 0],
        buttons: Array.from({ length: 8 }, (_, idx) => ({ value: idx === 7 ? 0.8 : 0 })),
      }),
      0.05,
    );
    expect(out.connected).toBe(true);
    expect(out.hasRudderInput).toBe(true);
    expect(out.rudderAngleRad).toBeCloseTo(MAX_RUDDER_RAD, 8);
    expect(out.mainTrimDeltaRad).toBeGreaterThan(0);
    expect(out.jibTrimDeltaRad).toBeLessThan(0);

    // Stick inside deadzone produces zero rudder override.
    const idle = sampleGamepadAxes(makePad({ axes: [0.05, 0, 0, 0] }), 0.05, out);
    expect(idle).toBe(out);
    expect(idle.connected).toBe(true);
    expect(idle.hasRudderInput).toBe(false);
    expect(idle.rudderAngleRad).toBe(0);
    expect(idle.mainTrimDeltaRad).toBe(0);
    expect(idle.jibTrimDeltaRad).toBe(0);

    // Disconnected or null gamepad resets cleanly.
    sampleGamepadAxes(null, 0.05, out);
    expect(out.connected).toBe(false);
    expect(out.hasRudderInput).toBe(false);
  });

  it("polls navigator.getGamepads in useFrame with zero Zustand writes and updates status on connect/disconnect", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    extend({ Object3D });

    const winTarget = new EventTarget();
    let activePad: GamepadLike | null = null;
    vi.stubGlobal("window", winTarget);
    vi.stubGlobal("navigator", {
      getGamepads: () => (activePad ? [activePad] : []),
    });

    const canvas = Object.assign(new EventTarget(), { width: 1, height: 1 });
    const root = createRoot(canvas as unknown as HTMLCanvasElement);
    await root.configure({
      frameloop: "never",
      size: { width: 1, height: 1, top: 0, left: 0 },
      gl: { render() {}, setSize() {}, setPixelRatio() {} } as unknown as WebGLRenderer,
    });

    useAppStore.getState().setMode("simulation");
    const store = await act(async () => root.render(createElement(GamepadHelmBridge)));
    expect(useAppStore.getState().gamepadConnected).toBe(false);

    // Hardware connect event updates store status outside useFrame.
    activePad = makePad({ axes: [-0.8, 0, 0, 0] });
    winTarget.dispatchEvent(new Event("gamepadconnected"));
    expect(useAppStore.getState().gamepadConnected).toBe(true);
    expect(useAppStore.getState().gamepadName).toBe("Xbox Wireless Controller");

    // 60fps useFrame polling mutates gamepadHelmInput with ZERO Zustand setState calls.
    const setStateSpy = vi.spyOn(useAppStore, "setState");
    await act(async () => store.getState().advance(0.05));
    expect(setStateSpy).not.toHaveBeenCalled();
    expect(gamepadHelmInput.connected).toBe(true);
    expect(gamepadHelmInput.hasRudderInput).toBe(true);
    expect(gamepadHelmInput.rudderAngleRad).toBeLessThan(-MAX_RUDDER_RAD * 0.5);

    // Hardware disconnect clears store status and input cleanly.
    setStateSpy.mockRestore();
    activePad = null;
    winTarget.dispatchEvent(new Event("gamepaddisconnected"));
    expect(useAppStore.getState().gamepadConnected).toBe(false);
    expect(useAppStore.getState().gamepadName).toBeNull();
    expect(gamepadHelmInput.connected).toBe(false);

    await act(async () => root.unmount());
  });
});

describe("extended keyboard sail trim & reefing", () => {
  class FakeElement {
    isContentEditable = false;
    constructor(
      readonly tagName: string,
      readonly role: string | null = null,
    ) {}
  }

  it("maps Q/E main trim, Z/C jib trim, and R reef cycle in simulation/training while ignoring inputs and replay", () => {
    const base = { mainSailAngleRad: 0, jibSailAngleRad: 0 };
    expect(nextSailOrReefAction("simulation", "q", base, 0, null)).toEqual({
      kind: "main",
      angleRad: -(5 * Math.PI) / 180,
    });
    expect(nextSailOrReefAction("training", "E", base, 0, null)).toEqual({
      kind: "main",
      angleRad: (5 * Math.PI) / 180,
    });
    expect(nextSailOrReefAction("simulation", "z", base, 0, null)).toEqual({
      kind: "jib",
      angleRad: -(5 * Math.PI) / 180,
    });
    expect(nextSailOrReefAction("training", "C", base, 0, null)).toEqual({
      kind: "jib",
      angleRad: (5 * Math.PI) / 180,
    });
    expect(nextSailOrReefAction("simulation", "r", base, 0, null)).toEqual({
      kind: "reef",
      reefLevel: 1,
    });
    expect(nextSailOrReefAction("simulation", "R", base, 1, null)).toEqual({
      kind: "reef",
      reefLevel: 2,
    });
    expect(nextSailOrReefAction("simulation", "r", base, 2, null)).toEqual({
      kind: "reef",
      reefLevel: 0,
    });

    // Clamps to sail limits.
    expect(
      nextSailOrReefAction(
        "simulation",
        "e",
        { mainSailAngleRad: MAX_MAIN_SAIL_RAD, jibSailAngleRad: 0 },
        0,
        null,
      ),
    ).toEqual({ kind: "main", angleRad: MAX_MAIN_SAIL_RAD });
    expect(
      nextSailOrReefAction(
        "simulation",
        "z",
        { mainSailAngleRad: 0, jibSailAngleRad: -MAX_JIB_SAIL_RAD },
        0,
        null,
      ),
    ).toEqual({ kind: "jib", angleRad: -MAX_JIB_SAIL_RAD });

    // Ignored outside simulation/training and inside editable form controls.
    for (const key of ["q", "e", "z", "c", "r"]) {
      expect(nextSailOrReefAction("replay", key, base, 0, null)).toBeNull();
      expect(nextSailOrReefAction("live", key, base, 0, null)).toBeNull();
      for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
        expect(
          nextSailOrReefAction("simulation", key, base, 0, {
            tagName,
            isContentEditable: false,
            role: null,
          }),
        ).toBeNull();
      }
    }
  });

  it("disengages autoTrim from live sail angles on Q/E/Z/C and cycles reefLevel on R", () => {
    vi.stubGlobal("HTMLElement", FakeElement);
    useAppStore.getState().setMode("simulation");
    useAppStore.getState().setControls({ autoTrim: true, mainSailAngleRad: 0, jibSailAngleRad: 0 });
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({ mainSailAngleRad: -0.4, jibSailAngleRad: -0.25 }),
    );

    const press = (key: string, tagName = "BODY") => {
      const preventDefault = vi.fn();
      handleHelmKeyDown({
        key,
        target: new FakeElement(tagName),
        preventDefault,
      } as unknown as KeyboardEvent);
      return preventDefault;
    };

    const pdQ = press("q");
    expect(pdQ).toHaveBeenCalledOnce();
    expect(useAppStore.getState().controls.autoTrim).toBe(false);
    expect(useAppStore.getState().controls.mainSailAngleRad).toBeCloseTo(
      -0.4 - (5 * Math.PI) / 180,
      6,
    );
    expect(useAppStore.getState().controls.jibSailAngleRad).toBeCloseTo(-0.25, 6);

    const pdR1 = press("r");
    expect(pdR1).toHaveBeenCalledOnce();
    expect(useAppStore.getState().reefLevel).toBe(1);
    press("r");
    expect(useAppStore.getState().reefLevel).toBe(2);
    press("r");
    expect(useAppStore.getState().reefLevel).toBe(0);

    // Focused input never triggers sail/reef hotkeys.
    const pdInput = press("r", "INPUT");
    expect(pdInput).not.toHaveBeenCalled();
    expect(useAppStore.getState().reefLevel).toBe(0);
  });

  it("ignores all helm, sail, and reef hotkeys while any modal dialog is open", () => {
    vi.stubGlobal("HTMLElement", FakeElement);
    useAppStore.getState().setMode("simulation");
    useAppStore.getState().setControls({
      autoTrim: false,
      rudderAngleRad: 0.2,
      mainSailAngleRad: -0.3,
      jibSailAngleRad: -0.2,
    });
    useAppStore.getState().setReefLevel(1);

    const press = (key: string) => {
      const preventDefault = vi.fn();
      handleHelmKeyDown({
        key,
        target: new FakeElement("BODY"),
        preventDefault,
      } as unknown as KeyboardEvent);
      return preventDefault;
    };

    const keys = ["a", "d", "ArrowLeft", "ArrowRight", " ", "q", "e", "z", "c", "r"] as const;
    const modalFlags = [
      () => useAppStore.getState().setSettingsModalOpen(true),
      () => useAppStore.getState().setShortcutHelpOpen(true),
      () => useAppStore.getState().setCourseEditorOpen(true),
      () => useAppStore.getState().setScorecardModalOpen(true),
    ] as const;

    for (const openModal of modalFlags) {
      useAppStore.setState({
        settingsModalOpen: false,
        shortcutHelpOpen: false,
        courseEditorOpen: false,
        scorecardModalOpen: false,
      });
      openModal();
      for (const key of keys) {
        expect(press(key)).not.toHaveBeenCalled();
      }
      const state = useAppStore.getState();
      expect(state.controls.rudderAngleRad).toBeCloseTo(0.2, 6);
      expect(state.controls.mainSailAngleRad).toBeCloseTo(-0.3, 6);
      expect(state.controls.jibSailAngleRad).toBeCloseTo(-0.2, 6);
      expect(state.reefLevel).toBe(1);
    }

    // Native <dialog open> (e.g. ImportModal) also blocks background helm input.
    useAppStore.setState({
      settingsModalOpen: false,
      shortcutHelpOpen: false,
      courseEditorOpen: false,
      scorecardModalOpen: false,
    });
    vi.stubGlobal("document", {
      querySelector: (selector: string) => (selector === "dialog[open]" ? {} : null),
    });
    for (const key of keys) {
      expect(press(key)).not.toHaveBeenCalled();
    }
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(0.2, 6);
    expect(useAppStore.getState().reefLevel).toBe(1);

    // Once closed, helm keys respond normally again.
    vi.stubGlobal("document", { querySelector: () => null });
    expect(press("r")).toHaveBeenCalledOnce();
    expect(useAppStore.getState().reefLevel).toBe(2);
  });
});
