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

interface PendingRequest {
  readonly resolve: (value: TelemetryWorkerResponse) => void;
  readonly reject: (error: Error) => void;
}

let sharedWorker: Worker | null = null;
let workerDisabled = false;
let nextRequestId = 1;
const pending = new Map<number, PendingRequest>();

function failAllPending(reason: string): void {
  const error = new Error(reason);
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
      entry.resolve(response);
    };
    worker.onerror = (event: ErrorEvent) => {
      const message = event.message || "Telemetry worker encountered an error";
      sharedWorker = null;
      workerDisabled = true;
      worker.terminate();
      failAllPending(message);
    };
    worker.onmessageerror = () => {
      sharedWorker = null;
      workerDisabled = true;
      worker.terminate();
      failAllPending("Telemetry worker message deserialization failed");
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
      reject(
        error instanceof Error ? error : new Error("Failed to post message to telemetry worker"),
      );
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
  try {
    const response = await workerPromise;
    if (response.ok && response.action === "inspect") {
      return response.result;
    }
    return inspectTelemetrySync(request);
  } catch {
    return inspectTelemetrySync(request);
  }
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
  try {
    const response = await workerPromise;
    if (response.ok && response.action === "parse") {
      return response.result;
    }
    return {
      dataset: null,
      issues: [{ severity: "error", code: "unreadable", rows: 0, firstRow: 0 }],
      rowCount: 0,
    };
  } catch {
    return parseTelemetrySync(request);
  }
}

/** Terminates the shared parser worker (useful for test cleanup). */
export function disposeTelemetryWorker(): void {
  if (sharedWorker !== null) {
    sharedWorker.terminate();
    sharedWorker = null;
  }
  failAllPending("Telemetry worker disposed");
  workerDisabled = false;
}
