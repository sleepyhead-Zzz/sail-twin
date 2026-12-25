import type { CanonicalTelemetryFrame } from "./telemetry";

export type LiveProtocol = "simulated" | "signalk" | "json" | "nmea-ws";

export type LiveStreamStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "degraded"
  | "error";

export interface LiveConnectionConfig {
  readonly protocol: LiveProtocol;
  /** WebSocket endpoint (`ws://` or `wss://`), ignored when `protocol === "simulated"`. */
  readonly url: string;
  /** Emit rate in Hz for the built-in offline simulated vessel stream (default 5 Hz). */
  readonly simulatedHz?: number;
  /** Initial exponential backoff delay in ms on disconnect (default 1000 ms). */
  readonly reconnectBaseDelayMs?: number;
  /** Maximum exponential backoff delay in ms (default 15000 ms). */
  readonly reconnectMaxDelayMs?: number;
  /** Silence duration in ms before marking stream `"degraded"` (default 3000 ms). */
  readonly degradedTimeoutMs?: number;
}

export type LiveStreamErrorCode =
  | "url-required"
  | "unsupported-scheme"
  | "invalid-url"
  | "ws-unavailable"
  | "simulated-protocol-mismatch"
  | "ws-construct-failed"
  | "ws-close-failed"
  | "transport-error"
  | "connection-closed";

export interface LiveStreamErrorDetail {
  readonly code: LiveStreamErrorCode;
  readonly params?: Readonly<Record<string, string | number>>;
}

export interface LiveStreamStats {
  /** Measured incoming canonical frame rate in Hz. */
  readonly rxHz: number;
  /** Estimated transport latency in ms (0 for local simulated feed). */
  readonly latencyMs: number;
  /** Total canonical frames accepted since connecting. */
  readonly frameCount: number;
  /** Total dropped or unparseable messages since connecting. */
  readonly droppedCount: number;
  /** Consecutive reconnect attempts (0 while connected). */
  readonly reconnectAttempts: number;
  /** Wall-clock `Date.now()` ms of the last received frame, or null if none yet. */
  readonly lastMessageAtMs: number | null;
  /** Human-readable error detail when status is `"error"` or `"reconnecting"`. */
  readonly lastError: string | null;
  /** Structured error code and template parameters for localized UI presentation. */
  readonly lastErrorDetail?: LiveStreamErrorDetail | null;
}

export type LiveFrameListener = (frame: CanonicalTelemetryFrame, receivedAtMs: number) => void;
export type LiveStatusListener = (status: LiveStreamStatus, stats: LiveStreamStats) => void;

export interface TelemetryStreamPort {
  connect(config: LiveConnectionConfig): void;
  disconnect(): void;
  getStatus(): LiveStreamStatus;
  getStats(): LiveStreamStats;
  onFrame(listener: LiveFrameListener): () => void;
  onStatus(listener: LiveStatusListener): () => void;
}

export const DEFAULT_LIVE_CONNECTION_CONFIG: LiveConnectionConfig = {
  protocol: "simulated",
  url: "ws://localhost:3000/signalk/v1/stream?subscribe=all",
  simulatedHz: 5,
  reconnectBaseDelayMs: 1000,
  reconnectMaxDelayMs: 15_000,
  degradedTimeoutMs: 3000,
};

export const DEFAULT_LIVE_STREAM_STATS: LiveStreamStats = {
  rxHz: 0,
  latencyMs: 0,
  frameCount: 0,
  droppedCount: 0,
  reconnectAttempts: 0,
  lastMessageAtMs: null,
  lastError: null,
  lastErrorDetail: null,
};
