import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// In React SSR, Zustand's getServerSnapshot reads initial state instead of live state.
// Forward component selector reads to the real store's getState() during Node test renders.
vi.mock("@/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store")>();
  const liveUseAppStore = Object.assign(
    <T>(selector: (state: ReturnType<typeof actual.useAppStore.getState>) => T): T =>
      selector(actual.useAppStore.getState()),
    actual.useAppStore,
  );
  return { ...actual, useAppStore: liveUseAppStore };
});
import {
  DEG_TO_RAD,
  KNOTS_TO_MPS,
  SEA_STATE_PRESETS,
  createNeutralTelemetryFrame,
} from "@/contracts";
import { deriveSeaStateFromWind } from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { HudRoot } from "../HudRoot";
import {
  SimControlPanel,
  applyManualRudder,
  applySeaStatePreset,
  findActiveSeaPreset,
  nudgeAutopilot,
  nudgeAutopilotTarget,
  selectAutopilotMode,
  setWindWaveCoupledWithSync,
  updateWindWithCoupling,
} from "../components/SimControlPanel";
import { TelemetryHud, formatVmgReadout } from "../components/TelemetryHud";
import { ViewportControls } from "../components/controls";
import { i18next } from "../i18n";

function renderHtml(element: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n: i18next }, element));
}

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  telemetryChannel.reset();
  await i18next.changeLanguage("en");
});

afterEach(async () => {
  await i18next.changeLanguage("en");
});

