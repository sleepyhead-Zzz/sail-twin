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
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type TelemetryDataset,
} from "@/contracts";
import { createBuiltinTrackGenerator } from "@/adapters";
import { deriveSeaStateFromWind, getCoursePreset } from "@/domain";
import { collisionChannel, recordingBuffer, telemetryChannel, useAppStore } from "@/store";
import { HudRoot } from "../HudRoot";
import { CollisionNotice } from "../components/CollisionNotice";
import { DatasetSourceBadge } from "../components/ModeSwitchBar";
import { RecordBar } from "../components/RecordBar";
import { SimControlPanel } from "../components/sim/SimControlPanel";
import {
  applyManualRudder,
  applySeaStatePreset,
  findActiveSeaPreset,
  nudgeAutopilot,
  nudgeAutopilotTarget,
  selectAutopilotMode,
  setWindWaveCoupledWithSync,
  toggleWindVariation,
  updateWindWithCoupling,
} from "../components/sim/simControllers";
import { TelemetryHud, formatVmgInUnit } from "../components/telemetry/TelemetryHud";
import { ViewportControls } from "../components/controls";
import { i18next } from "../i18n";
import { resetSimulation, startRecording } from "../recording";

function renderHtml(element: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n: i18next }, element));
}

beforeEach(async () => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  telemetryChannel.reset();
  collisionChannel.reset();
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

  it("clears active maneuverAssist and disengages autopilot when applyManualRudder is invoked", () => {
    useAppStore.getState().setAutopilot({ mode: "heading", targetRad: 1.2 });
    useAppStore.getState().triggerManeuverAssist("tack", 2.0, 5);
    expect(useAppStore.getState().maneuverAssist?.kind).toBe("tack");

    applyManualRudder(12 * DEG_TO_RAD);
    const state = useAppStore.getState();
    expect(state.maneuverAssist).toBeNull();
    expect(state.autopilot.mode).toBe("off");
    expect(state.controls.rudderAngleRad).toBeCloseTo(12 * DEG_TO_RAD, 6);

    // Clamps extreme manual rudder requests symmetrically to MAX_RUDDER_DEG (35°)
    applyManualRudder(90 * DEG_TO_RAD);
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(35 * DEG_TO_RAD, 6);
  });
});

