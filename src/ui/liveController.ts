import {
  buildRecordedDataset,
  createTelemetryStreamPort,
  getDefaultVoyageRepository,
  type ResilientVoyageRepository,
} from "@/adapters";
import {
  type DatasetAutoName,
  type LiveConnectionConfig,
  type TelemetryDataset,
  type TelemetryStreamPort,
} from "@/contracts";
import { liveBuffer, recordingBuffer, useAppStore } from "@/store";
import { getActiveLocale } from "./i18n";
import { resolveDatasetDisplayName } from "./i18n/sharedLabels";
import {
  clearObstacleCourse,
  ensureRecordingAutoStopSync,
  registerBeforeLeaveLive,
  switchMode,
} from "./recording";
import { persistVoyage } from "./voyageLibrary";

export interface LiveStreamController {
  connect(patch?: Partial<LiveConnectionConfig>): void;
  startSimulated(hz?: number): void;
  disconnect(): void;
  startLiveRecording(): void;
  stopLiveRecording(): Promise<TelemetryDataset | null>;
}

/**
 * Coordinates a `TelemetryStreamPort` with `liveBuffer` (60fps zero-alloc interpolation queue)
 * and Zustand live status/stats, plus recording live streams straight to the Voyage Library.
 */
export function createLiveStreamController(
  portFactory: () => TelemetryStreamPort = () => createTelemetryStreamPort(),
  repoFactory: () => ResilientVoyageRepository = getDefaultVoyageRepository,
): LiveStreamController {
  let port: TelemetryStreamPort | null = null;
  let unsubscribeFrame: (() => void) | null = null;
  let unsubscribeStatus: (() => void) | null = null;
  let liveTakeCounter = 0;

  function ensurePort(): TelemetryStreamPort {
    port ??= portFactory();
    return port;
  }

  function detachListeners(): void {
    unsubscribeFrame?.();
    unsubscribeFrame = null;
    unsubscribeStatus?.();
    unsubscribeStatus = null;
  }

  async function stopLiveRecording(): Promise<TelemetryDataset | null> {
    const state = useAppStore.getState();
    const frames = recordingBuffer.stop();
    state.setRecording(false);
    if (frames.length === 0) return null;
    liveTakeCounter++;
    const id = `live-recorded-${Date.now()}-${liveTakeCounter}`;
    const stamp = new Date().toISOString().slice(11, 19);
    const autoName: DatasetAutoName = { kind: "live", stamp };
    const name = resolveDatasetDisplayName(
      { id, name: "", source: "recorded", autoName },
      getActiveLocale(),
    );
    const base = buildRecordedDataset(frames, {
      id,
      name,
      originGeo: state.activeDataset?.meta.originGeo ?? null,
    });
    const dataset: TelemetryDataset = {
      ...base,
      meta: { ...base.meta, autoName },
    };
    state.setRecordedDataset(dataset);
    await persistVoyage(dataset, repoFactory());
    return dataset;
  }

  function disconnect(): void {
    if (useAppStore.getState().isRecording || recordingBuffer.isRecording()) {
      void stopLiveRecording();
    }
    detachListeners();
    port?.disconnect();
    useAppStore.getState().resetLiveSession();
  }

  function connect(patch?: Partial<LiveConnectionConfig>): void {
    const store = useAppStore.getState();
    // Finalize any active live stream recording before switching or reconnecting streams.
    if (store.mode === "live" && (store.isRecording || recordingBuffer.isRecording())) {
      void stopLiveRecording();
    }
    const current = useAppStore.getState();
    const nextConfig: LiveConnectionConfig = { ...current.liveConfig, ...patch };
    current.setLiveConfig(nextConfig);
    if (current.mode !== "live") {
      switchMode("live");
    }
    // A reconnect skips switchMode, so a harbor applied since then is cleared here.
    clearObstacleCourse();

    const activePort = ensurePort();
    detachListeners();
    liveBuffer.clear();

    unsubscribeFrame = activePort.onFrame((frame, receivedAtMs) => {
      const receivedAtSec = Number.isFinite(receivedAtMs)
        ? receivedAtMs / 1000
        : frame.timestampSec;
      liveBuffer.push(frame, receivedAtSec);
    });
    unsubscribeStatus = activePort.onStatus((status, stats) => {
      const current = useAppStore.getState();
      current.setLiveStatus(status);
      current.setLiveStats(stats);
    });

    activePort.connect(nextConfig);
  }

  function startSimulated(hz?: number): void {
    connect({
      protocol: "simulated",
      ...(hz !== undefined && { simulatedHz: hz }),
    });
  }

  function startLiveRecording(): void {
    ensureRecordingAutoStopSync();
    recordingBuffer.start();
    useAppStore.getState().setRecording(true);
  }

  return {
    connect,
    startSimulated,
    disconnect,
    startLiveRecording,
    stopLiveRecording,
  };
}

export const liveController = createLiveStreamController();

registerBeforeLeaveLive(() => {
  liveController.disconnect();
});
