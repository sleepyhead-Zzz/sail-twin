import { recordingBuffer, telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatDuration } from "../format";
import { downloadRecording, finishRecording, replayRecording, startRecording } from "../recording";
import { FOCUS_RING, ViewportControls } from "./controls";

function formatTake(durationSec: number, frameCount: number): string {
  return `${formatDuration(durationSec)} (${frameCount} frames)`;
}

function LiveTake() {
  // The buffer is not reactive; the throttled telemetry tick re-reads it.
  useThrottledTelemetry(telemetryChannel, 12);
  const full = !recordingBuffer.isRecording();
  return (
    <>
      <span className="size-2 shrink-0 rounded-full bg-red-500" />
      {full ? "Recording full" : "Recording"} ·{" "}
      {formatTake(recordingBuffer.getDurationSec(), recordingBuffer.getCount())}
    </>
  );
}

const ACTION_BUTTON = `h-8 cursor-pointer rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-colors ${FOCUS_RING}`;

export function RecordBar() {
  const isRecording = useAppStore((state) => state.isRecording);
  const recorded = useAppStore((state) => state.recordedDataset);

  return (
    <div
      role="region"
      aria-label="Recording controls"
      data-testid="record-bar"
      className="pointer-events-auto w-full max-w-3xl rounded-xl border border-white/10 bg-slate-950/72 px-4 py-3 text-slate-100 shadow-2xl backdrop-blur-md"
    >
      <div className="flex h-9 items-center gap-4">
        <button
          type="button"
          data-testid="btn-record-toggle"
          aria-label={isRecording ? "Stop recording" : "Start recording"}
          onClick={isRecording ? finishRecording : startRecording}
          className={`grid size-9 shrink-0 cursor-pointer place-items-center rounded-full bg-slate-100 text-red-600 transition-colors hover:bg-white ${FOCUS_RING}`}
        >
          <svg viewBox="0 0 16 16" className="size-4 fill-current" aria-hidden="true">
            {isRecording ? (
              <rect x="3" y="3" width="10" height="10" rx="1.5" />
            ) : (
              <circle cx="8" cy="8" r="6" />
            )}
          </svg>
        </button>
        <span
          data-testid="rec-status"
          className="flex min-w-0 flex-1 items-center gap-2 font-mono text-xs whitespace-nowrap text-slate-300"
        >
          {isRecording ? (
            <LiveTake />
          ) : recorded ? (
            `Recorded · ${formatTake(recorded.meta.durationSec, recorded.meta.frameCount)}`
          ) : (
            "Ready to record"
          )}
        </span>
        {recorded && !isRecording && (
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              data-testid="btn-export-json"
              onClick={() => downloadRecording(recorded)}
              className={`${ACTION_BUTTON} text-slate-300 hover:bg-white/5 hover:text-slate-50`}
            >
              Export JSON
            </button>
            <button
              type="button"
              data-testid="btn-replay-recorded"
              onClick={() => replayRecording(recorded)}
              className={`${ACTION_BUTTON} bg-white/15 text-slate-50 hover:bg-white/20`}
            >
              View in Replay
            </button>
          </div>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <ViewportControls />
      </div>
    </div>
  );
}
