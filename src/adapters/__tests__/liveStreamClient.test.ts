import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_LIVE_CONNECTION_CONFIG,
  DEG_TO_RAD,
  KNOTS_TO_MPS,
  isFiniteTelemetryFrame,
  type CanonicalTelemetryFrame,
  type LiveStreamStatus,
} from "@/contracts";
import {
  createLiveStreamClient,
  createSimulatedVesselFeed,
  createTelemetryStreamPort,
  formatNmeaSentence,
  type WebSocketLike,
} from "../index";

class MockWebSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  readonly url: string;
  closed = false;

  constructor(url: string) {
    this.url = url;
  }

  emitOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  emitMessage(data: unknown): void {
    this.onmessage?.({ data });
  }

  emitError(): void {
    this.onerror?.({});
  }

  emitClose(code = 1006, reason = "Abnormal closure"): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createSimulatedVesselFeed", () => {
  it("streams continuous canonical 5 Hz telemetry frames and cleans up on disconnect", () => {
    vi.useFakeTimers();
    const feed = createSimulatedVesselFeed();
    const frames: CanonicalTelemetryFrame[] = [];
    const statuses: LiveStreamStatus[] = [];

    feed.onFrame((frame) => frames.push(frame));
    feed.onStatus((status) => statuses.push(status));

    feed.connect({ ...DEFAULT_LIVE_CONNECTION_CONFIG, protocol: "simulated", simulatedHz: 5 });
    expect(feed.getStatus()).toBe("connected");
    expect(statuses).toContain("connecting");
    expect(statuses).toContain("connected");
    // Emits initial frame immediately on connect
    expect(frames).toHaveLength(1);

    vi.advanceTimersByTime(2000);
    expect(frames.length).toBeGreaterThanOrEqual(10);
    expect(feed.getStats().frameCount).toBe(frames.length);
    expect(feed.getStats().latencyMs).toBe(0);
    expect(feed.getStats().rxHz).toBeCloseTo(5, 0);

    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]!;
      expect(isFiniteTelemetryFrame(f)).toBe(true);
      expect(f.sogMps).toBeGreaterThan(1);
      if (i > 0) {
        expect(f.timestampSec).toBeGreaterThan(frames[i - 1]!.timestampSec);
      }
      if (Math.abs(f.apparentWindAngleRad) > 0.15) {
        expect(Math.sign(f.mainSailAngleRad)).toBe(-Math.sign(f.apparentWindAngleRad));
      }
    }

    const countBeforeStop = frames.length;
    feed.disconnect();
    expect(feed.getStatus()).toBe("disconnected");
    vi.advanceTimersByTime(1000);
    expect(frames.length).toBe(countBeforeStop);
  });

  it("executes both tacks, reaches, and gybes over a full 120s cycle without nonfinite outputs", () => {
    vi.useFakeTimers();
    const feed = createSimulatedVesselFeed();
    const frames: CanonicalTelemetryFrame[] = [];
    feed.onFrame((f) => frames.push(f));
    feed.connect({ ...DEFAULT_LIVE_CONNECTION_CONFIG, protocol: "simulated", simulatedHz: 2 });
    vi.advanceTimersByTime(125_000);
    feed.disconnect();

    expect(frames.length).toBeGreaterThanOrEqual(240);
    expect(frames.every(isFiniteTelemetryFrame)).toBe(true);
    const hasStarboard = frames.some((f) => f.apparentWindAngleRad > 0.4);
    const hasPort = frames.some((f) => f.apparentWindAngleRad < -0.4);
    const hasBroadReach = frames.some((f) => Math.abs(f.apparentWindAngleRad) > 2.0);
    expect(hasStarboard).toBe(true);
    expect(hasPort).toBe(true);
    expect(hasBroadReach).toBe(true);
  });
});

