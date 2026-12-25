import {
  DEFAULT_LIVE_STREAM_STATS,
  DEFAULT_SEA_STATE,
  type LiveConnectionConfig,
  type LiveFrameListener,
  type LiveStatusListener,
  type LiveStreamErrorDetail,
  type LiveStreamStats,
  type LiveStreamStatus,
  type SeaStateParams,
  type TelemetryStreamPort,
} from "@/contracts";
import { createLiveMessageDecoder } from "./decoders";

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null;
  close(code?: number, reason?: string): void;
  send?(data: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface LiveStreamClientOptions {
  readonly seaState?: SeaStateParams;
  readonly webSocketFactory?: WebSocketFactory;
  readonly now?: () => number;
  readonly setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void;
  readonly setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  readonly clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
}

const DEFAULT_RECONNECT_BASE_MS = 1000;
const DEFAULT_RECONNECT_MAX_MS = 15_000;
const DEFAULT_DEGRADED_TIMEOUT_MS = 3000;
const STATUS_STATS_EMIT_INTERVAL_MS = 250;
const DEFAULT_RX_WINDOW_MS = 2000;

/**
 * Sliding-window frame receive rate (Hz) shared between WebSocket and simulated live feeds.
 * Mutates `rxTimestampsMs` in place to evict samples older than `windowMs`.
 */
export function computeRxHz(
  rxTimestampsMs: number[],
  nowMs: number,
  fallbackHz = 1,
  windowMs = DEFAULT_RX_WINDOW_MS,
): number {
  rxTimestampsMs.push(nowMs);
  const cutoff = nowMs - windowMs;
  while (rxTimestampsMs.length > 0 && rxTimestampsMs[0]! < cutoff) {
    rxTimestampsMs.shift();
  }
  if (rxTimestampsMs.length < 2) return fallbackHz;
  const spanSec = (rxTimestampsMs.at(-1)! - rxTimestampsMs[0]!) / 1000;
  return spanSec > 0 ? (rxTimestampsMs.length - 1) / spanSec : fallbackHz;
}

interface ValidatedUrlError {
  readonly message: string;
  readonly detail: LiveStreamErrorDetail;
}

function validateWsUrl(url: string): ValidatedUrlError | null {
  const trimmed = url.trim();
  if (!trimmed) {
    return {
      message: "WebSocket URL is required",
      detail: { code: "url-required" },
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      return {
        message: `Unsupported WebSocket scheme "${parsed.protocol}" (expected ws:// or wss://)`,
        detail: { code: "unsupported-scheme", params: { scheme: parsed.protocol } },
      };
    }
    return null;
  } catch (error) {
    const detailText = error instanceof Error ? error.message : "Invalid WebSocket URL";
    return {
      message:
        error instanceof Error
          ? `Invalid WebSocket URL: ${error.message}`
          : "Invalid WebSocket URL",
      detail: { code: "invalid-url", params: { detail: detailText } },
    };
  }
}

function cloneErrorDetail(
  detail: LiveStreamErrorDetail | null | undefined,
): LiveStreamErrorDetail | null {
  if (!detail) return null;
  return detail.params
    ? { code: detail.code, params: { ...detail.params } }
    : { code: detail.code };
}

/**
 * WebSocket implementation of `TelemetryStreamPort` supporting Signal K delta JSON (`"signalk"`),
 * JSON telemetry frames (`"json"`), and NMEA 0183 lines (`"nmea-ws"`), with exponential backoff
 * reconnect, degraded-heartbeat detection, and live rxHz/latency statistics.
 */
export function createLiveStreamClient(options: LiveStreamClientOptions = {}): TelemetryStreamPort {
  const seaState = options.seaState ?? DEFAULT_SEA_STATE;
  const now = options.now ?? (() => Date.now());
  const setTimeoutFn =
    options.setTimeoutFn ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const clearTimeoutFn =
    options.clearTimeoutFn ??
    ((handle: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(handle));
  const setIntervalFn =
    options.setIntervalFn ?? ((fn: () => void, ms: number) => globalThis.setInterval(fn, ms));
  const clearIntervalFn =
    options.clearIntervalFn ??
    ((handle: ReturnType<typeof setInterval>) => globalThis.clearInterval(handle));
  const wsFactory: WebSocketFactory | null =
    options.webSocketFactory ??
    (typeof globalThis !== "undefined" && typeof globalThis.WebSocket === "function"
      ? (url: string) => new globalThis.WebSocket(url) as unknown as WebSocketLike
      : null);

  const decoder = createLiveMessageDecoder(seaState);
  const frameListeners = new Set<LiveFrameListener>();
  const statusListeners = new Set<LiveStatusListener>();

  let status: LiveStreamStatus = "disconnected";
  let stats: LiveStreamStats = { ...DEFAULT_LIVE_STREAM_STATS };
  let activeConfig: LiveConnectionConfig | null = null;
  let activeSocket: WebSocketLike | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let intentionallyDisconnected = true;
  let connectedAtMs = 0;
  let lastStatusEmitMs = 0;
  const rxTimestampsMs: number[] = [];

  function snapshotStats(): LiveStreamStats {
    return {
      ...stats,
      lastErrorDetail: cloneErrorDetail(stats.lastErrorDetail),
    };
  }

  function notifyStatus(): void {
    const snapshot = snapshotStats();
    for (const listener of statusListeners) {
      listener(status, snapshot);
    }
  }

  function clearTimers(): void {
    if (reconnectTimer !== null) {
      clearTimeoutFn(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer !== null) {
      clearIntervalFn(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function detachSocket(closeSocket: boolean): void {
    const sock = activeSocket;
    activeSocket = null;
    if (!sock) return;
    sock.onopen = null;
    sock.onmessage = null;
    sock.onerror = null;
    sock.onclose = null;
    if (closeSocket && sock.readyState < 2) {
      try {
        sock.close(1000, "Client disconnected");
      } catch (error) {
        stats = {
          ...stats,
          lastError: error instanceof Error ? error.message : "Failed to close WebSocket cleanly",
          lastErrorDetail: { code: "ws-close-failed" },
        };
      }
    }
  }

  function startHeartbeatMonitor(degradedTimeoutMs: number): void {
    if (heartbeatTimer !== null) clearIntervalFn(heartbeatTimer);
    const intervalMs = Math.max(100, Math.min(1000, Math.floor(degradedTimeoutMs / 2)));
    heartbeatTimer = setIntervalFn(() => {
      if (intentionallyDisconnected || status !== "connected") return;
      const lastActivity = stats.lastMessageAtMs ?? connectedAtMs;
      if (now() - lastActivity >= degradedTimeoutMs) {
        status = "degraded";
        stats = { ...stats, rxHz: 0 };
        notifyStatus();
      }
    }, intervalMs);
  }

  function scheduleReconnect(reason: string, errorDetail: LiveStreamErrorDetail): void {
    if (intentionallyDisconnected || !activeConfig) return;
    clearTimers();
    const baseMs = Math.max(100, activeConfig.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_MS);
    const maxMs = Math.max(baseMs, activeConfig.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_MS);
    const attempt = stats.reconnectAttempts + 1;
    const delayMs = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
    status = "reconnecting";
    stats = {
      ...stats,
      rxHz: 0,
      reconnectAttempts: attempt,
      lastError: reason,
      lastErrorDetail: errorDetail,
    };
    notifyStatus();
    reconnectTimer = setTimeoutFn(() => {
      reconnectTimer = null;
      if (!intentionallyDisconnected) openSocket();
    }, delayMs);
  }

  function openSocket(): void {
    if (intentionallyDisconnected || !activeConfig) return;
    if (!wsFactory) {
      status = "error";
      stats = {
        ...stats,
        lastError: "WebSocket is not available in this environment",
        lastErrorDetail: { code: "ws-unavailable" },
      };
      notifyStatus();
      return;
    }

    const config = activeConfig;
    const protocol = config.protocol;
    if (protocol === "simulated") {
      status = "error";
      stats = {
        ...stats,
        lastError: 'Use createSimulatedVesselFeed() for "simulated" protocol',
        lastErrorDetail: { code: "simulated-protocol-mismatch" },
      };
      notifyStatus();
      return;
    }

    let socket: WebSocketLike;
    try {
      socket = wsFactory(config.url);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Failed to construct WebSocket";
      scheduleReconnect(detail, { code: "ws-construct-failed" });
      return;
    }

    activeSocket = socket;
    const degradedTimeoutMs = Math.max(
      500,
      config.degradedTimeoutMs ?? DEFAULT_DEGRADED_TIMEOUT_MS,
    );

    socket.onopen = () => {
      if (activeSocket !== socket || intentionallyDisconnected) return;
      connectedAtMs = now();
      status = "connected";
      stats = {
        ...stats,
        reconnectAttempts: 0,
        lastError: null,
        lastErrorDetail: null,
      };
      notifyStatus();
      startHeartbeatMonitor(degradedTimeoutMs);
    };

    socket.onmessage = (event) => {
      if (activeSocket !== socket || intentionallyDisconnected) return;
      const receivedAtMs = now();
      if (typeof event.data !== "string") {
        stats = { ...stats, droppedCount: stats.droppedCount + 1 };
        return;
      }
      const batch = decoder.decode(protocol, event.data, receivedAtMs);
      let statusChanged = false;
      let nextFrameCount = stats.frameCount;
      let nextRxHz = stats.rxHz;
      let nextLastMsg = stats.lastMessageAtMs;

      for (const frame of batch.frames) {
        nextFrameCount++;
        nextRxHz = computeRxHz(rxTimestampsMs, receivedAtMs, 1);
        nextLastMsg = receivedAtMs;
        if (status === "degraded") {
          status = "connected";
          statusChanged = true;
        }
        for (const listener of frameListeners) {
          listener(frame, receivedAtMs);
        }
      }

      stats = {
        ...stats,
        rxHz: nextRxHz,
        latencyMs: batch.latencyMs ?? stats.latencyMs,
        frameCount: nextFrameCount,
        droppedCount: stats.droppedCount + batch.dropped,
        lastMessageAtMs: nextLastMsg,
      };

      if (
        statusChanged ||
        (batch.frames.length > 0 &&
          (receivedAtMs - lastStatusEmitMs >= STATUS_STATS_EMIT_INTERVAL_MS ||
            nextFrameCount === 1))
      ) {
        lastStatusEmitMs = receivedAtMs;
        notifyStatus();
      }
    };

    socket.onerror = () => {
      if (activeSocket !== socket || intentionallyDisconnected) return;
      stats = {
        ...stats,
        lastError: stats.lastError ?? "WebSocket transport error",
        lastErrorDetail: stats.lastErrorDetail ?? { code: "transport-error" },
      };
    };

    socket.onclose = (event) => {
      if (activeSocket !== socket || intentionallyDisconnected) return;
      detachSocket(false);
      const detail =
        event?.reason && event.reason.trim() !== ""
          ? event.reason
          : `Connection closed${event?.code !== undefined ? ` (${event.code})` : ""}`;
      const errorDetail: LiveStreamErrorDetail =
        event?.code !== undefined
          ? { code: "connection-closed", params: { code: event.code } }
          : { code: "connection-closed" };
      scheduleReconnect(detail, errorDetail);
    };
  }

  return {
    connect(config: LiveConnectionConfig): void {
      detachSocket(true);
      clearTimers();
      decoder.reset();
      rxTimestampsMs.length = 0;
      lastStatusEmitMs = 0;
      stats = { ...DEFAULT_LIVE_STREAM_STATS, lastError: null, lastErrorDetail: null };

      if (config.protocol === "simulated") {
        intentionallyDisconnected = true;
        status = "error";
        stats = {
          ...stats,
          lastError: 'Use createSimulatedVesselFeed() for "simulated" protocol',
          lastErrorDetail: { code: "simulated-protocol-mismatch" },
        };
        notifyStatus();
        return;
      }

      const urlError = validateWsUrl(config.url);
      if (urlError !== null) {
        intentionallyDisconnected = true;
        status = "error";
        stats = {
          ...stats,
          lastError: urlError.message,
          lastErrorDetail: urlError.detail,
        };
        notifyStatus();
        return;
      }

      activeConfig = { ...config };
      intentionallyDisconnected = false;
      status = "connecting";
      notifyStatus();
      openSocket();
    },

    disconnect(): void {
      intentionallyDisconnected = true;
      activeConfig = null;
      clearTimers();
      detachSocket(true);
      if (status === "disconnected") return;
      status = "disconnected";
      stats = { ...stats, rxHz: 0 };
      notifyStatus();
    },

    getStatus(): LiveStreamStatus {
      return status;
    },

    getStats(): LiveStreamStats {
      return snapshotStats();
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
