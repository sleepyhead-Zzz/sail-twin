import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEA_STATE,
  DEG_TO_RAD,
  createNeutralTelemetryFrame,
  type SeaStateParams,
} from "@/contracts";
import { getCoursePreset } from "@/domain";
import { isOceanAudioActive, resolveAudioStatus } from "../audio/OceanAudio";
import {
  TACK_HYSTERESIS_RAD,
  WINCH_CLICK_COOLDOWN_SEC,
  WINCH_CLICK_THRESHOLD_RAD,
  computeAirhornParams,
  computeCollisionThudParams,
  computeMarkChimeParams,
  computeOceanAudioMix,
  computeSailSnapParams,
  computeWinchClickParams,
  createEmptySfxTriggerOutput,
  createSfxTrackerState,
  createSilentOceanAudioMix,
  createTackSnapDetectorState,
  detectTackSignCross,
  resetTackSnapDetectorState,
  shouldTriggerWinchClick,
  stepSfxTriggers,
} from "../audio/audioMix";
import {
  CAMERA_WAVE_CLEARANCE_M,
  CINEMATIC_SHOTS,
  CINEMATIC_SHOT_DURATION_SEC,
  COCKPIT_MAX_ROLL_RAD,
  COCKPIT_ROLL_FOLLOW_RATIO,
  COCKPIT_WAVE_CLEARANCE_M,
  clampCameraAboveWave,
  computeCockpitRollRad,
  createCinematicDirectorState,
  resetCinematicDirector,
  resolveHelmSide,
  resolvePresetView,
  stepCinematicDirector,
  yieldCinematicDirector,
} from "../camera/BoatCameraRig";
import { getVesselVisual } from "../boat/vesselVisuals";
import { VESSEL_PROFILE_IDS } from "@/domain";

