import {
  inspectTelemetrySync,
  parseTelemetrySync,
  type TelemetryWorkerRequest,
  type TelemetryWorkerResponse,
} from "./telemetryWorkerProtocol";

interface WorkerMessageScope {
  onmessage: ((event: MessageEvent<TelemetryWorkerRequest>) => void) | null;
  postMessage(message: TelemetryWorkerResponse): void;
}

const workerScope = globalThis as unknown as WorkerMessageScope;

workerScope.onmessage = (event: MessageEvent<TelemetryWorkerRequest>) => {
  const message = event.data;
  try {
    if (message.action === "inspect") {
      const result = inspectTelemetrySync(message.payload);
      workerScope.postMessage({
        requestId: message.requestId,
        action: "inspect",
        ok: true,
        result,
      });
      return;
    }
    const result = parseTelemetrySync(message.payload);
    workerScope.postMessage({
      requestId: message.requestId,
      action: "parse",
      ok: true,
      result,
    });
  } catch (error) {
    const detail = error instanceof Error && error.message ? error.message : "worker-parse-failed";
    workerScope.postMessage({
      requestId: message.requestId,
      action: message.action,
      ok: false,
      error: detail,
    });
  }
};
