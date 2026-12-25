import {
  DEFAULT_PERSISTED_SETTINGS,
  type GraphicsQuality,
  type PersistedSettings,
  type SpeedUnit,
  type WeatherPresetId,
} from "@/contracts";
import { useAppStore } from "@/store";

export const SETTINGS_STORAGE_KEY = "vela-sim.settings";

const VALID_SPEED_UNITS = new Set<SpeedUnit>(["knots", "mps", "kmh"]);
const VALID_QUALITIES = new Set<GraphicsQuality>(["low", "medium", "high"]);
const VALID_WEATHERS = new Set<WeatherPresetId>(["midday", "golden", "squall", "dusk"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Loads persisted user workbench settings from localStorage safely (private-mode resilient). */
export function loadPersistedSettings(): Partial<PersistedSettings> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const result: {
      speedUnit?: SpeedUnit;
      magneticVariationDeg?: number;
      graphicsQuality?: GraphicsQuality;
      audioVolume?: number;
      weatherPreset?: WeatherPresetId;
    } = {};
    if (
      typeof parsed.speedUnit === "string" &&
      VALID_SPEED_UNITS.has(parsed.speedUnit as SpeedUnit)
    ) {
      result.speedUnit = parsed.speedUnit as SpeedUnit;
    }
    if (
      typeof parsed.magneticVariationDeg === "number" &&
      Number.isFinite(parsed.magneticVariationDeg)
    ) {
      result.magneticVariationDeg = parsed.magneticVariationDeg;
    }
    if (
      typeof parsed.graphicsQuality === "string" &&
      VALID_QUALITIES.has(parsed.graphicsQuality as GraphicsQuality)
    ) {
      result.graphicsQuality = parsed.graphicsQuality as GraphicsQuality;
    }
    if (typeof parsed.audioVolume === "number" && Number.isFinite(parsed.audioVolume)) {
      result.audioVolume = parsed.audioVolume;
    }
    if (
      typeof parsed.weatherPreset === "string" &&
      VALID_WEATHERS.has(parsed.weatherPreset as WeatherPresetId)
    ) {
      result.weatherPreset = parsed.weatherPreset as WeatherPresetId;
    }
    return result;
  } catch (error) {
    console.warn("Could not read persisted workbench settings", error);
    return {};
  }
}

/** Saves current workbench settings to localStorage safely. */
export function savePersistedSettings(settings: PersistedSettings): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch (error) {
    console.warn("Could not save workbench settings", error);
    return false;
  }
}

/** Clears saved settings from localStorage and restores defaults in Zustand. */
export function resetPersistedSettings(): void {
  // Apply defaults first so subscribers observe defaults before localStorage key removal.
  useAppStore.getState().applyPersistedSettings(DEFAULT_PERSISTED_SETTINGS);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(SETTINGS_STORAGE_KEY);
    } catch (error) {
      console.warn("Could not clear persisted settings", error);
    }
  }
}

/** Reads current settings fields out of Zustand store. */
export function snapshotStoreSettings(): PersistedSettings {
  const s = useAppStore.getState();
  return {
    speedUnit: s.speedUnit,
    magneticVariationDeg: s.magneticVariationDeg,
    graphicsQuality: s.graphicsQuality,
    audioVolume: s.audioVolume,
    weatherPreset: s.weatherPreset,
  };
}
