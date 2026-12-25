import { useEffect } from "react";
import { createBuiltinTrackGenerator } from "@/adapters";
import { DEFAULT_SEA_STATE, type TelemetryDataset } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import { attachDatasetSeaState } from "../recording";

export function createBootstrappedBuiltinTrack(): TelemetryDataset {
  return attachDatasetSeaState(createBuiltinTrackGenerator().generate(), DEFAULT_SEA_STATE);
}

/** Opens the app into a running replay of the built-in track. */
export function useBootstrapBuiltinTrack(): void {
  useEffect(() => {
    const { activeDataset, setActiveDataset, setPlayback } = useAppStore.getState();
    if (activeDataset !== null) return;

    const dataset = createBootstrappedBuiltinTrack();
    const firstFrame = dataset.frames[0];
    if (firstFrame) telemetryChannel.publishFrame(firstFrame);
    setActiveDataset(dataset);
    setPlayback({ isPlaying: dataset.meta.durationSec > 0, timeSec: 0, speed: 1 });
  }, []);
}