describe("SimControlPanel sea-state presets and wind-wave coupling", () => {
  it("applies every curated sea-state preset while keeping wind bearing and syncing wave direction", () => {
    useAppStore.getState().setWind({ trueWindDirRad: 120 * DEG_TO_RAD });

    for (const id of ["calm", "moderate", "fresh", "storm"] as const) {
      applySeaStatePreset(id);
      const { wind, seaState } = useAppStore.getState();
      const expected = SEA_STATE_PRESETS[id];
      expect(wind.trueWindSpeedMps).toBe(expected.trueWindSpeedMps);
      expect(wind.trueWindDirRad).toBeCloseTo(120 * DEG_TO_RAD, 8);
      expect(seaState.waveHeightM).toBe(expected.waveHeightM);
      expect(seaState.wavePeriodSec).toBe(expected.wavePeriodSec);
      expect(seaState.waveDirRad).toBeCloseTo(120 * DEG_TO_RAD, 8);
      expect(findActiveSeaPreset(wind, seaState)).toBe(id);
    }
  });

  it("derives sea state in sync on wind changes when coupled, and leaves it independent when uncoupled", () => {
    expect(useAppStore.getState().windWaveCoupled).toBe(true);

    updateWindWithCoupling({ trueWindSpeedMps: 14, trueWindDirRad: 200 * DEG_TO_RAD });
    const coupled = useAppStore.getState();
    const derived = deriveSeaStateFromWind(coupled.wind);
    expect(coupled.seaState.waveHeightM).toBeCloseTo(derived.waveHeightM, 8);
    expect(coupled.seaState.wavePeriodSec).toBeCloseTo(derived.wavePeriodSec, 8);
    expect(coupled.seaState.waveDirRad).toBeCloseTo(derived.waveDirRad, 8);

    setWindWaveCoupledWithSync(false);
    useAppStore
      .getState()
      .setSeaState({ waveHeightM: 2.8, wavePeriodSec: 9.2, waveDirRad: 310 * DEG_TO_RAD });
    updateWindWithCoupling({ trueWindSpeedMps: 4, trueWindDirRad: 15 * DEG_TO_RAD });
    const uncoupled = useAppStore.getState();
    expect(uncoupled.wind.trueWindSpeedMps).toBe(4);
    expect(uncoupled.seaState).toEqual({
      waveHeightM: 2.8,
      wavePeriodSec: 9.2,
      waveDirRad: 310 * DEG_TO_RAD,
    });

    // Turning coupling back ON immediately re-syncs sea state from current wind.
    setWindWaveCoupledWithSync(true);
    const resynced = useAppStore.getState();
    const expectedResync = deriveSeaStateFromWind(resynced.wind);
    expect(resynced.windWaveCoupled).toBe(true);
    expect(resynced.seaState.waveHeightM).toBeCloseTo(expectedResync.waveHeightM, 8);
    expect(resynced.seaState.wavePeriodSec).toBeCloseTo(expectedResync.wavePeriodSec, 8);
    expect(resynced.seaState.waveDirRad).toBeCloseTo(expectedResync.waveDirRad, 8);
  });

  it("rotates only waveDirRad on wind-direction-only edits when coupled, preserving curated preset height/period", () => {
    applySeaStatePreset("storm");
    updateWindWithCoupling({ trueWindDirRad: 210 * DEG_TO_RAD });

    const { wind, seaState } = useAppStore.getState();
    expect(wind.trueWindDirRad).toBeCloseTo(210 * DEG_TO_RAD, 8);
    expect(seaState.waveDirRad).toBeCloseTo(210 * DEG_TO_RAD, 8);
    expect(seaState.waveHeightM).toBe(SEA_STATE_PRESETS.storm.waveHeightM);
    expect(seaState.wavePeriodSec).toBe(SEA_STATE_PRESETS.storm.wavePeriodSec);
    expect(findActiveSeaPreset(wind, seaState)).toBe("storm");
  });

  it("returns null from findActiveSeaPreset when parameters fall outside preset tolerances", () => {
    const { wind: defaultWind, seaState: defaultSea } = useAppStore.getState();
    expect(findActiveSeaPreset(defaultWind, defaultSea)).toBeNull();

    const mod = SEA_STATE_PRESETS.moderate;
    const baseWind = { trueWindSpeedMps: mod.trueWindSpeedMps, trueWindDirRad: 0 };
    const baseSea = {
      waveHeightM: mod.waveHeightM,
      wavePeriodSec: mod.wavePeriodSec,
      waveDirRad: 0,
    };
    expect(
      findActiveSeaPreset(
        { ...baseWind, trueWindSpeedMps: mod.trueWindSpeedMps + 0.2 },
        {
          ...baseSea,
          waveHeightM: mod.waveHeightM + 0.05,
          wavePeriodSec: mod.wavePeriodSec + 0.15,
        },
      ),
    ).toBe("moderate");
    expect(
      findActiveSeaPreset({ ...baseWind, trueWindSpeedMps: mod.trueWindSpeedMps + 0.3 }, baseSea),
    ).toBeNull();
    expect(
      findActiveSeaPreset(baseWind, { ...baseSea, waveHeightM: mod.waveHeightM + 0.15 }),
    ).toBeNull();
    expect(
      findActiveSeaPreset(baseWind, { ...baseSea, wavePeriodSec: mod.wavePeriodSec + 0.25 }),
    ).toBeNull();
  });

  it("renders summary line when coupled and all three wave sliders when uncoupled", () => {
    applySeaStatePreset("fresh");
    const coupledHtml = renderHtml(createElement(SimControlPanel));
    expect(coupledHtml).toContain('data-testid="btn-preset-calm"');
    expect(coupledHtml).toContain('data-testid="btn-preset-moderate"');
    expect(coupledHtml).toContain('data-testid="btn-preset-fresh"');
    expect(coupledHtml).toContain('data-testid="btn-preset-storm"');
    expect(coupledHtml).toMatch(/data-testid="btn-preset-fresh"[^>]*aria-pressed="true"/);
    expect(coupledHtml).toContain('data-testid="toggle-wind-wave-coupled"');
    expect(coupledHtml).toContain('data-testid="sea-state-summary"');
    expect(coupledHtml).not.toContain('data-testid="slider-wave-height"');
    expect(coupledHtml).not.toContain('data-testid="slider-wave-period"');
    expect(coupledHtml).not.toContain('data-testid="slider-wave-dir"');

    setWindWaveCoupledWithSync(false);
    const uncoupledHtml = renderHtml(createElement(SimControlPanel));
    expect(uncoupledHtml).not.toContain('data-testid="sea-state-summary"');
    expect(uncoupledHtml).toContain('data-testid="slider-wave-height"');
    expect(uncoupledHtml).toContain('data-testid="slider-wave-period"');
    expect(uncoupledHtml).toContain('data-testid="slider-wave-dir"');
  });
});