describe("createLiveStreamClient", () => {
  it("parses Signal K delta streams with latency stats and ignores hello handshakes", () => {
    let nowMs = Date.UTC(2026, 5, 18, 12, 0, 10, 120);
    const sockets: MockWebSocket[] = [];
    const client = createLiveStreamClient({
      now: () => nowMs,
      webSocketFactory: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const frames: CanonicalTelemetryFrame[] = [];
    client.onFrame((frame) => frames.push(frame));
    client.connect({
      protocol: "signalk",
      url: "ws://localhost:3000/signalk/v1/stream",
    });

    expect(client.getStatus()).toBe("connecting");
    sockets[0]!.emitOpen();
    expect(client.getStatus()).toBe("connected");

    // Server hello message must not count as dropped.
    sockets[0]!.emitMessage(JSON.stringify({ name: "signalk-server", version: "2.8.0" }));
    expect(client.getStats().droppedCount).toBe(0);
    expect(frames).toHaveLength(0);

    // Signal K delta update stamped 120ms earlier
    sockets[0]!.emitMessage(
      JSON.stringify({
        context: "vessels.self",
        updates: [
          {
            timestamp: "2026-06-18T12:00:10.000Z",
            values: [
              { path: "navigation.position", value: { latitude: 36.05, longitude: 120.4 } },
              { path: "navigation.speedOverGround", value: 4.2 },
              { path: "navigation.courseOverGroundTrue", value: 1.5 },
              { path: "navigation.headingTrue", value: 1.45 },
              { path: "navigation.attitude", value: { roll: -0.2, pitch: 0.04 } },
              { path: "environment.wind.speedTrue", value: 7.5 },
              { path: "environment.wind.directionTrue", value: 0.785 },
              { path: "steering.rudderAngle", value: 0.08 },
            ],
          },
        ],
      }),
    );

    expect(frames).toHaveLength(1);
    const f = frames[0]!;
    expect(isFiniteTelemetryFrame(f)).toBe(true);
    expect(f.sogMps).toBeCloseTo(4.2, 6);
    expect(f.cogRad).toBeCloseTo(1.5, 6);
    expect(f.headingRad).toBeCloseTo(1.45, 6);
    expect(f.rollRad).toBeCloseTo(-0.2, 6);
    expect(f.rudderAngleRad).toBeCloseTo(0.08, 6);
    expect(client.getStats().latencyMs).toBe(120);
    expect(client.getStats().frameCount).toBe(1);

    // Invalid JSON increments droppedCount without crashing
    sockets[0]!.emitMessage("{not-json");
    expect(client.getStats().droppedCount).toBe(1);
    client.disconnect();
  });

  it("updates Signal K trueWindDirRad across consecutive angleTrueWater deltas when heading or wind shifts", () => {
    const sockets: MockWebSocket[] = [];
    const client = createLiveStreamClient({
      webSocketFactory: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    const frames: CanonicalTelemetryFrame[] = [];
    client.onFrame((f) => frames.push(f));
    client.connect({ protocol: "signalk", url: "ws://localhost:3000/signalk/v1/stream" });
    sockets[0]!.emitOpen();

    // Delta 1: heading 1.0 rad, TWA +0.5 rad -> TWD = 1.5 rad
    sockets[0]!.emitMessage(
      JSON.stringify({
        updates: [
          {
            values: [
              { path: "navigation.headingTrue", value: 1.0 },
              { path: "environment.wind.angleTrueWater", value: 0.5 },
              { path: "environment.wind.speedTrue", value: 7.0 },
            ],
          },
        ],
      }),
    );

    // Delta 2: boat tacks to heading 2.2 rad with TWA -0.4 rad -> TWD must update to 1.8 rad (not stay frozen at 1.5!)
    sockets[0]!.emitMessage(
      JSON.stringify({
        updates: [
          {
            values: [
              { path: "navigation.headingTrue", value: 2.2 },
              { path: "environment.wind.angleTrueWater", value: -0.4 },
            ],
          },
        ],
      }),
    );

    // Delta 3: explicit directionTrue in same delta overrides angleTrueWater
    sockets[0]!.emitMessage(
      JSON.stringify({
        updates: [
          {
            values: [
              { path: "navigation.headingTrue", value: 2.2 },
              { path: "environment.wind.angleTrueWater", value: -0.4 },
              { path: "environment.wind.directionTrue", value: 0.75 },
            ],
          },
        ],
      }),
    );

    expect(frames).toHaveLength(3);
    expect(frames[0]!.trueWindDirRad).toBeCloseTo(1.5, 6);
    expect(frames[1]!.trueWindDirRad).toBeCloseTo(1.8, 6);
    expect(frames[2]!.trueWindDirRad).toBeCloseTo(0.75, 6);
    client.disconnect();
  });

  it("parses JSON frame objects and NDJSON lines", () => {
    const sockets: MockWebSocket[] = [];
    const client = createLiveStreamClient({
      webSocketFactory: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    const frames: CanonicalTelemetryFrame[] = [];
    client.onFrame((f) => frames.push(f));

    client.connect({ protocol: "json", url: "wss://boat.example.com/telemetry" });
    sockets[0]!.emitOpen();

    sockets[0]!.emitMessage(
      [
        JSON.stringify({ timestampSec: 0, x: 0, z: 0, sogMps: 3.5, headingRad: 1.0 }),
        JSON.stringify({ timestampSec: 0.5, x: 1.5, z: -1.0, sogMps: 3.6, headingRad: 1.02 }),
      ].join("\n"),
    );

    expect(frames).toHaveLength(2);
    expect(frames[1]!.x).toBeCloseTo(1.5, 6);
    expect(frames[1]!.timestampSec).toBeCloseTo(0.5, 6);
    client.disconnect();
  });

  it("parses NMEA 0183 WebSocket text streams and counts corrupted checksums", () => {
    const sockets: MockWebSocket[] = [];
    const client = createLiveStreamClient({
      webSocketFactory: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    const frames: CanonicalTelemetryFrame[] = [];
    client.onFrame((f) => frames.push(f));

    client.connect({ protocol: "nmea-ws", url: "ws://localhost:10110/nmea" });
    sockets[0]!.emitOpen();

    const batch = [
      formatNmeaSentence("GPRMC,093000.00,A,3603.0000,N,12024.0000,E,6.00,090.0,180626,0.0,E,A"),
      formatNmeaSentence("HEHDT,088.0,T"),
      formatNmeaSentence("WIMWV,045.0,R,12.0,N,A"),
      "$HEHDT,099.0,T*00", // bad checksum
    ].join("\r\n");

    sockets[0]!.emitMessage(batch);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.sogMps).toBeCloseTo(6 * KNOTS_TO_MPS, 6);
    expect(frames[0]!.headingRad).toBeCloseTo(88 * DEG_TO_RAD, 6);
    expect(frames[0]!.apparentWindAngleRad).toBeCloseTo(45 * DEG_TO_RAD, 6);
    expect(client.getStats().droppedCount).toBe(1);
    client.disconnect();
  });

  it("reconnects with capped exponential backoff and detects degraded silence", () => {
    vi.useFakeTimers();
    const sockets: MockWebSocket[] = [];
    const client = createLiveStreamClient({
      webSocketFactory: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    client.connect({
      protocol: "json",
      url: "ws://localhost:8080/live",
      reconnectBaseDelayMs: 500,
      reconnectMaxDelayMs: 1500,
      degradedTimeoutMs: 1200,
    });

    // Drop #1 -> schedules reconnect at 500ms
    sockets[0]!.emitError();
    sockets[0]!.emitClose(1006, "Lost link");
    expect(client.getStatus()).toBe("reconnecting");
    expect(client.getStats().reconnectAttempts).toBe(1);

    vi.advanceTimersByTime(499);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);

    // Drop #2 -> schedules reconnect at 1000ms
    sockets[1]!.emitClose(1006, "Still down");
    expect(client.getStats().reconnectAttempts).toBe(2);
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);

    // Drop #3 -> capped at 1500ms (not 2000ms)
    sockets[2]!.emitClose(1006, "Still down");
    expect(client.getStats().reconnectAttempts).toBe(3);
    vi.advanceTimersByTime(1500);
    expect(sockets).toHaveLength(4);

    // Connect succeeds -> resets reconnectAttempts and monitors silence -> degraded
    sockets[3]!.emitOpen();
    expect(client.getStatus()).toBe("connected");
    expect(client.getStats().reconnectAttempts).toBe(0);

    vi.advanceTimersByTime(1300);
    expect(client.getStatus()).toBe("degraded");

    // New frame arrives -> immediately recovers to connected
    sockets[3]!.emitMessage(JSON.stringify({ x: 1, z: -2, sogMps: 3 }));
    expect(client.getStatus()).toBe("connected");

    // Intentional disconnect cancels timers cleanly
    client.disconnect();
    expect(client.getStatus()).toBe("disconnected");
    expect(sockets[3]!.closed).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(sockets).toHaveLength(4);
  });

  it("rejects invalid WebSocket URLs immediately with error status and structured lastErrorDetail", () => {
    const client = createLiveStreamClient();

    client.connect({ protocol: "signalk", url: "   " });
    expect(client.getStatus()).toBe("error");
    expect(client.getStats().lastErrorDetail).toEqual({ code: "url-required" });

    client.connect({ protocol: "signalk", url: "http://not-a-ws.example.com" });
    expect(client.getStatus()).toBe("error");
    expect(client.getStats().lastError).toContain("ws://");
    expect(client.getStats().lastErrorDetail).toEqual({
      code: "unsupported-scheme",
      params: { scheme: "http:" },
    });

    client.connect({ protocol: "signalk", url: "not a valid url" });
    expect(client.getStatus()).toBe("error");
    expect(client.getStats().lastErrorDetail?.code).toBe("invalid-url");
    expect(typeof client.getStats().lastErrorDetail?.params?.detail).toBe("string");

    client.connect({ protocol: "simulated", url: "ws://localhost:3000/stream" });
    expect(client.getStatus()).toBe("error");
    expect(client.getStats().lastErrorDetail).toEqual({ code: "simulated-protocol-mismatch" });

    vi.stubGlobal("WebSocket", undefined);
    try {
      const noWsClient = createLiveStreamClient();
      noWsClient.connect({ protocol: "signalk", url: "ws://localhost:3000/stream" });
      expect(noWsClient.getStatus()).toBe("error");
      expect(noWsClient.getStats().lastErrorDetail).toEqual({ code: "ws-unavailable" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("populates structured lastErrorDetail for transport errors, close codes, construct/close failures, and resets on clean open", () => {
    vi.useFakeTimers();
    const sockets: MockWebSocket[] = [];
    let shouldThrowConstruct = true;
    const client = createLiveStreamClient({
      webSocketFactory: (url) => {
        if (shouldThrowConstruct) {
          shouldThrowConstruct = false;
          throw new Error("Socket constructor denied");
        }
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    client.connect({
      protocol: "json",
      url: "ws://localhost:8080/live",
      reconnectBaseDelayMs: 500,
    });
    expect(client.getStatus()).toBe("reconnecting");
    expect(client.getStats().lastErrorDetail).toEqual({ code: "ws-construct-failed" });

    // Reconnect succeeds to construct socket; emit open clears lastErrorDetail
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(1);
    sockets[0]!.emitOpen();
    expect(client.getStatus()).toBe("connected");
    expect(client.getStats().lastError).toBeNull();
    expect(client.getStats().lastErrorDetail).toBeNull();

    // Transport error populates transport-error
    sockets[0]!.emitError();
    expect(client.getStats().lastErrorDetail).toEqual({ code: "transport-error" });

    // Close with numeric code populates connection-closed + { code }
    sockets[0]!.emitClose(1006, "Lost link");
    expect(client.getStatus()).toBe("reconnecting");
    expect(client.getStats().lastErrorDetail).toEqual({
      code: "connection-closed",
      params: { code: 1006 },
    });

    // Reconnect and close without numeric code omits params
    vi.advanceTimersByTime(500);
    expect(sockets).toHaveLength(2);
    sockets[1]!.readyState = 3;
    sockets[1]!.onclose?.({});
    expect(client.getStats().lastErrorDetail).toEqual({ code: "connection-closed" });

    // Clean open resets lastErrorDetail back to null
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(3);
    sockets[2]!.emitOpen();
    expect(client.getStats().lastErrorDetail).toBeNull();

    // Throwing during close populates ws-close-failed
    sockets[2]!.close = () => {
      throw new Error("Close threw");
    };
    client.disconnect();
    expect(client.getStats().lastErrorDetail).toEqual({ code: "ws-close-failed" });
  });

  it("routes seamlessly between simulated and WebSocket feeds via createTelemetryStreamPort", () => {
    vi.useFakeTimers();
    const sockets: MockWebSocket[] = [];
    const port = createTelemetryStreamPort({
      webSocketFactory: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    const frames: CanonicalTelemetryFrame[] = [];
    port.onFrame((f) => frames.push(f));

    port.connect({ ...DEFAULT_LIVE_CONNECTION_CONFIG, protocol: "simulated", simulatedHz: 5 });
    expect(port.getStatus()).toBe("connected");
    expect(frames.length).toBeGreaterThanOrEqual(1);

    const simCount = frames.length;
    port.connect({ protocol: "json", url: "ws://localhost:9000/stream" });
    expect(port.getStatus()).toBe("connecting");
    expect(sockets).toHaveLength(1);
    sockets[0]!.emitOpen();
    sockets[0]!.emitMessage(JSON.stringify({ x: 10, z: -5, sogMps: 4 }));
    expect(frames.length).toBe(simCount + 1);

    port.disconnect();
    expect(port.getStatus()).toBe("disconnected");
  });
});
