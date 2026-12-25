import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SEA_STATE,
  DEG_TO_RAD,
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  getDatasetSeaState,
  type TelemetryDataset,
} from "@/contracts";
import {
  createBuiltinTrackGenerator,
  createCsvJsonParser,
  createSampleDirtyCsv,
  extractRawTable,
  suggestFieldMapping,
} from "@/adapters";
import { deriveSeaStateFromWind } from "@/domain";
import { RECORDING_MAX_FRAMES, recordingBuffer, telemetryChannel, useAppStore } from "@/store";
import { createBootstrappedBuiltinTrack } from "../hooks/useBootstrapBuiltinTrack";
import {
  attachDatasetSeaState,
  ensureRecordingAutoStopSync,
  finishRecording,
  loadImported,
  replayRecording,
  resetSimulation,
  selectTrackDataset,
  startRecording,
  switchMode,
  syncRecordingAutoStop,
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
    expect(state.playback).toEqual({
      isPlaying: true,
      timeSec: 0,
      speed: 1,
      durationSec: 1.5,
      loop: true,
      seekGeneration: 0,
    });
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

  it("syncs coupled seaState atomically when entering simulation from replay", () => {
    const windyFrame = createNeutralTelemetryFrame({
      timestampSec: 15,
      x: 12,
      z: -34,
      headingRad: 110 * DEG_TO_RAD,
      trueWindSpeedMps: 14,
      trueWindDirRad: 210 * DEG_TO_RAD,
      rudderAngleRad: 0.12,
      mainSailAngleRad: -0.45,
      jibSailAngleRad: -0.35,
    });
    telemetryChannel.publishFrame(windyFrame);
    expect(useAppStore.getState().windWaveCoupled).toBe(true);

    switchMode("simulation");
    const state = useAppStore.getState();
    const expectedSea = deriveSeaStateFromWind({
      trueWindSpeedMps: 14,
      trueWindDirRad: 210 * DEG_TO_RAD,
    });
    expect(state.mode).toBe("simulation");
    expect(state.wind).toEqual({ trueWindSpeedMps: 14, trueWindDirRad: 210 * DEG_TO_RAD });
    expect(state.seaState.waveHeightM).toBeCloseTo(expectedSea.waveHeightM, 8);
    expect(state.seaState.wavePeriodSec).toBeCloseTo(expectedSea.wavePeriodSec, 8);
    expect(state.seaState.waveDirRad).toBeCloseTo(expectedSea.waveDirRad, 8);
    expect(state.handoffPose).toMatchObject({
      x: 12,
      z: -34,
      rudderAngleRad: 0.12,
      mainSailAngleRad: -0.45,
      jibSailAngleRad: -0.35,
    });
  });

  it("preserves manual seaState when windWaveCoupled is false during Replay -> Simulation", () => {
    useAppStore.getState().setWindWaveCoupled(false);
    useAppStore.getState().setSeaState({
      waveHeightM: 2.9,
      wavePeriodSec: 8.8,
      waveDirRad: 15 * DEG_TO_RAD,
    });
    telemetryChannel.publishFrame(
      createNeutralTelemetryFrame({
        trueWindSpeedMps: 14,
        trueWindDirRad: 210 * DEG_TO_RAD,
      }),
    );

    switchMode("simulation");
    expect(useAppStore.getState().seaState).toEqual({
      waveHeightM: 2.9,
      wavePeriodSec: 8.8,
      waveDirRad: 15 * DEG_TO_RAD,
    });
  });

  it("preserves imported dataset across Replay -> Simulation -> Replay without reverting to builtin", () => {
    const imported: TelemetryDataset = {
      ...builtin,
      meta: {
        ...builtin.meta,
        id: "imported-voyage-1",
        name: "imported-voyage.csv",
        source: "imported-csv",
      },
    };
    loadImported(imported);
    expect(useAppStore.getState().activeDatasetMeta?.source).toBe("imported-csv");

    switchMode("simulation");
    switchMode("replay");

    const state = useAppStore.getState();
    expect(state.mode).toBe("replay");
    expect(state.activeDatasetMeta?.source).toBe("imported-csv");
    expect(state.activeDatasetMeta?.id).toBe("imported-voyage-1");
    expect(state.activeDataset).toBe(imported);
  });
});

