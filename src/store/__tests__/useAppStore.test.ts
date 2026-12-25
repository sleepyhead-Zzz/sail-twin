import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_AUTOPILOT_STATE,
  DEFAULT_PLAYBACK_STATE,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type DatasetSourceKind,
  type TelemetryDataset,
} from "@/contracts";
import { telemetryChannel } from "../telemetryChannel";
import { useAppStore } from "../useAppStore";

function dataset(source: DatasetSourceKind, durationSec: number): TelemetryDataset {
  const frames = [
    createNeutralTelemetryFrame(),
    createNeutralTelemetryFrame({ timestampSec: durationSec }),
  ];
  return {
    meta: {
      id: source,
      name: source,
      source,
      durationSec,
      frameCount: frames.length,
      originGeo: null,
    },
    fieldProvenance: createDefaultFieldProvenance(),
    frames,
  };
}

const { getState } = useAppStore;

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  telemetryChannel.reset();
});

describe("useAppStore", () => {
  it("selects the original metadata and keeps the builtin available across imports and clears", () => {
    const builtin = dataset("builtin", 60);
    getState().setActiveDataset(builtin);
    expect(getState().activeDataset).toBe(builtin);
    expect(getState().activeDatasetMeta).toBe(builtin.meta);
    expect(getState().activeDatasetMeta?.frameCount).toBe(2);
    expect(getState().playback.durationSec).toBe(60);
    expect(getState().builtinDataset).toBe(builtin);

    const imported = dataset("imported-csv", 12);
    getState().setActiveDataset(imported);
    expect(getState().activeDatasetMeta).toBe(imported.meta);
    expect(getState().playback.durationSec).toBe(12);
    expect(getState().builtinDataset).toBe(builtin);
    getState().setActiveDataset(null);
    expect(getState().activeDataset).toBeNull();
    expect(getState().activeDatasetMeta).toBeNull();
    expect(getState().playback.durationSec).toBe(0);
    expect(getState().builtinDataset).toBe(builtin);
  });

  it("pauses without a handoff when no frames have been published", () => {
    getState().setPlayback({ isPlaying: true, speed: 2, timeSec: 4 });
    const { playback } = getState();
    getState().setMode("simulation");
    expect(getState().mode).toBe("simulation");
    expect(getState().playback).toEqual({ ...playback, isPlaying: false });
    expect(getState().handoffPose).toBeNull();
  });

  it("pauses and snapshots pose and wind independently of subsequent frames", () => {
    const pose = {
      x: 1,
      y: 2,
      z: 3,
      headingRad: 0.4,
      pitchRad: -0.5,
      rollRad: 0.6,
      vx: 7,
      vy: 8,
      vz: 9,
    };
    const wind = { trueWindSpeedMps: 4, trueWindDirRad: 2 };
    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ ...pose, ...wind }));
    getState().setPlayback({ isPlaying: true });
    getState().setMode("simulation");
    telemetryChannel.publishFrame(createNeutralTelemetryFrame());
    expect(getState().playback.isPlaying).toBe(false);
    expect(getState().handoffPose).toEqual(pose);
    expect(getState().wind).toEqual(wind);
    getState().setPlayback({ isPlaying: true });
    getState().setMode("simulation");
    expect(getState().playback.isPlaying).toBe(false);
    expect(getState().handoffPose).toEqual(pose);
  });

  it("selects a new recording even when already in replay", () => {
    getState().setActiveDataset(dataset("builtin", 60));
    const recorded = dataset("recorded", 24);
    getState().setRecordedDataset(recorded);
    getState().setMode("replay");
    expect(getState().activeDataset).toBe(recorded);
    expect(getState().activeDatasetMeta).toBe(recorded.meta);
    expect(getState().playback.durationSec).toBe(24);
  });

  it.each(["recorded", "builtin"] as const)(
    "resets replay to the %s dataset and its duration",
    (source) => {
      const builtin = dataset("builtin", 60);
      const recorded = dataset("recorded", 24);
      const target = source === "recorded" ? recorded : builtin;
      getState().setActiveDataset(builtin);
      getState().setActiveDataset(dataset("imported-json", 8));
      telemetryChannel.publishFrame(createNeutralTelemetryFrame({ x: 1 }));
      getState().setMode("simulation");
      getState().setRecording(true);
      if (source === "recorded") getState().setRecordedDataset(recorded);
      getState().setPlayback({ timeSec: 3, speed: 4, isPlaying: true });
      getState().setMode("replay");
      expect(getState().mode).toBe("replay");
      expect(getState().activeDataset).toBe(target);
      expect(getState().activeDatasetMeta).toBe(target.meta);
      expect(getState().playback).toEqual({
        ...DEFAULT_PLAYBACK_STATE,
        durationSec: target.meta.durationSec,
      });
      expect(getState().isRecording).toBe(false);
      expect(getState().handoffPose).toBeNull();
    },
  );

  it("clears the handoff and increments the version for every reset", () => {
    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ x: 5 }));
    getState().setMode("simulation");
    expect(getState().handoffPose?.x).toBe(5);
    const { simResetVersion } = getState();
    getState().requestSimReset();
    expect(getState().handoffPose).toBeNull();
    expect(getState().simResetVersion).toBe(simResetVersion + 1);
    getState().requestSimReset();
    expect(getState().simResetVersion).toBe(simResetVersion + 2);
  });

  it("manages windWaveCoupled, audioEnabled, cockpit preset, and resets autopilot on replay/reset", () => {
    expect(getState().windWaveCoupled).toBe(true);
    expect(getState().audioEnabled).toBe(false);
    expect(getState().autopilot).toEqual(DEFAULT_AUTOPILOT_STATE);

    getState().setWindWaveCoupled(false);
    getState().setAudioEnabled(true);
    getState().setCameraPreset("cockpit");
    getState().setAutopilot({ mode: "heading", targetRad: 1.25 });
    expect(getState().windWaveCoupled).toBe(false);
    expect(getState().audioEnabled).toBe(true);
    expect(getState().cameraPreset).toBe("cockpit");
    expect(getState().autopilot).toEqual({ mode: "heading", targetRad: 1.25 });

    getState().setAutopilot({ targetRad: 1.4 });
    expect(getState().autopilot).toEqual({ mode: "heading", targetRad: 1.4 });

    getState().setMode("simulation");
    getState().setAutopilot({ mode: "awa", targetRad: -0.9 });
    getState().requestSimReset();
    expect(getState().autopilot).toEqual(DEFAULT_AUTOPILOT_STATE);

    getState().setAutopilot({ mode: "heading", targetRad: 2.1 });
    getState().setMode("replay");
    expect(getState().autopilot).toEqual(DEFAULT_AUTOPILOT_STATE);
  });
});