describe("TelemetryHud VMG, wave marker and sea-state readout", () => {
  it("formats upwind, downwind and neutral VMG in knots", () => {
    // Wind from north (0 rad): moving north (vz < 0) is upwind (+VMG), south (vz > 0) is downwind (-VMG).
    expect(formatVmgInUnit({ vx: 0, vz: -5 * KNOTS_TO_MPS, trueWindDirRad: 0 }, "knots")).toEqual({
      value: "5.0",
      direction: "upwind",
    });
    expect(formatVmgInUnit({ vx: 0, vz: 6.4 * KNOTS_TO_MPS, trueWindDirRad: 0 }, "knots")).toEqual({
      value: "6.4",
      direction: "downwind",
    });
    expect(formatVmgInUnit({ vx: 4, vz: 0, trueWindDirRad: 0 }, "knots")).toEqual({
      value: "0.0",
      direction: "neutral",
    });
  });

  it("renders CompassRose wave chevron, VMG arrow and wave/sea row in Pro view", () => {
    useAppStore.getState().setViewMode("pro");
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
  it("collapses 3D AR layer toggles into a compact popover trigger in Showcase and shows all inline in Pro", () => {
    useAppStore.getState().setCameraPreset("cockpit");
    useAppStore.getState().setViewMode("showcase");
    const showcaseHtml = renderHtml(createElement(ViewportControls));
    expect(showcaseHtml).toContain('data-testid="btn-cam-chase"');
    expect(showcaseHtml).toContain('data-testid="btn-cam-stern"');
    expect(showcaseHtml).toContain('data-testid="btn-cam-cockpit"');
    expect(showcaseHtml).toContain('data-testid="btn-cam-overview"');
    expect(showcaseHtml).toContain('data-testid="btn-cam-cinematic"');
    expect(showcaseHtml).toContain('data-testid="btn-layers-popover"');
    expect(showcaseHtml).toMatch(/data-testid="btn-cam-cockpit"[^>]*aria-pressed="true"/);

    useAppStore.getState().setViewMode("pro");
    const proHtml = renderHtml(createElement(ViewportControls));
    expect(proHtml).toContain('data-testid="btn-toggle-airflow"');
    expect(proHtml).toContain('data-testid="btn-toggle-force-vectors"');
    expect(proHtml).toContain('data-testid="btn-toggle-bow-arc"');
    expect(proHtml).toContain('data-testid="btn-toggle-track"');
    expect(proHtml).toContain('data-testid="btn-toggle-laylines"');
    expect(proHtml).toContain('data-testid="btn-toggle-course"');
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
    expect(zhHtml).toContain('aria-label="静音海风浪声"');
  });

  it("renders non-blocking physics loading and error pills in simulation mode", async () => {
    // Hidden in replay mode even if status is set.
    useAppStore.getState().setPhysicsEngineStatus("loading");
    expect(renderHtml(createElement(HudRoot))).not.toContain('data-testid="physics-status-pill"');

    // Shown in simulation mode while loading.
    useAppStore.getState().enterSimulation({ mode: "simulation" });
    const loadingHtml = renderHtml(createElement(HudRoot));
    expect(loadingHtml).toContain('data-testid="physics-status-pill"');
    expect(loadingHtml).toContain('data-status="loading"');
    expect(loadingHtml).toContain("Loading physics engine");

    await i18next.changeLanguage("zh-CN");
    expect(renderHtml(createElement(HudRoot))).toContain("正在加载物理引擎");
    await i18next.changeLanguage("en");

    // Shown with recovery action on error.
    useAppStore.getState().setPhysicsEngineStatus("error");
    const errorHtml = renderHtml(createElement(HudRoot));
    expect(errorHtml).toContain('data-testid="physics-status-pill"');
    expect(errorHtml).toContain('data-status="error"');
    expect(errorHtml).toContain('data-testid="btn-physics-return-replay"');

    // Hidden once ready.
    useAppStore.getState().setPhysicsEngineStatus("ready");
    expect(renderHtml(createElement(HudRoot))).not.toContain('data-testid="physics-status-pill"');
  });

  it("renders a dataset switcher dropdown when multiple datasets are registered", () => {
    const builtin = createBuiltinTrackGenerator().generate();
    const imported: TelemetryDataset = {
      ...builtin,
      meta: { ...builtin.meta, id: "import-csv-1", name: "regatta.csv", source: "imported-csv" },
    };
    const recorded: TelemetryDataset = {
      ...builtin,
      meta: { ...builtin.meta, id: "recorded-1", name: "Recorded simulation", source: "recorded" },
    };

    useAppStore.getState().setActiveDataset(builtin);
    const singleHtml = renderHtml(createElement(DatasetSourceBadge));
    expect(singleHtml).toContain('data-testid="dataset-source-badge"');
    expect(singleHtml).not.toContain('data-testid="dataset-switcher"');

    useAppStore.getState().registerDataset(recorded);
    useAppStore.getState().setActiveDataset(imported);
    const multiHtml = renderHtml(createElement(DatasetSourceBadge));
    expect(multiHtml).toContain('data-testid="dataset-source-badge"');
    expect(multiHtml).toContain('data-source="imported-csv"');
    expect(multiHtml).toContain('data-testid="dataset-switcher"');
    expect(multiHtml).toContain(`value="${builtin.meta.id}"`);
    expect(multiHtml).toContain(`value="${recorded.meta.id}"`);
    expect(multiHtml).toContain(`value="${imported.meta.id}"`);
    expect(multiHtml).toContain("regatta.csv");
  });
});

describe("TelemetryHud replay seaState, VMG DerivedBadge, and collision indicator", () => {
  function makeDataset(overrides: Partial<TelemetryDataset> = {}): TelemetryDataset {
    const frame = createNeutralTelemetryFrame({
      headingRad: 30 * DEG_TO_RAD,
      trueWindDirRad: 0,
      vx: 0,
      vz: -4 * KNOTS_TO_MPS,
    });
    return {
      meta: {
        id: "test-ds",
        name: "Test Track",
        source: "imported-csv",
        durationSec: 10,
        frameCount: 1,
        originGeo: null,
      },
      fieldProvenance: createDefaultFieldProvenance("measured"),
      frames: [frame],
      ...overrides,
    };
  }

  it("displays active dataset DatasetSeaState in replay mode instead of sim store seaState", () => {
    useAppStore.getState().setViewMode("pro");
    useAppStore.getState().setSeaState({
      waveHeightM: 3.3,
      wavePeriodSec: 7.6,
      waveDirRad: 15 * DEG_TO_RAD,
    });
    const base = makeDataset();
    const dataset: TelemetryDataset = {
      ...base,
      meta: {
        ...base.meta,
        seaState: {
          waveHeightM: 0.65,
          wavePeriodSec: 4.9,
          waveDirRad: 210 * DEG_TO_RAD,
        },
      },
    };
    useAppStore.getState().setActiveDataset(dataset);
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 30 * DEG_TO_RAD,
        waveHeightM: 0.12,
      }),
    );

    const replayHtml = renderHtml(createElement(TelemetryHud));
    // waveDeg = 210 - 30 = 180
    expect(replayHtml).toContain('transform="rotate(180)"');
    expect(replayHtml).toContain("0.65");
    expect(replayHtml).toContain("210°");
    expect(replayHtml).toContain("4.9 s");
    expect(replayHtml).not.toContain("3.30");
    expect(replayHtml).not.toContain("7.6 s");

    // In simulation mode, the HUD switches back to the sim store seaState.
    useAppStore.getState().enterSimulation({ mode: "simulation" });
    const simHtml = renderHtml(createElement(TelemetryHud));
    // waveDeg = 15 - 30 = -15
    expect(simHtml).toContain('transform="rotate(-15)"');
    expect(simHtml).toContain("3.30");
    expect(simHtml).toContain("015°");
    expect(simHtml).toContain("7.6 s");
  });

  it("uses default sea state for builtin replay track even when sim seaState was changed to storm", () => {
    useAppStore.getState().setViewMode("pro");
    const builtin = createBuiltinTrackGenerator().generate();
    useAppStore.getState().setActiveDataset(builtin);
    useAppStore.getState().setSeaState({
      waveHeightM: 3.3,
      wavePeriodSec: 7.6,
      waveDirRad: 300 * DEG_TO_RAD,
    });
    telemetryChannel.publishFrame(builtin.frames[0]!);

    const html = renderHtml(createElement(TelemetryHud));
    expect(html).toContain("1.25");
    expect(html).toContain("045°");
    expect(html).toContain("5.8 s");
    expect(html).not.toContain("3.30");
  });

  it("renders DerivedBadge on VMG in Pro view and suppresses per-field derived spam in Showcase view", () => {
    const allMeasured = makeDataset({
      fieldProvenance: {
        ...createDefaultFieldProvenance("measured"),
        pitchRad: "derived",
      },
    });
    useAppStore.getState().setActiveDataset(allMeasured);

    // Showcase (default) shows at most 1 compact summary badge and zero per-field derived badges.
    const showcaseHtml = renderHtml(createElement(TelemetryHud));
    expect(showcaseHtml).toContain('data-view-mode="showcase"');
    expect(showcaseHtml).toContain('data-testid="hud-derived-summary"');
    expect(showcaseHtml).not.toContain('data-testid="badge-derived-');

    // Pro view reveals per-field VMG derived badge whenever vx, vz, or trueWindDirRad is derived.
    useAppStore.getState().setViewMode("pro");
    expect(renderHtml(createElement(TelemetryHud))).not.toContain(
      'data-testid="badge-derived-vmg"',
    );

    for (const key of ["vx", "vz", "trueWindDirRad"] as const) {
      const partial = makeDataset({
        fieldProvenance: {
          ...createDefaultFieldProvenance("measured"),
          [key]: "derived",
        },
      });
      useAppStore.getState().setActiveDataset(partial);
      expect(renderHtml(createElement(TelemetryHud)), `derived ${key}`).toContain(
        'data-testid="badge-derived-vmg"',
      );
    }

    // Derived badges are never shown in simulation mode.
    useAppStore.getState().enterSimulation({ mode: "simulation" });
    expect(renderHtml(createElement(TelemetryHud))).not.toContain(
      'data-testid="badge-derived-vmg"',
    );
  });

  it("shows independent CollisionNotice in simulation mode even when HUD is hidden (D15)", () => {
    useAppStore.getState().enterSimulation({ mode: "simulation" });
    expect(renderHtml(createElement(CollisionNotice))).not.toContain(
      'data-testid="collision-indicator"',
    );

    collisionChannel.pushFields("buoy", "mark-windward", 2.5, 14.2, -9.5, -23.5);
    // TelemetryHud itself no longer renders collision-indicator (extracted to FloatingStatusStack).
    expect(renderHtml(createElement(TelemetryHud))).not.toContain(
      'data-testid="collision-indicator"',
    );

    const hitHtml = renderHtml(createElement(CollisionNotice));
    expect(hitHtml).toContain('data-testid="collision-indicator"');
    expect(hitHtml).toContain("Windward Mark");
    expect(hitHtml).toContain("4.9");

    // Still renders inside HudRoot when layers.hud === false.
    useAppStore.getState().setLayers({ hud: false });
    const hiddenHudHtml = renderHtml(createElement(HudRoot));
    expect(hiddenHudHtml).toContain('data-testid="collision-indicator"');
    expect(hiddenHudHtml).toContain("Windward Mark");

    // Switching back to replay hides live physics collision feedback.
    useAppStore.getState().setMode("replay");
    expect(renderHtml(createElement(CollisionNotice))).not.toContain(
      'data-testid="collision-indicator"',
    );
  });
});