describe("recording auto-stop, empty guard, and dataset switcher", () => {
  it("auto-finalizes recording and syncs isRecording=false when recordingBuffer hits maxFrames", async () => {
    switchMode("simulation");
    startRecording();
    expect(useAppStore.getState().isRecording).toBe(true);

    for (let i = 0; i < RECORDING_MAX_FRAMES; i++) {
      recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: i * 0.05, x: i }));
    }
    expect(recordingBuffer.isCapacityReached()).toBe(true);
    expect(recordingBuffer.isRecording()).toBe(false);

    // Wait for the microtask auto-stop callback.
    await Promise.resolve();

    const state = useAppStore.getState();
    expect(state.isRecording).toBe(false);
    expect(state.recordedDataset?.meta.frameCount).toBe(RECORDING_MAX_FRAMES);
  });

  it("still finalizes recordedDataset on auto-stop even if an earlier onAutoStop listener clears isRecording", async () => {
    switchMode("simulation");
    // Unregister any prior sync listener so the competing listener is guaranteed to fire first.
    ensureRecordingAutoStopSync()();
    const unsubscribeCompeting = recordingBuffer.onAutoStop(() => {
      useAppStore.getState().setRecording(false);
    });
    try {
      startRecording();
      for (let i = 0; i < RECORDING_MAX_FRAMES; i++) {
        recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: i * 0.05, x: i }));
      }
      await Promise.resolve();

      const state = useAppStore.getState();
      expect(state.isRecording).toBe(false);
      expect(state.recordedDataset?.meta.frameCount).toBe(RECORDING_MAX_FRAMES);
    } finally {
      unsubscribeCompeting();
    }
  });

  it("finalizes a capacity-stopped buffer via syncRecordingAutoStop when RecordBar mounts after isRecording cleared", () => {
    switchMode("simulation");
    startRecording();
    for (let i = 0; i < RECORDING_MAX_FRAMES; i++) {
      recordingBuffer.recordFrame(createNeutralTelemetryFrame({ timestampSec: i * 0.05, x: i }));
    }
    // Clear isRecording before microtask runs; RecordBar's mount check should still finalize.
    useAppStore.getState().setRecording(false);
    expect(useAppStore.getState().recordedDataset).toBeNull();

    syncRecordingAutoStop();
    expect(useAppStore.getState().recordedDataset?.meta.frameCount).toBe(RECORDING_MAX_FRAMES);
  });

  it("attaches and preserves DatasetSeaState on imported and built-in tracks across Replay -> Sim (Storm) -> Replay", () => {
    const bootstrapped = createBootstrappedBuiltinTrack();
    expect(getDatasetSeaState(bootstrapped)).toEqual(DEFAULT_SEA_STATE);
    expect(bootstrapped.seaState).toEqual(DEFAULT_SEA_STATE);
    expect(bootstrapped.meta.seaState).toEqual(DEFAULT_SEA_STATE);

    const importSeaState = {
      waveHeightM: 0.72,
      wavePeriodSec: 4.8,
      waveDirRad: 195 * DEG_TO_RAD,
    };
    const sampleCsv = createSampleDirtyCsv();
    const { headers, rows } = extractRawTable(sampleCsv, "csv");
    const mapping = suggestFieldMapping(headers, rows);
    const parsed = createCsvJsonParser({
      seaState: importSeaState,
      name: "regatta.csv",
    }).parseWithIssues(sampleCsv, "csv", mapping).dataset!;
    const tagged = attachDatasetSeaState(parsed, importSeaState);

    loadImported(tagged);
    switchMode("simulation");
    useAppStore.getState().setSeaState({
      waveHeightM: 3.3,
      wavePeriodSec: 7.6,
      waveDirRad: 310 * DEG_TO_RAD,
    });
    switchMode("replay");

    const active = useAppStore.getState().activeDataset;
    expect(active?.meta.source).toBe("imported-csv");
    expect(getDatasetSeaState(active)).toEqual(importSeaState);
  });

  it("guards empty datasets in replayRecording, loadImported, and selectTrackDataset without crashing", () => {
    const emptyDataset: TelemetryDataset = {
      meta: {
        id: "empty-rec",
        name: "Empty",
        source: "recorded",
        durationSec: 0,
        frameCount: 0,
        originGeo: null,
      },
      fieldProvenance: createDefaultFieldProvenance("measured"),
      frames: [],
    };
    switchMode("simulation");
    expect(() => replayRecording(emptyDataset)).not.toThrow();
    expect(useAppStore.getState().mode).toBe("simulation");

    expect(() => loadImported(emptyDataset)).not.toThrow();
    expect(useAppStore.getState().activeDataset).not.toBe(emptyDataset);

    useAppStore.getState().registerDataset(emptyDataset);
    expect(selectTrackDataset(emptyDataset.meta.id)).toBe(false);
  });

  it("switches freely between builtin, imported, and recorded tracks via selectTrackDataset", () => {
    const imported: TelemetryDataset = {
      ...builtin,
      meta: {
        ...builtin.meta,
        id: "imported-2",
        name: "track-2.csv",
        source: "imported-csv",
      },
    };
    loadImported(imported);
    switchMode("simulation");
    startRecording();
    sail(0, 4);
    finishRecording();
    const recordedId = useAppStore.getState().recordedDataset!.meta.id;

    expect(selectTrackDataset(builtin.meta.id)).toBe(true);
    expect(useAppStore.getState().activeDatasetMeta?.source).toBe("builtin");
    expect(telemetryChannel.getLiveFrame()).toEqual(builtin.frames[0]);

    expect(selectTrackDataset(imported.meta.id)).toBe(true);
    expect(useAppStore.getState().activeDatasetMeta?.source).toBe("imported-csv");

    expect(selectTrackDataset(recordedId)).toBe(true);
    expect(useAppStore.getState().activeDatasetMeta?.source).toBe("recorded");
  });
});