describe("camera helpers", () => {
  describe("clampCameraAboveWave", () => {
    it("lifts a camera below the wave surface or inside the clearance margin", () => {
      expect(clampCameraAboveWave(0.2, 1.4, CAMERA_WAVE_CLEARANCE_M)).toBeCloseTo(2.05, 10);
      expect(clampCameraAboveWave(1.6, 1.4, CAMERA_WAVE_CLEARANCE_M)).toBeCloseTo(2.05, 10);
      expect(clampCameraAboveWave(1.5, 1.4, COCKPIT_WAVE_CLEARANCE_M)).toBeCloseTo(1.85, 10);
    });

    it("preserves camera elevation when already above wave plus clearance", () => {
      expect(clampCameraAboveWave(6.5, 1.4, CAMERA_WAVE_CLEARANCE_M)).toBe(6.5);
      expect(clampCameraAboveWave(2.1, 1.4, COCKPIT_WAVE_CLEARANCE_M)).toBe(2.1);
    });

    it("enforces clearance over negative wave troughs as well", () => {
      expect(clampCameraAboveWave(-1.5, -1.2, COCKPIT_WAVE_CLEARANCE_M)).toBeCloseTo(-0.75, 10);
      expect(clampCameraAboveWave(-0.5, -1.2, CAMERA_WAVE_CLEARANCE_M)).toBe(-0.5);
    });
  });

  describe("computeCockpitRollRad", () => {
    it("follows 35% of heel within the comfort range with odd symmetry", () => {
      expect(computeCockpitRollRad(0)).toBe(0);
      expect(computeCockpitRollRad(0.2)).toBeCloseTo(0.2 * COCKPIT_ROLL_FOLLOW_RATIO, 10);
      expect(computeCockpitRollRad(-0.4)).toBeCloseTo(-0.4 * COCKPIT_ROLL_FOLLOW_RATIO, 10);
      expect(computeCockpitRollRad(-0.3)).toBe(-computeCockpitRollRad(0.3));
    });

    it("clamps extreme heel symmetrically at ±18 degrees", () => {
      const cap = 18 * DEG_TO_RAD;
      expect(COCKPIT_MAX_ROLL_RAD).toBeCloseTo(cap, 10);
      expect(computeCockpitRollRad(1.0)).toBeCloseTo(cap, 10);
      expect(computeCockpitRollRad(-1.2)).toBeCloseTo(-cap, 10);
      expect(computeCockpitRollRad(Math.PI / 2)).toBeCloseTo(cap, 10);
      expect(computeCockpitRollRad(-Math.PI / 2)).toBeCloseTo(-cap, 10);
    });
  });

  describe("per-vessel views", () => {
    it("seats the helm to windward, away from the boom, and holds it through a tack", () => {
      expect(resolveHelmSide(0.4, 1)).toBe(-1);
      expect(resolveHelmSide(-0.4, -1)).toBe(1);
      expect(resolveHelmSide(0.02, 1)).toBe(1);
      expect(resolveHelmSide(-0.02, -1)).toBe(-1);
    });

    it("keeps the cockpit eye inside every hull, and mirrors it from side to side", () => {
      for (const id of VESSEL_PROFILE_IDS) {
        const { hull } = getVesselVisual(id);
        const starboard = resolvePresetView("cockpit", id, 0, 1);
        const port = resolvePresetView("cockpit", id, 0, -1);
        const eye = starboard.focus.clone().add(starboard.offset);
        const portEye = port.focus.clone().add(port.offset);
        expect(eye.x).toBeGreaterThan(0);
        expect(eye.x).toBeLessThan(hull.halfBeamM);
        expect(eye.z).toBeLessThan(hull.transomZM);
        expect(eye.y).toBeGreaterThan(hull.freeboardM + 0.5);
        expect(portEye.toArray()).toEqual([-eye.x, eye.y, eye.z]);
        // The same view object every frame, so the camera rig allocates nothing.
        expect(resolvePresetView("cockpit", id, 0, 1)).toBe(starboard);
      }
    });
  });

  describe("cinematic auto-director", () => {
    it("cycles across 4 distinct broadcast shots every ~9s and wraps smoothly", () => {
      expect(CINEMATIC_SHOTS).toHaveLength(4);
      expect(CINEMATIC_SHOT_DURATION_SEC).toBe(9);
      const ids = new Set(CINEMATIC_SHOTS.map((shot) => shot.id));
      expect(ids.size).toBe(4);

      const director = createCinematicDirectorState();
      expect(director.shotIndex).toBe(0);

      // Stepping 8.5s in 0.25s slices holds shot 0.
      for (let i = 0; i < 34; i++) {
        expect(stepCinematicDirector(director, 0.25)).toBe(false);
      }
      expect(director.shotIndex).toBe(0);

      // Stepping past 9s triggers shot 1.
      let switched = false;
      for (let i = 0; i < 4; i++) {
        if (stepCinematicDirector(director, 0.25)) switched = true;
      }
      expect(switched).toBe(true);
      expect(director.shotIndex).toBe(1);

      // Advance through shots 2, 3, and wrap back to 0.
      for (const expected of [2, 3, 0]) {
        let changed = false;
        for (let i = 0; i < 40; i++) {
          if (stepCinematicDirector(director, 0.25)) {
            changed = true;
            break;
          }
        }
        expect(changed).toBe(true);
        expect(director.shotIndex).toBe(expected);
      }
    });

    it("yields immediately on user orbit drag/wheel and resumes cleanly when reset", () => {
      const director = createCinematicDirectorState();
      stepCinematicDirector(director, 0.25);
      yieldCinematicDirector(director);
      expect(director.userYielded).toBe(true);

      // Even after 30 seconds of stepping, cinematic director never fights user control.
      for (let i = 0; i < 120; i++) {
        expect(stepCinematicDirector(director, 0.25)).toBe(false);
      }
      expect(director.shotIndex).toBe(0);

      // Re-entering cinematic preset resets userYielded cleanly.
      resetCinematicDirector(director);
      expect(director.userYielded).toBe(false);
      let advanced = false;
      for (let i = 0; i < 40; i++) {
        if (stepCinematicDirector(director, 0.25)) {
          advanced = true;
          break;
        }
      }
      expect(advanced).toBe(true);
      expect(director.shotIndex).toBe(1);
    });
  });
});

