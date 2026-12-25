import type {
  LiveConnectionConfig,
  LiveFrameListener,
  LiveStatusListener,
  LiveStreamStats,
  LiveStreamStatus,
  TelemetryStreamPort,
} from "@/contracts";
import { createSimulatedVesselFeed, type SimulatedVesselFeedOptions } from "./simulatedVesselFeed";
import { createLiveStreamClient, type LiveStreamClientOptions } from "./wsTransport";

export {
  computeRxHz,
  createLiveStreamClient,
  type LiveStreamClientOptions,
  type WebSocketFactory,
  type WebSocketLike,
} from "./wsTransport";

export interface UnifiedStreamPortOptions
  extends
    LiveStreamClientOptions,
    Omit<SimulatedVesselFeedOptions, "seaState" | "now" | "setIntervalFn" | "clearIntervalFn"> {}

/**
 * Unified `TelemetryStreamPort` facade that seamlessly routes `"simulated"` to the built-in
 * offline `SimulatedVesselFeed` and `"signalk" | "json" | "nmea-ws"` to `LiveStreamClient`,
 * keeping registered listeners intact across protocol switches.
 */
export function createTelemetryStreamPort(
  options: UnifiedStreamPortOptions = {},
): TelemetryStreamPort {
  const simulated = createSimulatedVesselFeed(options);
  const wsClient = createLiveStreamClient(options);

  const frameListeners = new Set<LiveFrameListener>();
  const statusListeners = new Set<LiveStatusListener>();
  let activePort: TelemetryStreamPort = simulated;

  const forwardFrame: LiveFrameListener = (frame, receivedAtMs) => {
    for (const listener of frameListeners) {
      listener(frame, receivedAtMs);
    }
  };
  const forwardStatus =
    (port: TelemetryStreamPort): LiveStatusListener =>
    (st, stats) => {
      if (port !== activePort) return;
      for (const listener of statusListeners) {
        listener(st, stats);
      }
    };

  simulated.onFrame(forwardFrame);
  wsClient.onFrame(forwardFrame);
  simulated.onStatus(forwardStatus(simulated));
  wsClient.onStatus(forwardStatus(wsClient));

  return {
    connect(config: LiveConnectionConfig): void {
      const nextPort = config.protocol === "simulated" ? simulated : wsClient;
      if (activePort !== nextPort) {
        activePort.disconnect();
        activePort = nextPort;
      }
      activePort.connect(config);
    },

    disconnect(): void {
      simulated.disconnect();
      wsClient.disconnect();
    },

    getStatus(): LiveStreamStatus {
      return activePort.getStatus();
    },

    getStats(): LiveStreamStats {
      return activePort.getStats();
    },

    onFrame(listener: LiveFrameListener): () => void {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },

    onStatus(listener: LiveStatusListener): () => void {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
  };
}