describe("SimControlPanel M1 vessel, reefing, gusts/shifts, and current controls", () => {
  it("renders vessel profile selector, reefing control, wind variation, and ocean current controls", () => {
    useAppStore.getState().setVesselProfileId("trainer-7m");
    useAppStore.getState().setReefLevel(1);
    useAppStore.getState().setCurrent({ speedMps: 1.5, setDirRad: 90 * DEG_TO_RAD });

    const baseHtml = renderHtml(createElement(SimControlPanel));
    expect(baseHtml).toContain('data-testid="btn-vessel-trainer-7m"');
    expect(baseHtml).toContain('data-testid="btn-vessel-racer-11m"');
    expect(baseHtml).toContain('data-testid="btn-vessel-cruiser-13m"');
    expect(baseHtml).toMatch(/data-testid="btn-vessel-trainer-7m"[^>]*aria-pressed="true"/);

    expect(baseHtml).toContain('data-testid="btn-reef-0"');
    expect(baseHtml).toContain('data-testid="btn-reef-1"');
    expect(baseHtml).toContain('data-testid="btn-reef-2"');
    expect(baseHtml).toMatch(/data-testid="btn-reef-1"[^>]*aria-pressed="true"/);

    expect(baseHtml).toContain('data-testid="toggle-wind-variation"');
    expect(baseHtml).not.toContain('data-testid="slider-gust-amplitude"');
    expect(baseHtml).not.toContain('data-testid="slider-shift-amplitude"');

    expect(baseHtml).toContain('data-testid="slider-current-speed"');
    expect(baseHtml).toContain('data-testid="slider-current-dir"');
    expect(baseHtml).toContain("090°");

    toggleWindVariation(true);
    const gustState = useAppStore.getState().windVariation;
    expect(gustState.gustAmplitudeMps).toBeGreaterThan(0);
    expect(gustState.shiftAmplitudeRad).toBeGreaterThan(0);

    const activeHtml = renderHtml(createElement(SimControlPanel));
    expect(activeHtml).toContain('data-testid="slider-gust-amplitude"');
    expect(activeHtml).toContain('data-testid="slider-shift-amplitude"');

    toggleWindVariation(false);
    expect(useAppStore.getState().windVariation.gustAmplitudeMps).toBe(0);
    expect(useAppStore.getState().windVariation.shiftAmplitudeRad).toBe(0);
  });
});

