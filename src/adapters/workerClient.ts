import type { TelemetryImportReport } from "./csvJsonAdapter";
import {
  inspectTelemetrySync,
  isTelemetryInputTooLarge,
  parseTelemetrySync,
  type ParseTelemetryRequest,
  type TelemetryInspectRequest,
  type TelemetryInspectResult,
  type TelemetryWorkerRequest,
  type TelemetryWorkerResponse,
} from "./workers/telemetryWorkerProtocol";

export {
  MAX_TELEMETRY_FILE_BYTES,
  detectTelemetryFormat,
  inspectTelemetrySync,
  isTelemetryInputTooLarge,
  parseTelemetrySync,
  type ParseTelemetryRequest,
  type TelemetryInspectRequest,
  type TelemetryInspectResult,
} from "./workers/telemetryWorkerProtocol";

export type TelemetryWorkerErrorCode =
  | "worker-error"
  | "worker-deserialization"
  | "worker-post-failed"
  | "worker-disposed"
  | "worker-parse-failed";

export class TelemetryWorkerError extends Error {
  readonly code: TelemetryWorkerErrorCode;

  constructor(code: TelemetryWorkerErrorCode, message?: string) {
    super(message ?? code);
    this.name = "TelemetryWorkerError";
    this.code = code;
  }
}

interface PendingRequest {
  readonly resolve: (value: TelemetryWorkerResponse) => void;
  readonly reject: (error: TelemetryWorkerError) => void;
}

let sharedWorker: Worker | null = null;
let workerDisabled = false;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();

function failAllPending(code: TelemetryWorkerErrorCode, reason: string): void {
  const error = new TelemetryWorkerError(code, reason);
  for (const entry of pending.values()) {
    entry.reject(error);
  }
  pending.clear();
}

function getWorker(): Worker | null {
  if (workerDisabled || typeof Worker === "undefined") return null;
  if (sharedWorker !== null) return sharedWorker;
  try {
    const worker = new Worker(new URL("./workers/parseTelemetry.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (event: MessageEvent<TelemetryWorkerResponse>) => {
      const response = event.data;
      const entry = pending.get(response.requestId);
      if (!entry) return;
      pending.delete(response.requestId);
      if (!response.ok) {
        entry.reject(new TelemetryWorkerError("worker-parse-failed", response.error));
        return;
      }
      entry.resolve(response);
    };
    worker.onerror = (event: ErrorEvent) => {
      const message = event.message || "Telemetry worker encountered an error";
      sharedWorker = null;
      workerDisabled = true;
      worker.terminate();
      failAllPending("worker-error", message);
    };
    worker.onmessageerror = () => {
      sharedWorker = null;
      workerDisabled = true;
      worker.terminate();
      failAllPending("worker-deserialization", "Telemetry worker message deserialization failed");
    };
    sharedWorker = worker;
    return worker;
  } catch {
    // Environment blocks module workers (e.g. Node/jsdom/CSP) — degrade cleanly to sync fallback.
    workerDisabled = true;
    return null;
  }
}

function sendToWorker(request: TelemetryWorkerRequest): Promise<TelemetryWorkerResponse> | null {
  const worker = getWorker();
  if (!worker) return null;
  return new Promise<TelemetryWorkerResponse>((resolve, reject) => {
    pending.set(request.requestId, { resolve, reject });
    try {
      worker.postMessage(request);
    } catch (error) {
      pending.delete(request.requestId);
      const message =
        error instanceof Error ? error.message : "Failed to post message to telemetry worker";
      reject(new TelemetryWorkerError("worker-post-failed", message));
    }
  });
}

/**
 * Inspects a telemetry file (headers, preview rows, delimiter, suggested mapping) asynchronously
 * in a browser Web Worker, with a 50 MB guard and automatic synchronous fallback in Node/tests.
 */
export async function inspectTelemetryAsync(
  request: TelemetryInspectRequest,
): Promise<TelemetryInspectResult> {
  if (isTelemetryInputTooLarge(request.text, request.byteSize)) {
    return inspectTelemetrySync(request);
  }
  const requestId = nextRequestId++;
  const workerPromise = sendToWorker({ requestId, action: "inspect", payload: request });
  if (!workerPromise) {
    return inspectTelemetrySync(request);
  }
  const response = await workerPromise;
  if (response.ok && response.action === "inspect") {
    return response.result;
  }
  throw new TelemetryWorkerError(
    "worker-parse-failed",
    response.ok ? "Unexpected telemetry worker response" : response.error,
  );
}

/**
 * Parses CSV, JSON, NMEA 0183, or GPX 1.1 text into a `TelemetryImportReport` asynchronously
 * in a browser Web Worker, enforcing the 50 MB size limit and falling back cleanly when
 * `Worker` is unavailable.
 */
export async function parseTelemetryAsync(
  request: ParseTelemetryRequest,
): Promise<TelemetryImportReport> {
  if (isTelemetryInputTooLarge(request.text, request.byteSize)) {
    return parseTelemetrySync(request);
  }
  const requestId = nextRequestId++;
  const workerPromise = sendToWorker({ requestId, action: "parse", payload: request });
  if (!workerPromise) {
    return parseTelemetrySync(request);
  }
  const response = await workerPromise;
  if (response.ok && response.action === "parse") {
    return response.result;
  }
  throw new TelemetryWorkerError(
    "worker-parse-failed",
    response.ok ? "Unexpected telemetry worker response" : response.error,
  );
}

/** Terminates the shared parser worker (useful for test cleanup). */
export function disposeTelemetryWorker(): void {
  if (sharedWorker !== null) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  failAllPending("worker-disposed", "Telemetry worker disposed");
  workerDisabled = false;
}
