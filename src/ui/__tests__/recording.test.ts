import { beforeEach, describe, expect, it } from "vitest";
import { createBuiltinTrackGenerator } from "@/adapters";
import { createNeutralTelemetryFrame } from "@/contracts";
import { recordingBuffer, telemetryChannel, useAppStore } from "@/store";
import {
  finishRecording,
  loadImported,
  replayRecording,
  resetSimulation,
  startRecording,
  switchMode,
} from "../recording";

const builtin = createBuiltinTrackGenerator().generate();

function sail(fromSec: number, frameCount: number): void {
  for (let i = 0; i < frameCount; i++) {
    recordingBuffer.recordFrame(
      createNeutralTelemetryFrame({ timestampSec: fromSec + i * 0.5, x: i }),
    );
  }
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true);
  recordingBuffer.clear();
  telemetryChannel.reset();
  useAppStore.getState().setActiveDataset(builtin);
});

describe("recording", () => {
  it("turns a take into the recorded dataset, rebased to zero with the active origin", () => {
    startRecording();
    expect(useAppStore.getState().isRecording).toBe(true);
    sail(20, 5);
    finishRecording();

    const { isRecording, recordedDataset } = useAppStore.getState();
    expect(isRecording).toBe(false);
    expect(recordingBuffer.isRecording()).toBe(false);
    expect(recordedDataset?.meta).toMatchObject({
      source: "recorded",
      durationSec: 2,
      frameCount: 5,
      originGeo: builtin.meta.originGeo,
    });
    expect(recordedDataset?.frames[0]?.timestampSec).toBe(0);
  });

  it("drops the previous take when a new one starts, and keeps nothing from an empty one", () => {
    startRecording();
    sail(0, 3);
    finishRecording();
    startRecording();
    expect(useAppStore.getState().recordedDataset).toBeNull();
    finishRecording();
    expect(useAppStore.getState().recordedDataset).toBeNull();
    expect(useAppStore.getState().isRecording).toBe(false);
  });

  it("starts playing the recording from its first frame", () => {
    switchMode("simulation");
    startRecording();
    sail(7, 4);
    finishRecording();
    const recorded = useAppStore.getState().recordedDataset!;
    replayRecording(recorded);

    const state = useAppStore.getState();
    expect(state.mode).toBe("replay");
    expect(state.activeDataset).toBe(recorded);
    expect(state.playback).toEqual({ isPlaying: true, timeSec: 0, speed: 1, durationSec: 1.5 });
    expect(telemetryChannel.getLiveFrame()).toEqual(recorded.frames[0]);
  });

  it("does not play a single-frame recording", () => {
    switchMode("simulation");
    startRecording();
    sail(7, 1);
    finishRecording();
    const recorded = useAppStore.getState().recordedDataset!;
    expect(recorded.meta).toMatchObject({ durationSec: 0, frameCount: 1 });
    replayRecording(recorded);
    expect(useAppStore.getState()).toMatchObject({
      mode: "replay",
      activeDataset: recorded,
      playback: { isPlaying: false, durationSec: 0 },
    });
  });
});

describe("loadImported", () => {
  it("saves a running take, then plays the import from its first frame", () => {
    const imported = { ...builtin, meta: { ...builtin.meta, source: "imported-csv" as const } };
    switchMode("simulation");
    startRecording();
    sail(3, 4);
    loadImported(imported);

    const state = useAppStore.getState();
    expect(recordingBuffer.isRecording()).toBe(false);
    expect(state.recordedDataset?.meta.frameCount).toBe(4);
    expect(state).toMatchObject({ mode: "replay", isRecording: false });
    expect(state.activeDataset).toBe(imported);
    expect(state.playback).toMatchObject({ isPlaying: true, timeSec: 0, durationSec: 60 });
    expect(telemetryChannel.getLiveFrame()).toEqual(imported.frames[0]);
  });
});

describe("resetSimulation", () => {
  it("saves the running take up to the reset, then records afresh from zero", () => {
    telemetryChannel.publishFrame(builtin.frames[300]!);
    switchMode("simulation");
    expect(useAppStore.getState().handoffPose).not.toBeNull();
    const { simResetVersion } = useAppStore.getState();
    startRecording();
    sail(20, 5);
    resetSimulation();

    const reset = useAppStore.getState();
    expect(reset).toMatchObject({
      isRecording: false,
      handoffPose: null,
      simResetVersion: simResetVersion + 1,
    });
    expect(recordingBuffer.isRecording()).toBe(false);
    expect(reset.recordedDataset?.meta).toMatchObject({ durationSec: 2, frameCount: 5 });
    expect(reset.recordedDataset?.frames.map(({ x }) => x)).toEqual([0, 1, 2, 3, 4]);

    startRecording();
    sail(0, 3);
    expect(recordingBuffer.getFrames().map(({ timestampSec }) => timestampSec)).toEqual([
      0, 0.5, 1,
    ]);
    finishRecording();
    expect(useAppStore.getState().recordedDataset?.meta).toMatchObject({
      durationSec: 1,
      frameCount: 3,
    });
  });

  it("keeps an already saved take when nothing is recording", () => {
    switchMode("simulation");
    startRecording();
    sail(0, 3);
    finishRecording();
    const { recordedDataset, simResetVersion } = useAppStore.getState();
    resetSimulation();
    expect(useAppStore.getState().recordedDataset).toBe(recordedDataset);
    expect(useAppStore.getState().simResetVersion).toBe(simResetVersion + 1);
  });
});

describe("switchMode", () => {
  it("hands the live pose and wind over to the simulation", () => {
    telemetryChannel.publishFrame(builtin.frames[300]!);
    switchMode("simulation");
    const { x, z, headingRad, vx, trueWindSpeedMps } = builtin.frames[300]!;
    const state = useAppStore.getState();
    expect(state.mode).toBe("simulation");
    expect(state.handoffPose).toMatchObject({ x, z, headingRad, vx });
    expect(state.wind.trueWindSpeedMps).toBe(trueWindSpeedMps);
  });

  it("finishes a running take before leaving the simulation and replays it", () => {
    switchMode("simulation");
    startRecording();
    sail(0, 3);
    switchMode("replay");

    const state = useAppStore.getState();
    expect(recordingBuffer.isRecording()).toBe(false);
    expect(state).toMatchObject({ mode: "replay", isRecording: false });
    expect(state.activeDatasetMeta).toMatchObject({ source: "recorded", frameCount: 3 });
  });

  it("leaves playback alone when replay is already active", () => {
    useAppStore.getState().setPlayback({ isPlaying: true, timeSec: 12 });
    switchMode("replay");
    expect(useAppStore.getState().playback).toMatchObject({ isPlaying: true, timeSec: 12 });
  });
});