describe("simulation reset on a harbor course", () => {
  it("saves the running take under its course and requests a spawn reset", () => {
    const harbor = getCoursePreset("nearshore-harbor");
    useAppStore.getState().enterSimulation({ handoffPose: null });
    useAppStore.getState().setActiveCourse(harbor);
    startRecording();
    recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: 2, z: -80 }));
    resetSimulation();

    const state = useAppStore.getState();
    expect(state.recordedDataset?.meta.courseId).toBe(harbor.id);
    expect(state.activeCourse).toBe(harbor);
    // A null handoff makes PhysicsWorld start from the course spawn.
    expect(state.handoffPose).toBeNull();
    expect(state.simResetVersion).toBe(1);
  });
});

describe("RecordBar empty recording guard", () => {
  it("disables replay and export buttons when a recorded dataset has zero frames", () => {
    const emptyRecorded: TelemetryDataset = {
      meta: {
        id: "recorded-empty",
        name: "Empty recording",
        source: "recorded",
        durationSec: 0,
        frameCount: 0,
        originGeo: null,
      },
      fieldProvenance: createDefaultFieldProvenance("measured"),
      frames: [],
    };
    useAppStore.getState().setRecordedDataset(emptyRecorded);
    const html = renderHtml(createElement(RecordBar));
    expect(html).toMatch(/data-testid="btn-replay-recorded"[^>]*disabled/);
    expect(html).toMatch(/data-testid="btn-export-json"[^>]*disabled/);
  });
});