describe("computeOceanAudioMix", () => {
  const stormSea: SeaStateParams = {
    waveHeightM: 3.3,
    wavePeriodSec: 7.6,
    waveDirRad: Math.PI / 4,
  };

  it("outputs strictly zero gains when inactive even in storm and luffing conditions", () => {
    const frame = createNeutralTelemetryFrame({
      apparentWindSpeedMps: 22,
      apparentWindAngleRad: 5 * DEG_TO_RAD,
      sogMps: 8,
      pitchRad: -0.25,
      waveHeightM: 2.1,
    });
    const mix = computeOceanAudioMix(frame, stormSea, false);
    expect(mix.masterGain).toBe(0);
    expect(mix.windGain).toBe(0);
    expect(mix.swellGain).toBe(0);
    expect(mix.wakeGain).toBe(0);
    expect(mix.luffGain).toBe(0);
    for (const value of Object.values(mix)) expect(Number.isFinite(value)).toBe(true);
    expect(mix.windFreqHz).toBeGreaterThan(0);
    expect(mix.swellFreqHz).toBeGreaterThan(0);
    expect(mix.wakeFreqHz).toBeGreaterThan(0);
    expect(mix.luffFreqHz).toBeGreaterThan(0);
    expect(mix.luffRateHz).toBeGreaterThan(0);
  });

  it("responds monotonically to apparent wind speed", () => {
    const speeds = [0, 4, 10, 20];
    const mixes = speeds.map((apparentWindSpeedMps) =>
      computeOceanAudioMix(
        createNeutralTelemetryFrame({ apparentWindSpeedMps, apparentWindAngleRad: Math.PI / 2 }),
        DEFAULT_SEA_STATE,
        true,
      ),
    );
    expect(mixes[0]!.masterGain).toBeGreaterThan(0);
    expect(mixes[0]!.windGain).toBe(0);
    for (let i = 1; i < mixes.length; i++) {
      expect(mixes[i]!.windGain).toBeGreaterThan(mixes[i - 1]!.windGain);
      expect(mixes[i]!.windFreqHz).toBeGreaterThan(mixes[i - 1]!.windFreqHz);
    }
  });

  it("responds monotonically to sea-state wave height and live heave amplitude", () => {
    const heights = [0, 0.5, 1.5, 3.3];
    const bySeaState = heights.map((waveHeightM) =>
      computeOceanAudioMix(
        createNeutralTelemetryFrame(),
        { ...DEFAULT_SEA_STATE, waveHeightM },
        true,
      ),
    );
    expect(bySeaState[0]!.swellGain).toBe(0);
    for (let i = 1; i < bySeaState.length; i++) {
      expect(bySeaState[i]!.swellGain).toBeGreaterThan(bySeaState[i - 1]!.swellGain);
      expect(bySeaState[i]!.swellFreqHz).toBeGreaterThan(bySeaState[i - 1]!.swellFreqHz);
    }

    const level = computeOceanAudioMix(
      createNeutralTelemetryFrame({ waveHeightM: 0 }),
      DEFAULT_SEA_STATE,
      true,
    );
    const crest = computeOceanAudioMix(
      createNeutralTelemetryFrame({ waveHeightM: 1.4 }),
      DEFAULT_SEA_STATE,
      true,
    );
    const trough = computeOceanAudioMix(
      createNeutralTelemetryFrame({ waveHeightM: -1.4 }),
      DEFAULT_SEA_STATE,
      true,
    );
    expect(crest.swellGain).toBeGreaterThan(level.swellGain);
    expect(trough.swellGain).toBeCloseTo(crest.swellGain, 10);
  });

  it("responds monotonically to SOG and bow pitch plunge", () => {
    const speeds = [0, 2, 5, 9];
    const bySog = speeds.map((sogMps) =>
      computeOceanAudioMix(createNeutralTelemetryFrame({ sogMps }), DEFAULT_SEA_STATE, true),
    );
    expect(bySog[0]!.wakeGain).toBe(0);
    for (let i = 1; i < bySog.length; i++) {
      expect(bySog[i]!.wakeGain).toBeGreaterThan(bySog[i - 1]!.wakeGain);
      expect(bySog[i]!.wakeFreqHz).toBeGreaterThan(bySog[i - 1]!.wakeFreqHz);
    }

    const bowUp = computeOceanAudioMix(
      createNeutralTelemetryFrame({ sogMps: 4, pitchRad: 0.15 }),
      DEFAULT_SEA_STATE,
      true,
    );
    const level = computeOceanAudioMix(
      createNeutralTelemetryFrame({ sogMps: 4, pitchRad: 0 }),
      DEFAULT_SEA_STATE,
      true,
    );
    const plunging = computeOceanAudioMix(
      createNeutralTelemetryFrame({ sogMps: 4, pitchRad: -0.2 }),
      DEFAULT_SEA_STATE,
      true,
    );
    expect(bowUp.wakeGain).toBeCloseTo(level.wakeGain, 10);
    expect(plunging.wakeGain).toBeGreaterThan(level.wakeGain);
    expect(plunging.wakeFreqHz).toBeGreaterThan(level.wakeFreqHz);
  });

  it("triggers luffing flutter only inside |AWA| < 36° and apparent wind > 1.5 m/s", () => {
    const outsideAngle = computeOceanAudioMix(
      createNeutralTelemetryFrame({
        apparentWindSpeedMps: 10,
        apparentWindAngleRad: 40 * DEG_TO_RAD,
      }),
      DEFAULT_SEA_STATE,
      true,
    );
    const atBoundary = computeOceanAudioMix(
      createNeutralTelemetryFrame({
        apparentWindSpeedMps: 10,
        apparentWindAngleRad: 36 * DEG_TO_RAD,
      }),
      DEFAULT_SEA_STATE,
      true,
    );
    const tooLightWind = computeOceanAudioMix(
      createNeutralTelemetryFrame({
        apparentWindSpeedMps: 1.5,
        apparentWindAngleRad: 10 * DEG_TO_RAD,
      }),
      DEFAULT_SEA_STATE,
      true,
    );
    expect(outsideAngle.luffGain).toBe(0);
    expect(atBoundary.luffGain).toBe(0);
    expect(tooLightWind.luffGain).toBe(0);

    const partial = computeOceanAudioMix(
      createNeutralTelemetryFrame({
        apparentWindSpeedMps: 8,
        apparentWindAngleRad: 26 * DEG_TO_RAD,
      }),
      DEFAULT_SEA_STATE,
      true,
    );
    const headToWind = computeOceanAudioMix(
      createNeutralTelemetryFrame({
        apparentWindSpeedMps: 8,
        apparentWindAngleRad: 10 * DEG_TO_RAD,
      }),
      DEFAULT_SEA_STATE,
      true,
    );
    const portHeadToWind = computeOceanAudioMix(
      createNeutralTelemetryFrame({
        apparentWindSpeedMps: 8,
        apparentWindAngleRad: -10 * DEG_TO_RAD,
      }),
      DEFAULT_SEA_STATE,
      true,
    );
    const strongHeadToWind = computeOceanAudioMix(
      createNeutralTelemetryFrame({
        apparentWindSpeedMps: 18,
        apparentWindAngleRad: 10 * DEG_TO_RAD,
      }),
      DEFAULT_SEA_STATE,
      true,
    );

    expect(partial.luffGain).toBeGreaterThan(0);
    expect(headToWind.luffGain).toBeGreaterThan(partial.luffGain);
    expect(portHeadToWind.luffGain).toBeCloseTo(headToWind.luffGain, 10);
    expect(strongHeadToWind.luffGain).toBeGreaterThan(headToWind.luffGain);
    expect(strongHeadToWind.luffRateHz).toBeGreaterThan(headToWind.luffRateHz);
  });

  it("stays finite and bounded under extreme positive and negative inputs", () => {
    const cases = [
      {
        frame: createNeutralTelemetryFrame({
          apparentWindSpeedMps: 250,
          apparentWindAngleRad: 0,
          sogMps: 120,
          pitchRad: -4,
          waveHeightM: 40,
        }),
        sea: { waveHeightM: 50, wavePeriodSec: 12, waveDirRad: 0 },
      },
      {
        frame: createNeutralTelemetryFrame({
          apparentWindSpeedMps: -20,
          apparentWindAngleRad: -Math.PI,
          sogMps: -10,
          pitchRad: 4,
          waveHeightM: -40,
        }),
        sea: { waveHeightM: -5, wavePeriodSec: 3, waveDirRad: 0 },
      },
    ];

    for (const { frame, sea } of cases) {
      const mix = computeOceanAudioMix(frame, sea, true);
      for (const value of Object.values(mix)) expect(Number.isFinite(value)).toBe(true);
      for (const gain of [
        mix.masterGain,
        mix.windGain,
        mix.swellGain,
        mix.wakeGain,
        mix.luffGain,
      ]) {
        expect(gain).toBeGreaterThanOrEqual(0);
        expect(gain).toBeLessThanOrEqual(1);
      }
      for (const freq of [mix.windFreqHz, mix.swellFreqHz, mix.wakeFreqHz, mix.luffFreqHz]) {
        expect(freq).toBeGreaterThan(20);
        expect(freq).toBeLessThan(20000);
      }
      expect(mix.luffRateHz).toBeGreaterThan(0);
      expect(mix.luffRateHz).toBeLessThan(30);
    }
  });

  it("supports allocation-free in-place output reuse", () => {
    const out = createSilentOceanAudioMix();
    const returned = computeOceanAudioMix(
      createNeutralTelemetryFrame({ apparentWindSpeedMps: 9, sogMps: 4 }),
      DEFAULT_SEA_STATE,
      true,
      out,
    );
    expect(returned).toBe(out);
    expect(out.masterGain).toBeGreaterThan(0);
    expect(out.windGain).toBeGreaterThan(0);
  });

  it("scales masterGain by audioVolume and enables rain ambience strictly in squall weather", () => {
    const frame = createNeutralTelemetryFrame({ apparentWindSpeedMps: 12, sogMps: 5 });
    const full = computeOceanAudioMix(frame, DEFAULT_SEA_STATE, true, undefined, {
      volume: 1,
      weatherPreset: "golden",
    });
    const half = computeOceanAudioMix(frame, DEFAULT_SEA_STATE, true, undefined, {
      volume: 0.5,
      weatherPreset: "golden",
    });
    const mutedVol = computeOceanAudioMix(frame, DEFAULT_SEA_STATE, true, undefined, {
      volume: 0,
      weatherPreset: "squall",
    });
    const squall = computeOceanAudioMix(frame, DEFAULT_SEA_STATE, true, undefined, {
      volume: 0.8,
      weatherPreset: "squall",
    });

    expect(half.masterGain).toBeCloseTo(full.masterGain * 0.5, 10);
    expect(mutedVol.masterGain).toBe(0);
    expect(mutedVol.rainGain).toBe(0);
    expect(full.rainGain).toBe(0);
    expect(squall.rainGain).toBeGreaterThan(0.2);
    expect(squall.rainFreqHz).toBeGreaterThan(2400);
  });

  it("computes stronger low-frequency collision thuds for dock/breakwater vs buoy and scales with impact speed", () => {
    const gentleBuoy = computeCollisionThudParams("buoy", 1.0, 1);
    const hardBuoy = computeCollisionThudParams("buoy", 6.0, 1);
    const hardWall = computeCollisionThudParams("breakwater", 6.0, 1);
    const muted = computeCollisionThudParams("dock", 6.0, 0);

    expect(hardBuoy.gain).toBeGreaterThan(gentleBuoy.gain);
    expect(hardWall.gain).toBeGreaterThan(hardBuoy.gain);
    expect(hardWall.startFreqHz).toBeLessThan(hardBuoy.startFreqHz);
    expect(muted.gain).toBe(0);
  });

  it("maps Web Audio states accurately to muted, unsupported, blocked, and active AudioStatus", () => {
    expect(resolveAudioStatus(false, true, "running", false)).toBe("muted");
    expect(resolveAudioStatus(false, false, null, false)).toBe("muted");
    expect(resolveAudioStatus(true, false, null, false)).toBe("unsupported");
    expect(resolveAudioStatus(true, true, "suspended", true)).toBe("blocked");
    expect(resolveAudioStatus(true, true, "suspended", false)).toBe("blocked");
    expect(resolveAudioStatus(true, true, "running", false)).toBe("active");
  });

  it("silences audio at the end of a non-loop replay while keeping looped replay and live/sim active", () => {
    const dataset = {
      meta: {
        id: "ds-1",
        name: "Test",
        source: "builtin" as const,
        durationSec: 60,
        frameCount: 61,
        originGeo: null,
      },
    };
    const nonLoopPlaying = { isPlaying: true, loop: false, durationSec: 60 };
    const loopPlaying = { isPlaying: true, loop: true, durationSec: 60 };
    const paused = { isPlaying: false, loop: false, durationSec: 60 };

    expect(isOceanAudioActive(false, "simulation", nonLoopPlaying, dataset, 10)).toBe(false);
    expect(isOceanAudioActive(true, "simulation", paused, dataset, 60)).toBe(true);
    expect(isOceanAudioActive(true, "training", paused, dataset, 60)).toBe(true);
    expect(isOceanAudioActive(true, "live", paused, dataset, 60)).toBe(true);

    // Mid-track non-loop replay plays normally, then silences once halted at the end.
    expect(isOceanAudioActive(true, "replay", nonLoopPlaying, dataset, 30)).toBe(true);
    expect(isOceanAudioActive(true, "replay", nonLoopPlaying, dataset, 59.9995)).toBe(false);
    expect(isOceanAudioActive(true, "replay", nonLoopPlaying, dataset, 60)).toBe(false);

    // Looped replay remains active at end boundary; paused replay is always silent.
    expect(isOceanAudioActive(true, "replay", loopPlaying, dataset, 60)).toBe(true);
    expect(isOceanAudioActive(true, "replay", paused, dataset, 30)).toBe(false);

    // Zero-duration non-loop dataset silences immediately rather than droning.
    expect(
      isOceanAudioActive(
        true,
        "replay",
        { isPlaying: true, loop: false, durationSec: 0 },
        { meta: { ...dataset.meta, durationSec: 0 } },
        0,
      ),
    ).toBe(false);
  });

  it("enforces cooldown & delta thresholds for winch clicks and silences when muted", () => {
    expect(shouldTriggerWinchClick(WINCH_CLICK_THRESHOLD_RAD * 0.5, 0, 1)).toBe(false);
    expect(
      shouldTriggerWinchClick(WINCH_CLICK_THRESHOLD_RAD, 0, WINCH_CLICK_COOLDOWN_SEC * 0.5),
    ).toBe(false);
    expect(shouldTriggerWinchClick(WINCH_CLICK_THRESHOLD_RAD, 0, WINCH_CLICK_COOLDOWN_SEC)).toBe(
      true,
    );
    expect(shouldTriggerWinchClick(Number.NaN, 0, 1)).toBe(false);

    const soft = computeWinchClickParams(0.04, 1);
    const strong = computeWinchClickParams(0.25, 1);
    const muted = computeWinchClickParams(0.25, 0);
    expect(strong.gain).toBeGreaterThan(soft.gain);
    expect(strong.freqHz).toBeGreaterThan(soft.freqHz);
    expect(muted.gain).toBe(0);
  });

  it("triggers tack/gybe sail snap only on genuine cross-zero tack changes with wind & cooldown", () => {
    const state = createTackSnapDetectorState();
    // Establish starboard tack
    expect(detectTackSignCross(state, 0.5, 8, 1)).toBe(false);
    // Jitter inside head-to-wind deadband or back to same tack must NEVER false-trigger
    expect(detectTackSignCross(state, 0.05, 8, 1.5)).toBe(false);
    expect(detectTackSignCross(state, -TACK_HYSTERESIS_RAD * 0.5, 8, 1.8)).toBe(false);
    expect(detectTackSignCross(state, 0.4, 8, 2.0)).toBe(false);
    // Genuine cross to port tack with sufficient wind fires once
    expect(detectTackSignCross(state, -0.45, 8, 3.0)).toBe(true);
    // Immediate re-cross within cooldown is suppressed
    expect(detectTackSignCross(state, 0.45, 8, 3.5)).toBe(false);
    // Crossing in dead calm wind (< 2.5 m/s) does not fire
    expect(detectTackSignCross(state, -0.45, 1.0, 6.0)).toBe(false);
    // Resetting clears committed side
    resetTackSnapDetectorState(state);
    expect(detectTackSignCross(state, 0.5, 8, 10)).toBe(false);

    const light = computeSailSnapParams(3, 1);
    const heavy = computeSailSnapParams(14, 1);
    expect(heavy.gain).toBeGreaterThan(light.gain);
    expect(computeSailSnapParams(14, 0).gain).toBe(0);
  });

  it("computes finite bounded airhorn and mark-chime parameters scaled by volume", () => {
    const horn = computeAirhornParams(0.8);
    expect(horn.gain).toBeGreaterThan(0);
    expect(horn.highFreqHz).toBeGreaterThan(horn.lowFreqHz);
    expect(computeAirhornParams(0).gain).toBe(0);

    const chime = computeMarkChimeParams(0.8);
    expect(chime.gain).toBeGreaterThan(0);
    expect(chime.secondFreqHz).toBeGreaterThan(chime.firstFreqHz);
    expect(computeMarkChimeParams(0).gain).toBe(0);
  });

  it("prevents spawn false-chime at windward-leeward (16m), resets masks on course switch, suppresses seek snap, and accumulates 1 deg/frame manual trim", () => {
    const wl = getCoursePreset("windward-leeward");
    const tri = getCoursePreset("triangle-regatta");
    const tracker = createSfxTrackerState();
    const out = createEmptySfxTriggerOutput();

    // 1. Spawn at windward-leeward (0, 52) is exactly 16m from wl-leeward (0, 68): must NOT false-chime or burn the mark.
    stepSfxTriggers(
      tracker,
      {
        mode: "training",
        simResetVersion: 1,
        courseId: wl.id,
        marks: wl.marks,
        seekGeneration: 0,
        missionStatus: "running",
        autoTrim: false,
        mainSailAngleRad: 0,
        jibSailAngleRad: 0,
        frameX: 0,
        frameZ: 52,
        frameTimestampSec: 0,
        apparentWindAngleRad: 0.6,
        apparentWindSpeedMps: 8,
        deltaSec: 1 / 60,
      },
      out,
    );
    expect(out.airhorn).toBe(true);
    expect(out.markChime).toBe(false);

    // Sail away (> 18m from wl-leeward) to arm the mark, then return inside <= 13m -> chimes once!
    stepSfxTriggers(
      tracker,
      {
        mode: "training",
        simResetVersion: 1,
        courseId: wl.id,
        marks: wl.marks,
        seekGeneration: 0,
        missionStatus: "running",
        autoTrim: false,
        mainSailAngleRad: 0,
        jibSailAngleRad: 0,
        frameX: 0,
        frameZ: 20,
        frameTimestampSec: 5,
        apparentWindAngleRad: 0.6,
        apparentWindSpeedMps: 8,
        deltaSec: 0.2,
      },
      out,
    );
    expect(out.airhorn).toBe(false);
    expect(out.markChime).toBe(false);

    stepSfxTriggers(
      tracker,
      {
        mode: "training",
        simResetVersion: 1,
        courseId: wl.id,
        marks: wl.marks,
        seekGeneration: 0,
        missionStatus: "running",
        autoTrim: false,
        mainSailAngleRad: 0,
        jibSailAngleRad: 0,
        frameX: 0,
        frameZ: 60,
        frameTimestampSec: 10,
        apparentWindAngleRad: 0.6,
        apparentWindSpeedMps: 8,
        deltaSec: 0.2,
      },
      out,
    );
    expect(out.markChime).toBe(true);

    // 2. Switching course without incrementing simResetVersion resets mark masks cleanly.
    stepSfxTriggers(
      tracker,
      {
        mode: "simulation",
        simResetVersion: 1,
        courseId: tri.id,
        marks: tri.marks,
        seekGeneration: 0,
        missionStatus: "idle",
        autoTrim: false,
        mainSailAngleRad: 0,
        jibSailAngleRad: 0,
        frameX: 500,
        frameZ: 500,
        frameTimestampSec: 11,
        apparentWindAngleRad: 0.6,
        apparentWindSpeedMps: 8,
        deltaSec: 0.2,
      },
      out,
    );
    expect(tracker.chimeMarkMask).toBe(0);

    // 3. Smooth 1 deg/frame manual sail-trim slider drag accumulates past WINCH_CLICK_THRESHOLD_RAD.
    let clickCount = 0;
    let angle = 0;
    for (let i = 0; i < 15; i++) {
      angle += 1 * DEG_TO_RAD;
      stepSfxTriggers(
        tracker,
        {
          mode: "simulation",
          simResetVersion: 1,
          courseId: tri.id,
          marks: tri.marks,
          seekGeneration: 0,
          missionStatus: "idle",
          autoTrim: false,
          mainSailAngleRad: angle,
          jibSailAngleRad: 0,
          frameX: 500,
          frameZ: 500,
          frameTimestampSec: 11.1 + i * (1 / 60),
          apparentWindAngleRad: 0.6,
          apparentWindSpeedMps: 8,
          deltaSec: 1 / 60,
        },
        out,
      );
      if (out.winchDeltaRad > 0) clickCount++;
    }
    expect(clickCount).toBeGreaterThanOrEqual(2);

    // 4. Replay seek across opposite tacks must NOT fire a spurious tack snap.
    stepSfxTriggers(
      tracker,
      {
        mode: "replay",
        simResetVersion: 1,
        courseId: wl.id,
        marks: wl.marks,
        seekGeneration: 1,
        missionStatus: "idle",
        autoTrim: true,
        mainSailAngleRad: 0,
        jibSailAngleRad: 0,
        frameX: 0,
        frameZ: 0,
        frameTimestampSec: 10,
        apparentWindAngleRad: 0.7,
        apparentWindSpeedMps: 9,
        deltaSec: 0.2,
      },
      out,
    );
    stepSfxTriggers(
      tracker,
      {
        mode: "replay",
        simResetVersion: 1,
        courseId: wl.id,
        marks: wl.marks,
        seekGeneration: 2,
        missionStatus: "idle",
        autoTrim: true,
        mainSailAngleRad: 0,
        jibSailAngleRad: 0,
        frameX: 0,
        frameZ: 0,
        frameTimestampSec: 40,
        apparentWindAngleRad: -0.7,
        apparentWindSpeedMps: 9,
        deltaSec: 0.2,
      },
      out,
    );
    expect(out.sailSnapAwsMps).toBe(0);
  });
});
