import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MAX_TELEMETRY_FILE_BYTES,
  TelemetryWorkerError,
  createSampleDirtyCsv,
  createSampleGpx,
  createSampleNmea,
  disposeTelemetryWorker,
  inspectTelemetryAsync,
  parseTelemetryAsync,
  parseTelemetrySync,
} from "../index";
import type {
  TelemetryWorkerRequest,
  TelemetryWorkerResponse,
} from "../workers/telemetryWorkerProtocol";

type WorkerOnMessage = (event: MessageEvent<TelemetryWorkerRequest>) => void;

let realWorkerOnMessage: WorkerOnMessage;
let activePostSink: ((response: TelemetryWorkerResponse) => void) | null = null;

beforeAll(async () => {
  const scope = globalThis as unknown as {
    onmessage: WorkerOnMessage | null;
    postMessage?: (message: TelemetryWorkerResponse) => void;
  };
  const prevOnMessage = scope.onmessage;
  const prevPostMessage = scope.postMessage;

  scope.postMessage = (response: TelemetryWorkerResponse) => {
    activePostSink?.(response);
  };

  await import("../workers/parseTelemetry.worker");
  if (!scope.onmessage) {
    throw new Error("parseTelemetry.worker.ts failed to register globalThis.onmessage");
  }
  realWorkerOnMessage = scope.onmessage;

  // Restore globalThis so unrelated tests are unaffected; FakeWorker binds activePostSink on demand.
  scope.onmessage = prevOnMessage;
  if (prevPostMessage === undefined) {
    delete scope.postMessage;
  } else {
    scope.postMessage = prevPostMessage;
  }
});

interface ControlledWorkerOptions {
  /** When true, messages queue until manually flushed via `flushNext()` or `flushAll()`. */
  readonly manualFlush?: boolean;
  /** Optional override for `postMessage` to simulate transport failure. */
  readonly throwOnPost?: Error;
}

class HarnessWorker {
  static instances: HarnessWorker[] = [];
  static nextOptions: ControlledWorkerOptions = {};

