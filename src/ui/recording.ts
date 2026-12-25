import type { AppMode, TelemetryDataset } from "@/contracts";
import { buildRecordedDataset, createTelemetryExporter } from "@/adapters";
import { recordingBuffer, telemetryChannel, useAppStore } from "@/store";

export function startRecording(): void {
  const { setRecordedDataset, setRecording } = useAppStore.getState();
  setRecordedDataset(null);
  recordingBuffer.start();
  setRecording(true);
}

/** Ends the take and keeps it as the store's recorded dataset, which replay mode loads first. */
export function finishRecording(): void {
  const { activeDataset, setRecordedDataset, setRecording } = useAppStore.getState();
  const frames = recordingBuffer.stop();
  setRecording(false);
  if (frames.length === 0) return;
  setRecordedDataset(
    buildRecordedDataset(frames, { originGeo: activeDataset?.meta.originGeo ?? null }),
  );
}

/** A reset rewinds the simulation clock, so a running take has to end first. */
export function resetSimulation(): void {
  const { isRecording, requestSimReset } = useAppStore.getState();
  if (isRecording || recordingBuffer.isRecording()) finishRecording();
  requestSimReset();
}

export function switchMode(mode: AppMode): void {
  const state = useAppStore.getState();
  // Re-entering replay would reload the dataset and rewind the clock.
  if (mode === state.mode) return;
  if (state.isRecording) finishRecording();
  state.setMode(mode);
}

export function replayRecording(dataset: TelemetryDataset): void {
  const { setActiveDataset, setMode, setPlayback } = useAppStore.getState();
  // setMode and setActiveDataset both rewind and pause, so playback has to start last.
  setMode("replay");
  setActiveDataset(dataset);
  telemetryChannel.publishFrame(dataset.frames[0]!);
  setPlayback({ isPlaying: dataset.meta.durationSec > 0, timeSec: 0, speed: 1 });
}

/** A running take is saved first, as on any other way out of the simulation. */
export function loadImported(dataset: TelemetryDataset): void {
  switchMode("replay");
  replayRecording(dataset);
}

export function downloadRecording(dataset: TelemetryDataset): void {
  const json = createTelemetryExporter().exportJson(dataset);
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  // Colons are not allowed in Windows file names.
  link.download = `vela-sim-recording-${new Date().toISOString().replaceAll(":", "-")}.json`;
  link.click();
  URL.revokeObjectURL(url);
}
