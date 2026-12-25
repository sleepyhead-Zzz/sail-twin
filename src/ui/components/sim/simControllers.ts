import {
  DEG_TO_RAD,
  SEA_STATE_PRESETS,
  type AutopilotMode,
  type SeaStateParams,
  type SeaStatePresetId,
  type WindParams,
} from "@/contracts";
import { deriveSeaStateFromWind, normalizeAngle2Pi } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { MAX_RUDDER_DEG, applyManualRudder, clampRad } from "../../helmControls";

export { applyManualRudder };

export const SEA_PRESET_IDS: readonly SeaStatePresetId[] = ["calm", "moderate", "fresh", "storm"];

const DEFAULT_ACTIVE_GUST_MPS = 2.0;
const DEFAULT_ACTIVE_SHIFT_RAD = 12 * DEG_TO_RAD;

/** Returns the preset id whose wind speed, wave height and period match the current state closely. */
export function findActiveSeaPreset(
  wind: WindParams,
  seaState: SeaStateParams,
): SeaStatePresetId | null {
  for (const id of SEA_PRESET_IDS) {
    const preset = SEA_STATE_PRESETS[id];
    if (
      Math.abs(wind.trueWindSpeedMps - preset.trueWindSpeedMps) <= 0.25 &&
      Math.abs(seaState.waveHeightM - preset.waveHeightM) <= 0.1 &&
      Math.abs(seaState.wavePeriodSec - preset.wavePeriodSec) <= 0.2
    ) {
      return id;
    }
  }
  return null;
}

/** Applies a curated sea-state preset while keeping the current wind bearing and syncing wave direction. */
export function applySeaStatePreset(presetId: SeaStatePresetId): void {
  const { wind, setWind, setSeaState } = useAppStore.getState();
  const preset = SEA_STATE_PRESETS[presetId];
  setWind({ trueWindSpeedMps: preset.trueWindSpeedMps });
  setSeaState({
    waveHeightM: preset.waveHeightM,
    wavePeriodSec: preset.wavePeriodSec,
    waveDirRad: normalizeAngle2Pi(wind.trueWindDirRad),
  });
}

/**
 * Updates wind parameters and, when wind-wave coupling is active, keeps sea state in sync.
 * Speed changes re-derive height, period and direction; bearing-only changes rotate waveDirRad
 * without overwriting curated preset height/period.
 */
export function updateWindWithCoupling(patch: Partial<WindParams>): void {
  const { wind, windWaveCoupled, setWind, setSeaState } = useAppStore.getState();
  const nextWind: WindParams = { ...wind, ...patch };
  setWind(patch);
  if (!windWaveCoupled) return;
  if (patch.trueWindSpeedMps !== undefined) {
    setSeaState(deriveSeaStateFromWind(nextWind));
  } else if (patch.trueWindDirRad !== undefined) {
    setSeaState({ waveDirRad: normalizeAngle2Pi(nextWind.trueWindDirRad) });
  }
}

/** Toggles wind-wave coupling; enabling immediately derives sea state from the current wind. */
export function setWindWaveCoupledWithSync(coupled: boolean): void {
  const { wind, setWindWaveCoupled, setSeaState } = useAppStore.getState();
  setWindWaveCoupled(coupled);
  if (coupled) {
    setSeaState(deriveSeaStateFromWind(wind));
  }
}

/** Enables or disables deterministic wind gusts and oscillating shifts in the store. */
export function toggleWindVariation(enabled: boolean): void {
  const { windVariation, setWindVariation } = useAppStore.getState();
  if (!enabled) {
    setWindVariation({ gustAmplitudeMps: 0, shiftAmplitudeRad: 0 });
    return;
  }
  if (windVariation.gustAmplitudeMps === 0 && windVariation.shiftAmplitudeRad === 0) {
    setWindVariation({
      gustAmplitudeMps: DEFAULT_ACTIVE_GUST_MPS,
      shiftAmplitudeRad: DEFAULT_ACTIVE_SHIFT_RAD,
    });
  }
}

/**
 * Switches autopilot mode, locking the live heading or apparent wind angle on engagement
 * and syncing the live rudder angle back into manual controls on disengage.
 */
export function selectAutopilotMode(mode: AutopilotMode): void {
  const { autopilot, setAutopilot, setControls } = useAppStore.getState();
  if (mode === autopilot.mode) return;
  if (mode === "off") {
    if (telemetryChannel.size > 0) {
      setControls({
        rudderAngleRad: clampRad(telemetryChannel.getLiveFrame().rudderAngleRad, MAX_RUDDER_DEG),
      });
    }
    setAutopilot({ mode: "off" });
    return;
  }
  const live = telemetryChannel.getLiveFrame();
  const targetRad =
    mode === "heading"
      ? normalizeAngle2Pi(live.headingRad)
      : Math.max(-Math.PI, Math.min(Math.PI, live.apparentWindAngleRad));
  setAutopilot({ mode, targetRad });
}

/** Nudges an autopilot target angle, wrapping heading into [0, 2π) and clamping AWA to [-π, π]. */
export function nudgeAutopilotTarget(
  mode: AutopilotMode,
  targetRad: number,
  deltaDeg: number,
): number {
  const next = targetRad + deltaDeg * DEG_TO_RAD;
  if (mode === "heading") return normalizeAngle2Pi(next);
  if (mode === "awa") return Math.max(-Math.PI, Math.min(Math.PI, next));
  return targetRad;
}

/** Applies a degree nudge to the active autopilot target in the store. */
export function nudgeAutopilot(deltaDeg: number): void {
  const { autopilot, setAutopilot } = useAppStore.getState();
  if (autopilot.mode === "off") return;
  setAutopilot({ targetRad: nudgeAutopilotTarget(autopilot.mode, autopilot.targetRad, deltaDeg) });
}
