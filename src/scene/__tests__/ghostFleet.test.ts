import { createElement } from "react";
import { act, createRoot, extend } from "@react-three/fiber";
import { Group, Mesh, Object3D, type WebGLRenderer } from "three";
import {
  createDefaultFieldProvenance,
  createNeutralTelemetryFrame,
  type ComparisonTrackConfig,
  type TelemetryDataset,
} from "@/contracts";
import {
  MAX_COMPARISON_VESSELS,
  createMultiVesselChannel,
  multiVesselChannel,
  telemetryChannel,
  useAppStore,
} from "@/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GhostSailboat } from "../boat/GhostSailboat";
import { ReplayDriver } from "../drivers/ReplayDriver";
import {
  clearMultiVesselStepper,
  createMultiVesselStepperState,
  stepMultiVesselTracks,
} from "../drivers/multiVesselStepper";

const initialState = useAppStore.getInitialState();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAppStore.setState(initialState, true);
  multiVesselChannel.clearAll();
  telemetryChannel.reset();
});

function makeTrackDataset(
  id: string,
  startSec: number,
  speedX: number,
  headingRad = Math.PI / 2,
): TelemetryDataset {
  const frames = [0, 10, 20].map((elapsed) =>
    createNeutralTelemetryFrame({
      timestampSec: startSec + elapsed,
      x: elapsed * speedX,
      z: -elapsed * 1.5,
      vx: speedX,
      vz: -1.5,
      sogMps: Math.hypot(speedX, 1.5),
      headingRad,
      mainSailAngleRad: -0.35,
      jibSailAngleRad: -0.22,
      rudderAngleRad: 0.08,
    }),
  );
  return {
    meta: {
      id,
      name: `Track ${id}`,
      source: "imported-csv",
      durationSec: 20,
      frameCount: frames.length,
      originGeo: { latDeg: 36, lonDeg: 120 },
    },
    frames,
    fieldProvenance: createDefaultFieldProvenance(),
  };
}

describe("stepMultiVesselTracks", () => {
  it("supports both 'timestamp' and 'start' alignment modes accurately", () => {
    const channel = createMultiVesselChannel();
    const stepper = createMultiVesselStepperState();
    const offsetTrack = makeTrackDataset("offset-boat", 100, 3);
    const registry = [offsetTrack];

    const timestampConfig: ComparisonTrackConfig[] = [
      {
        datasetId: "offset-boat",
        label: "Offset Boat",
        color: "#f59e0b",
        alignment: "timestamp",
        isGhost: false,
      },
    ];
    // At primaryTime = 5s under "timestamp" alignment, track starting at 100s clamps at t=100s (x=0).
    stepMultiVesselTracks(
      stepper,
      channel,
      registry,
      timestampConfig,
      null,
      "primary",
      5,
      0,
      "timestamp",
    );
    expect(channel.getActiveCount()).toBe(1);
    expect(channel.getSlot(0)!.pose.x).toBeCloseTo(0, 6);

    // At primaryTime = 5s under "start" alignment, elapsed = 5s -> samples at 100 + 5 = 105s (x=15).
    const startConfig: ComparisonTrackConfig[] = [{ ...timestampConfig[0]!, alignment: "start" }];
    stepMultiVesselTracks(stepper, channel, registry, startConfig, null, "primary", 5, 0, "start");
    expect(channel.getSlot(0)!.pose.x).toBeCloseTo(15, 6);
    expect(channel.getSlot(0)!.pose.mainSailAngleRad).toBeCloseTo(-0.35, 6);
    expect(channel.getSlot(0)!.pose.rudderAngleRad).toBeCloseTo(0.08, 6);
  });

  it("steps up to MAX_COMPARISON_VESSELS (6) tracks and clears trailing slots cleanly", () => {
    const channel = createMultiVesselChannel();
    const stepper = createMultiVesselStepperState();
    const registry = Array.from({ length: 7 }, (_, i) => makeTrackDataset(`boat-${i}`, 0, i + 1));
    const tracks: ComparisonTrackConfig[] = registry.map((ds, i) => ({
      datasetId: ds.meta.id,
      label: ds.meta.name,
      color: i % 2 === 0 ? "#38bdf8" : "#a855f7",
      alignment: "timestamp",
      isGhost: i === 0,
    }));

    const count = stepMultiVesselTracks(
      stepper,
      channel,
      registry,
      tracks,
      null,
      "primary",
      10,
      0,
      "timestamp",
    );
    expect(count).toBe(MAX_COMPARISON_VESSELS);
    expect(channel.getActiveCount()).toBe(MAX_COMPARISON_VESSELS);
    for (let i = 0; i < MAX_COMPARISON_VESSELS; i++) {
      expect(channel.getSlot(i)!.pose.x).toBeCloseTo((i + 1) * 10, 6);
    }

    // Reducing to 2 tracks clears slots 2..5 cleanly.
    const reduced = stepMultiVesselTracks(
      stepper,
      channel,
      registry,
      tracks.slice(0, 2),
      null,
      "primary",
      10,
      0,
      "timestamp",
    );
    expect(reduced).toBe(2);
    expect(channel.getActiveCount()).toBe(2);
    expect(channel.getSlot(2)!.active).toBe(false);

    clearMultiVesselStepper(stepper, channel);
    expect(channel.getActiveCount()).toBe(0);
  });

  it("steps standalone ghostDatasetId without duplicating if already in comparisonTracks", () => {
    const channel = createMultiVesselChannel();
    const stepper = createMultiVesselStepperState();
    const coach = makeTrackDataset("coach-ref", 0, 4);
    const registry = [coach];

    stepMultiVesselTracks(stepper, channel, registry, [], "coach-ref", null, 5, 0, "start");
    expect(channel.getActiveCount()).toBe(1);
    expect(channel.getSlot(0)!.isGhost).toBe(true);
    expect(channel.getSlot(0)!.pose.x).toBeCloseTo(20, 6);

    // When coach-ref is also in comparisonTracks, it must not spawn a duplicate slot.
    const configs: ComparisonTrackConfig[] = [
      {
        datasetId: "coach-ref",
        label: "Coach",
        color: "#10b981",
        alignment: "start",
        isGhost: true,
      },
    ];
    stepMultiVesselTracks(stepper, channel, registry, configs, "coach-ref", null, 5, 0, "start");
    expect(channel.getActiveCount()).toBe(1);
    expect(channel.getSlot(0)!.color).toBe("#10b981");
  });
});