describe("i18n regression: CollisionNotice and TelemetryHud bilingual rendering", () => {
  it("localizes boundary, buoy, and harbor obstacle collisions in zh-CN and en without raw IDs", async () => {
    useAppStore.getState().enterSimulation({ mode: "simulation" });
    useAppStore.getState().setActiveCourse(getCoursePreset("windward-leeward"));

    // Boundary collision on course-windward-leeward
    collisionChannel.pushFields("boundary", "course-windward-leeward", 3.6, 20, 0, -430);

    await i18next.changeLanguage("zh-CN");
    const zhBoundaryHtml = renderHtml(createElement(CollisionNotice));
    expect(zhBoundaryHtml).toContain("上下风赛道");
    expect(zhBoundaryHtml).toContain("边界");
    expect(zhBoundaryHtml).toContain("节");
    expect(zhBoundaryHtml).not.toContain("course-windward-leeward");
    expect(zhBoundaryHtml).not.toContain("kn");

    await i18next.changeLanguage("en");
    const enBoundaryHtml = renderHtml(createElement(CollisionNotice));
    expect(enBoundaryHtml).toContain("Windward-Leeward");
    expect(enBoundaryHtml).toContain("kn");
    expect(enBoundaryHtml).not.toContain("course-windward-leeward");

    // Buoy collision on wl-windward
    collisionChannel.pushFields("buoy", "wl-windward", 2.5, 22, 0, -140);

    await i18next.changeLanguage("zh-CN");
    const zhBuoyHtml = renderHtml(createElement(CollisionNotice));
    expect(zhBuoyHtml).toContain("上风标");
    expect(zhBuoyHtml).not.toContain("wl-windward");
    expect(zhBuoyHtml).not.toContain("Windward Mark");

    await i18next.changeLanguage("en");
    const enBuoyHtml = renderHtml(createElement(CollisionNotice));
    expect(enBuoyHtml).toContain("Windward Mark");
    expect(enBuoyHtml).not.toContain("wl-windward");

    // Harbor obstacle collision on bw-west
    useAppStore.getState().setActiveCourse(getCoursePreset("nearshore-harbor"));
    collisionChannel.pushFields("breakwater", "bw-west", 1.8, 25, -88, 0);

    await i18next.changeLanguage("zh-CN");
    const zhObsHtml = renderHtml(createElement(CollisionNotice));
    expect(zhObsHtml).toContain("西防波堤");
    expect(zhObsHtml).not.toContain("bw-west");
    expect(zhObsHtml).not.toContain("West Breakwater");

    await i18next.changeLanguage("en");
    const enObsHtml = renderHtml(createElement(CollisionNotice));
    expect(enObsHtml).toContain("West Breakwater");
    expect(enObsHtml).not.toContain("bw-west");
  });

  it("renders localized compass cardinals and knot units in TelemetryHud for zh-CN and en", async () => {
    useAppStore.getState().setViewMode("pro");
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        headingRad: 45 * DEG_TO_RAD,
        sogMps: 4.5,
        trueWindSpeedMps: 7.0,
        trueWindDirRad: 0,
      }),
    );

    await i18next.changeLanguage("zh-CN");
    const zhHtml = renderHtml(createElement(TelemetryHud));
    for (const cardinal of ["北", "东", "南", "西"]) {
      expect(zhHtml).toContain(`>${cardinal}<`);
    }
    expect(zhHtml).toContain("节");
    expect(zhHtml).not.toContain(">N<");
    expect(zhHtml).not.toContain(">E<");
    expect(zhHtml).not.toContain(">S<");
    expect(zhHtml).not.toContain(">W<");

    await i18next.changeLanguage("en");
    const enHtml = renderHtml(createElement(TelemetryHud));
    for (const cardinal of ["N", "E", "S", "W"]) {
      expect(enHtml).toContain(`>${cardinal}<`);
    }
    expect(enHtml).toContain("kn");
    expect(enHtml).not.toContain(">北<");
  });
});