describe("SimControlPanel autopilot controls", () => {
  it("locks live heading or apparent wind angle on engagement and disengages on manual rudder input", () => {
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 215 * DEG_TO_RAD,
        apparentWindAngleRad: -42 * DEG_TO_RAD,
      }),
    );

    selectAutopilotMode("heading");
    expect(useAppStore.getState().autopilot.mode).toBe("heading");
    expect(useAppStore.getState().autopilot.targetRad).toBeCloseTo(215 * DEG_TO_RAD, 8);

    selectAutopilotMode("awa");
    expect(useAppStore.getState().autopilot.mode).toBe("awa");
    expect(useAppStore.getState().autopilot.targetRad).toBeCloseTo(-42 * DEG_TO_RAD, 8);

    // Dragging rudder or clicking Center immediately disengages autopilot.
    applyManualRudder(12 * DEG_TO_RAD);
    expect(useAppStore.getState().autopilot.mode).toBe("off");
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(12 * DEG_TO_RAD, 8);

    selectAutopilotMode("heading");
    expect(useAppStore.getState().autopilot.mode).toBe("heading");
    applyManualRudder(0);
    expect(useAppStore.getState().autopilot.mode).toBe("off");
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(0);
  });

  it("syncs live telemetry rudder angle into manual controls when disengaging autopilot via Manual", () => {
    useAppStore.getState().setControls({ rudderAngleRad: -15 * DEG_TO_RAD });
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 90 * DEG_TO_RAD,
        rudderAngleRad: 18 * DEG_TO_RAD,
      }),
    );

    selectAutopilotMode("heading");
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(-15 * DEG_TO_RAD, 8);

    selectAutopilotMode("off");
    expect(useAppStore.getState().autopilot.mode).toBe("off");
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(18 * DEG_TO_RAD, 8);

    // Clamps out-of-range live rudder angles to MAX_RUDDER_DEG (±35°).
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({ headingRad: 90 * DEG_TO_RAD, rudderAngleRad: 50 * DEG_TO_RAD }),
    );
    selectAutopilotMode("heading");
    selectAutopilotMode("off");
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(35 * DEG_TO_RAD, 8);

    // Leaves manual rudder untouched when telemetryChannel has no frames yet.
    telemetryChannel.reset();
    useAppStore.getState().setControls({ rudderAngleRad: -8 * DEG_TO_RAD });
    useAppStore.getState().setAutopilot({ mode: "heading", targetRad: 1 });
    selectAutopilotMode("off");
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(-8 * DEG_TO_RAD, 8);
  });

  it("wraps heading nudges into [0, 2π) and clamps AWA nudges into [-π, π]", () => {
    expect(nudgeAutopilotTarget("heading", 2 * DEG_TO_RAD, -5)).toBeCloseTo(357 * DEG_TO_RAD, 8);
    expect(nudgeAutopilotTarget("heading", 358 * DEG_TO_RAD, 5)).toBeCloseTo(3 * DEG_TO_RAD, 8);
    expect(nudgeAutopilotTarget("awa", 178 * DEG_TO_RAD, 5)).toBe(Math.PI);
    expect(nudgeAutopilotTarget("awa", -178 * DEG_TO_RAD, -5)).toBe(-Math.PI);

    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ headingRad: 359 * DEG_TO_RAD }));
    selectAutopilotMode("heading");
    nudgeAutopilot(5);
    expect(useAppStore.getState().autopilot.targetRad).toBeCloseTo(4 * DEG_TO_RAD, 8);
    nudgeAutopilot(-1);
    expect(useAppStore.getState().autopilot.targetRad).toBeCloseTo(3 * DEG_TO_RAD, 8);
  });

  it("renders autopilot mode buttons and reveals nudge controls only when engaged", () => {
    const manualHtml = renderHtml(createElement(SimControlPanel));
    expect(manualHtml).toContain('data-testid="btn-ap-off"');
    expect(manualHtml).toContain('data-testid="btn-ap-heading"');
    expect(manualHtml).toContain('data-testid="btn-ap-awa"');
    expect(manualHtml).not.toContain('data-testid="ap-target-readout"');
    expect(manualHtml).not.toContain('data-testid="btn-ap-step--5"');

    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({ headingRad: 45 * DEG_TO_RAD, rudderAngleRad: 14 * DEG_TO_RAD }),
    );
    selectAutopilotMode("heading");
    const engagedHtml = renderHtml(createElement(SimControlPanel));
    expect(engagedHtml).toContain('data-testid="ap-target-readout"');
    expect(engagedHtml).toContain("045°");
    expect(engagedHtml).toContain('data-testid="btn-ap-step--5"');
    expect(engagedHtml).toContain('data-testid="btn-ap-step--1"');
    expect(engagedHtml).toContain('data-testid="btn-ap-step-1"');
    expect(engagedHtml).toContain('data-testid="btn-ap-step-5"');
    // Rudder slider tracks live autopilot helm (14° S) instead of stale manual 0°.
    expect(engagedHtml).toMatch(
      /data-testid="slider-rudder"[^>]*aria-valuetext="14° S"[^>]*value="14"/,
    );

    applyManualRudder(0);
    const disengagedHtml = renderHtml(createElement(SimControlPanel));
    expect(disengagedHtml).toMatch(
      /data-testid="slider-rudder"[^>]*aria-valuetext="0°"[^>]*value="0"/,
    );
  });
});