describe("ReplayDriver + GhostSailboat 3D integration", () => {
  it("animates GhostSailboat slots from multiVesselChannel and clears on mode change with zero setState in useFrame", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    extend({ Object3D, Group, Mesh });
    const canvas = Object.assign(new EventTarget(), { width: 1, height: 1 });
    const root = createRoot(canvas as unknown as HTMLCanvasElement);
    await root.configure({
      frameloop: "never",
      size: { width: 1, height: 1, top: 0, left: 0 },
      gl: { render() {}, setSize() {}, setPixelRatio() {} } as unknown as WebGLRenderer,
    });

    const primary = makeTrackDataset("primary", 0, 2);
    const rival = makeTrackDataset("rival", 0, 4);
    useAppStore.getState().setActiveDataset(primary);
    useAppStore.getState().registerDataset(rival);
    useAppStore.getState().setComparisonTracks([
      {
        datasetId: "rival",
        label: "Rival",
        color: "#f59e0b",
        alignment: "timestamp",
        isGhost: false,
      },
    ]);
    useAppStore.getState().setPlayback({ timeSec: 10, isPlaying: false });

    const store = await act(async () =>
      root.render(
        createElement("group", null, createElement(ReplayDriver), createElement(GhostSailboat)),
      ),
    );

    const setStateSpy = vi.spyOn(useAppStore, "setState");
    await act(async () => store.getState().advance(0.05));
    expect(setStateSpy).not.toHaveBeenCalled();

    const slot0Obj = store.getState().scene.getObjectByName("GhostVesselSlot-0");
    const slot1Obj = store.getState().scene.getObjectByName("GhostVesselSlot-1");
    expect(slot0Obj).toBeDefined();
    expect(slot0Obj!.visible).toBe(true);
    expect(slot0Obj!.position.x).toBeCloseTo(40, 4);
    expect(slot1Obj!.visible).toBe(false);

    // Switching to live mode clears multiVesselChannel and hides all ghost slots.
    setStateSpy.mockRestore();
    useAppStore.getState().setMode("live");
    await act(async () => store.getState().advance(0.1));
    expect(multiVesselChannel.getActiveCount()).toBe(0);
    expect(slot0Obj!.visible).toBe(false);

    await act(async () => root.unmount());
  });
});
