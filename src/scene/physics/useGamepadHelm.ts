import { useEffect } from "react";
import { useFrame } from "@react-three/fiber";
import { MAX_RUDDER_RAD } from "@/contracts";
import { useAppStore } from "@/store";

export const GAMEPAD_DEADZONE = 0.14;
const SAIL_TRIM_RATE_RAD_S = 1.1;

export interface GamepadButtonLike {
  readonly pressed?: boolean;
  readonly value: number;
}

export interface GamepadLike {
  readonly id: string;
  readonly connected: boolean;
  readonly axes: readonly number[];
  readonly buttons: readonly GamepadButtonLike[];
}

export interface GamepadHelmInput {
  connected: boolean;
  hasRudderInput: boolean;
  rudderAngleRad: number;
  mainTrimDeltaRad: number;
  jibTrimDeltaRad: number;
}

/**
 * Zero-allocation live gamepad helm channel written in `useFrame` (priority -3) and read by
 * `PhysicsWorld` (priority -2) with strictly zero React/Zustand writes per frame.
 */
export const gamepadHelmInput: GamepadHelmInput = {
  connected: false,
  hasRudderInput: false,
  rudderAngleRad: 0,
  mainTrimDeltaRad: 0,
  jibTrimDeltaRad: 0,
};

/** Symmetric radial deadzone with smooth linear rescaling into [-1, 1]. */
export function applyDeadzone(raw: number, deadzone = GAMEPAD_DEADZONE): number {
  if (!Number.isFinite(raw)) return 0;
  const abs = Math.abs(raw);
  if (abs <= deadzone) return 0;
  const scaled = Math.min(1, (abs - deadzone) / Math.max(1e-6, 1 - deadzone));
  return Math.sign(raw) * scaled;
}

/**
 * Maps standard W3C Gamepad axes/triggers into rudder angle & manual sail trim deltas (zero alloc):
 * - Left stick X (`axes[0]`): direct rudder deflection in `[-MAX_RUDDER_RAD, +MAX_RUDDER_RAD]`
 * - Right stick Y (`axes[3]`) or triggers (`buttons[6]` LT / `buttons[7]` RT): mainsail trim delta
 * - Right stick X (`axes[2]`): jib trim delta
 */
export function sampleGamepadAxes(
  pad: GamepadLike | null | undefined,
  dtSec: number,
  out: GamepadHelmInput = {
    connected: false,
    hasRudderInput: false,
    rudderAngleRad: 0,
    mainTrimDeltaRad: 0,
    jibTrimDeltaRad: 0,
  },
): GamepadHelmInput {
  if (!pad || !pad.connected) {
    out.connected = false;
    out.hasRudderInput = false;
    out.rudderAngleRad = 0;
    out.mainTrimDeltaRad = 0;
    out.jibTrimDeltaRad = 0;
    return out;
  }

  const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 0.1) : 0;
  const stickX = applyDeadzone(pad.axes[0] ?? 0);
  const stickMainY = applyDeadzone(pad.axes[3] ?? 0);
  const stickJibX = applyDeadzone(pad.axes[2] ?? 0);

  const lt = applyDeadzone(pad.buttons[6]?.value ?? 0, 0.08);
  const rt = applyDeadzone(pad.buttons[7]?.value ?? 0, 0.08);
  const triggerMain = rt - lt;
  const mainDrive = Math.abs(triggerMain) > Math.abs(stickMainY) ? triggerMain : -stickMainY;

  out.connected = true;
  out.hasRudderInput = stickX !== 0;
  out.rudderAngleRad = stickX === 0 ? 0 : stickX * MAX_RUDDER_RAD;
  out.mainTrimDeltaRad = mainDrive === 0 ? 0 : mainDrive * SAIL_TRIM_RATE_RAD_S * dt;
  out.jibTrimDeltaRad = stickJibX === 0 ? 0 : stickJibX * SAIL_TRIM_RATE_RAD_S * dt;
  return out;
}

function findActiveGamepad(): GamepadLike | null {
  if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return null;
  const pads = navigator.getGamepads();
  if (!pads) return null;
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (pad && pad.connected) return pad;
  }
  return null;
}

export function resetGamepadHelmInput(): void {
  gamepadHelmInput.connected = false;
  gamepadHelmInput.hasRudderInput = false;
  gamepadHelmInput.rudderAngleRad = 0;
  gamepadHelmInput.mainTrimDeltaRad = 0;
  gamepadHelmInput.jibTrimDeltaRad = 0;
}

/**
 * Bridges browser Gamepad API hardware events & 60fps axis polling into `gamepadHelmInput`.
 * Zustand `setGamepadStatus` is called ONLY on connect/disconnect events (never inside `useFrame`).
 */
export function GamepadHelmBridge() {
  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const syncConnection = () => {
      const active = findActiveGamepad();
      const store = useAppStore.getState();
      if (active) {
        if (!store.gamepadConnected || store.gamepadName !== active.id) {
          store.setGamepadStatus(true, active.id);
        }
      } else {
        resetGamepadHelmInput();
        if (store.gamepadConnected || store.gamepadName !== null) {
          store.setGamepadStatus(false, null);
        }
      }
    };

    syncConnection();
    window.addEventListener("gamepadconnected", syncConnection);
    window.addEventListener("gamepaddisconnected", syncConnection);
    return () => {
      window.removeEventListener("gamepadconnected", syncConnection);
      window.removeEventListener("gamepaddisconnected", syncConnection);
      resetGamepadHelmInput();
    };
  }, []);

  useFrame((_, delta) => {
    const { mode } = useAppStore.getState();
    if (mode !== "simulation" && mode !== "training") {
      if (
        gamepadHelmInput.hasRudderInput ||
        gamepadHelmInput.rudderAngleRad !== 0 ||
        gamepadHelmInput.mainTrimDeltaRad !== 0 ||
        gamepadHelmInput.jibTrimDeltaRad !== 0
      ) {
        gamepadHelmInput.hasRudderInput = false;
        gamepadHelmInput.rudderAngleRad = 0;
        gamepadHelmInput.mainTrimDeltaRad = 0;
        gamepadHelmInput.jibTrimDeltaRad = 0;
      }
      return;
    }
    sampleGamepadAxes(findActiveGamepad(), delta, gamepadHelmInput);
  }, -3);

  return null;
}