describe("TelemetryHud VMG, wave marker and sea-state readout", () => {
  it("formats upwind, downwind and neutral VMG in knots", () => {
    // Wind from north (0 rad): moving north (vz < 0) is upwind (+VMG), south (vz > 0) is downwind (-VMG).
    expect(formatVmgReadout({ vx: 0, vz: -5 * KNOTS_TO_MPS, trueWindDirRad: 0 })).toEqual({
      knots: "5.0",
      direction: "upwind",
    });
    expect(formatVmgReadout({ vx: 0, vz: 6.4 * KNOTS_TO_MPS, trueWindDirRad: 0 })).toEqual({
      knots: "6.4",
      direction: "downwind",
    });
    expect(formatVmgReadout({ vx: 4, vz: 0, trueWindDirRad: 0 })).toEqual({
      knots: "0.0",
      direction: "neutral",
    });
  });

  it("renders CompassRose wave chevron, VMG arrow and wave/sea row", () => {
    useAppStore.getState().setSeaState({
      waveHeightM: 2.3,
      wavePeriodSec: 6.8,
      waveDirRad: 135 * DEG_TO_RAD,
    });
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 45 * DEG_TO_RAD,
        trueWindDirRad: 0,
        vx: 0,
        vz: -4.5 * KNOTS_TO_MPS,
        waveHeightM: 0.42,
      }),
    );

    const html = renderHtml(createElement(TelemetryHud));
    // waveDeg = 135 - 45 = 90
    expect(html).toContain('data-testid="compass-wave-marker"');
    expect(html).toContain('transform="rotate(90)"');
    expect(html).toContain('data-testid="hud-vmg"');
    expect(html).toContain("↑");
    expect(html).toContain("4.5");
    expect(html).toContain('data-testid="hud-sea"');
    expect(html).toContain("2.30");
    expect(html).toContain("135°");
    expect(html).toContain("6.8 s");

    // Flip velocity downwind to verify downward arrow.
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 180 * DEG_TO_RAD,
        trueWindDirRad: 0,
        vx: 0,
        vz: 3.2 * KNOTS_TO_MPS,
      }),
    );
    const downwindHtml = renderHtml(createElement(TelemetryHud));
    expect(downwindHtml).toContain("↓");
    expect(downwindHtml).toContain("3.2");
  });
});

describe("ViewportControls and HudRoot header toggles", () => {
  it("exposes cockpit camera preset button in ViewportControls", () => {
    useAppStore.getState().setCameraPreset("cockpit");
    const html = renderHtml(createElement(ViewportControls));
    expect(html).toContain('data-testid="btn-cam-chase"');
    expect(html).toContain('data-testid="btn-cam-stern"');
    expect(html).toContain('data-testid="btn-cam-cockpit"');
    expect(html).toContain('data-testid="btn-cam-overview"');
    expect(html).toMatch(/data-testid="btn-cam-cockpit"[^>]*aria-pressed="true"/);
  });

  it("renders accessible header audio mute/unmute toggle reflecting store state", async () => {
    const mutedHtml = renderHtml(createElement(HudRoot));
    expect(mutedHtml).toMatch(
      /data-testid="btn-toggle-audio"[^>]*aria-pressed="false"[^>]*aria-label="Enable ocean audio"/,
    );

    useAppStore.getState().setAudioEnabled(true);
    const activeHtml = renderHtml(createElement(HudRoot));
    expect(activeHtml).toMatch(
      /data-testid="btn-toggle-audio"[^>]*aria-pressed="true"[^>]*aria-label="Mute ocean audio"/,
    );

    await i18next.changeLanguage("zh-CN");
    const zhHtml = renderHtml(createElement(HudRoot));
    expect(zhHtml).toContain('aria-label="静音海洋音效"');
  });
});
