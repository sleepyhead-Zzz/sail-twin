import { useEffect } from "react";
import { createBuiltinTrackGenerator } from "@/adapters";
import { telemetryChannel, useAppStore } from "@/store";

/** Opens the app into a running replay of the built-in track. */
export function useBootstrapBuiltinTrack(): void {
  useEffect(() => {
    const { activeDataset, setActiveDataset, setPlayback } = useAppStore.getState();
    if (activeDataset !== null) return;

    const dataset = createBuiltinTrackGenerator().generate();
    telemetryChannel.publishFrame(dataset.frames[0]!);
    setActiveDataset(dataset);
    setPlayback({ isPlaying: true, timeSec: 0, speed: 1 });
  }, []);
}