  onmessage: ((event: MessageEvent<TelemetryWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;

  readonly url: string | URL;
  readonly options: WorkerOptions | undefined;
  readonly posted: TelemetryWorkerRequest[] = [];
  readonly pendingQueue: TelemetryWorkerRequest[] = [];
  terminated = false;

  private readonly cfg: ControlledWorkerOptions;

  constructor(url: string | URL, options?: WorkerOptions) {
    this.url = url;
    this.options = options;
    this.cfg = HarnessWorker.nextOptions;
    HarnessWorker.instances.push(this);
  }

  postMessage(request: TelemetryWorkerRequest): void {
    if (this.cfg.throwOnPost) {
      throw this.cfg.throwOnPost;
    }
    this.posted.push(request);
    if (this.cfg.manualFlush) {
      this.pendingQueue.push(request);
      return;
    }
    queueMicrotask(() => {
      if (this.terminated) return;
      this.runRealWorker(request);
    });
  }

  runRealWorker(request: TelemetryWorkerRequest): void {
    const scope = globalThis as unknown as {
      postMessage?: (message: TelemetryWorkerResponse) => void;
    };
    const prevPost = scope.postMessage;
    activePostSink = (response) => {
      if (!this.terminated) {
        this.onmessage?.({ data: response } as MessageEvent<TelemetryWorkerResponse>);
      }
    };
    scope.postMessage = (response) => {
      activePostSink?.(response);
    };
    try {
      realWorkerOnMessage({ data: request } as MessageEvent<TelemetryWorkerRequest>);
    } finally {
      activePostSink = null;
      if (prevPost === undefined) {
        delete scope.postMessage;
      } else {
        scope.postMessage = prevPost;
      }
    }
  }

  flushAt(index: number): void {
    const [request] = this.pendingQueue.splice(index, 1);
    if (request) this.runRealWorker(request);
  }

  emitError(message: string): void {
    this.onerror?.({ message } as ErrorEvent);
  }

  emitMessageError(): void {
    this.onmessageerror?.({} as MessageEvent);
  }

  terminate(): void {
    this.terminated = true;
  }
}

function installHarnessWorker(options: ControlledWorkerOptions = {}): void {
  HarnessWorker.instances = [];
  HarnessWorker.nextOptions = options;
  vi.stubGlobal("Worker", HarnessWorker);
}

afterEach(() => {
  disposeTelemetryWorker();
  vi.unstubAllGlobals();
  HarnessWorker.instances = [];
  HarnessWorker.nextOptions = {};
});

describe("workerClient + parseTelemetry.worker real protocol", () => {
  it("inspects and parses CSV, NMEA, and GPX through the real worker message handler and reuses one shared worker", async () => {
    installHarnessWorker();

    const csv = createSampleDirtyCsv();
    const nmea = createSampleNmea();
    const gpx = createSampleGpx();

    const [inspected, parsedCsv, parsedNmea, parsedGpx] = await Promise.all([
      inspectTelemetryAsync({ text: csv, format: "csv" }),
      parseTelemetryAsync({ text: csv, format: "csv", name: "worker-csv" }),
      parseTelemetryAsync({ text: nmea, format: "nmea", name: "worker-nmea" }),
      parseTelemetryAsync({ text: gpx, format: "gpx", name: "worker-gpx" }),
    ]);

    expect(HarnessWorker.instances).toHaveLength(1);
    const worker = HarnessWorker.instances[0]!;
    expect(worker.options).toEqual({ type: "module" });
    expect(worker.posted).toHaveLength(4);
    expect(worker.terminated).toBe(false);

    expect(inspected.tooLarge).toBe(false);
    expect(inspected.detectedDelimiter).toBe(",");
    expect(inspected.suggestedMapping).not.toBeNull();
    expect(parsedCsv.dataset?.meta).toMatchObject({ name: "worker-csv", frameCount: 91 });
    expect(parsedNmea.dataset?.meta).toMatchObject({ name: "worker-nmea", frameCount: 91 });
    expect(parsedGpx.dataset?.meta).toMatchObject({ name: "worker-gpx", frameCount: 91 });
  });

  it("correlates concurrent out-of-order responses by requestId", async () => {
    installHarnessWorker({ manualFlush: true });

    const p1 = inspectTelemetryAsync({ text: "t;x;z\n0;0;0\n", format: "csv" });
    const p2 = parseTelemetryAsync({ text: createSampleGpx(), format: "gpx", name: "gpx-2" });

    const worker = HarnessWorker.instances[0]!;
    expect(worker.pendingQueue).toHaveLength(2);
    // Complete second request before first
    worker.flushAt(1);
    worker.flushAt(0);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.detectedDelimiter).toBe(";");
    expect(r2.dataset?.meta.name).toBe("gpx-2");
  });

  it("propagates unexpected internal errors instead of swallowing them as unreadable, surfacing worker-parse-failed", async () => {
    const brokenMappingRequest = {
      text: "t,x,z\n0,0,0\n",
      format: "csv" as const,
      mapping: null,
    } as unknown as Parameters<typeof parseTelemetrySync>[0];

    // Sync path must NOT swallow internal TypeError into `{ code: "unreadable" }`.
    expect(() => parseTelemetrySync(brokenMappingRequest)).toThrow(TypeError);

    // Worker path catches the thrown internal error and replies `{ ok: false, error }`.
    installHarnessWorker();
    await expect(parseTelemetryAsync(brokenMappingRequest)).rejects.toMatchObject({
      name: "TelemetryWorkerError",
      code: "worker-parse-failed",
    });

    // Worker remains healthy for subsequent valid requests.
    const okReport = await parseTelemetryAsync({
      text: createSampleGpx(),
      format: "gpx",
      name: "still-alive",
    });
    expect(okReport.dataset?.meta.name).toBe("still-alive");
  });

  it("fails all pending requests on worker onerror, terminates the worker, and degrades to sync fallback", async () => {
    installHarnessWorker({ manualFlush: true });

    const p1 = inspectTelemetryAsync({ text: "t,x,z\n0,0,0\n", format: "csv" });
    const p2 = parseTelemetryAsync({ text: createSampleNmea(), format: "nmea" });

    const worker = HarnessWorker.instances[0]!;
    worker.emitError("Worker script crashed");

    await expect(p1).rejects.toMatchObject({
      name: "TelemetryWorkerError",
      code: "worker-error",
      message: "Worker script crashed",
    });
    await expect(p2).rejects.toMatchObject({
      name: "TelemetryWorkerError",
      code: "worker-error",
      message: "Worker script crashed",
    });
    expect(worker.terminated).toBe(true);

    // Subsequent call degrades cleanly to synchronous fallback without constructing another worker.
    const fallbackResult = await parseTelemetryAsync({
      text: createSampleGpx(),
      format: "gpx",
      name: "sync-fallback",
    });
    expect(HarnessWorker.instances).toHaveLength(1);
    expect(fallbackResult.dataset?.meta.name).toBe("sync-fallback");
  });

  it("fails all pending requests with worker-deserialization on onmessageerror and terminates worker", async () => {
    installHarnessWorker({ manualFlush: true });

    const p1 = parseTelemetryAsync({ text: createSampleGpx(), format: "gpx" });
    const p2 = inspectTelemetryAsync({ text: "t,x,z\n0,0,0\n", format: "csv" });

    const worker = HarnessWorker.instances[0]!;
    worker.emitMessageError();

    await expect(p1).rejects.toMatchObject({
      name: "TelemetryWorkerError",
      code: "worker-deserialization",
    });
    await expect(p2).rejects.toMatchObject({
      name: "TelemetryWorkerError",
      code: "worker-deserialization",
    });
    expect(worker.terminated).toBe(true);
  });

  it("rejects with worker-post-failed when Worker.postMessage throws", async () => {
    installHarnessWorker({ throwOnPost: new Error("DataCloneError simulated") });

    await expect(
      parseTelemetryAsync({ text: createSampleGpx(), format: "gpx" }),
    ).rejects.toMatchObject({
      name: "TelemetryWorkerError",
      code: "worker-post-failed",
      message: "DataCloneError simulated",
    });
  });

  it("disposes active worker, rejects in-flight requests with worker-disposed, and re-enables worker spawning", async () => {
    installHarnessWorker({ manualFlush: true });

    const inFlight = parseTelemetryAsync({ text: createSampleGpx(), format: "gpx" });
    const firstWorker = HarnessWorker.instances[0]!;
    expect(firstWorker.terminated).toBe(false);

    disposeTelemetryWorker();
    expect(firstWorker.terminated).toBe(true);
    await expect(inFlight).rejects.toBeInstanceOf(TelemetryWorkerError);
    await expect(inFlight).rejects.toMatchObject({ code: "worker-disposed" });

    // Re-enables worker spawning cleanly after disposal.
    HarnessWorker.nextOptions = { manualFlush: false };
    const fresh = await parseTelemetryAsync({
      text: createSampleGpx(),
      format: "gpx",
      name: "post-dispose",
    });
    expect(HarnessWorker.instances).toHaveLength(2);
    expect(fresh.dataset?.meta.name).toBe("post-dispose");
  });

  it("enforces MAX_TELEMETRY_FILE_BYTES synchronously without spawning a worker", async () => {
    installHarnessWorker();

    const inspected = await inspectTelemetryAsync({
      text: "t,x,z\n0,0,0\n",
      format: "csv",
      byteSize: MAX_TELEMETRY_FILE_BYTES + 1,
    });
    const parsed = await parseTelemetryAsync({
      text: "t,x,z\n0,0,0\n",
      format: "csv",
      byteSize: MAX_TELEMETRY_FILE_BYTES + 1,
    });

    expect(HarnessWorker.instances).toHaveLength(0);
    expect(inspected.tooLarge).toBe(true);
    expect(parsed.dataset).toBeNull();
    expect(parsed.issues).toEqual([
      { severity: "error", code: "file-too-large", rows: 0, firstRow: 0 },
    ]);
  });
});
