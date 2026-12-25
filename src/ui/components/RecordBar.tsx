import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { recordingBuffer, telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatDuration } from "../format";
import {
  downloadRecording,
  ensureRecordingAutoStopSync,
  finishRecording,
  replayRecording,
  startRecording,
  syncRecordingAutoStop,
} from "../recording";
import { FOCUS_RING, ViewportControls } from "./controls";

function LiveTake() {
  const { t } = useTranslation();
  // The buffer is not reactive; the throttled telemetry tick re-reads it.
  useThrottledTelemetry(telemetryChannel, 12);
  const full = recordingBuffer.isCapacityReached();
  return (
    <>
      <span className={`size-2 shrink-0 rounded-full ${full ? "bg-amber-400" : "bg-red-500"}`} />
      {t(recordingBuffer.isRecording() ? "record.recording" : "record.full", {
        duration: formatDuration(recordingBuffer.getDurationSec()),
        frames: recordingBuffer.getCount(),
      })}
    </>
  );
}

const ACTION_BUTTON = `h-8 cursor-pointer rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS_RING}`;

export function RecordBar() {
  const { t } = useTranslation();
  const isRecording = useAppStore((state) => state.isRecording);
  const recorded = useAppStore((state) => state.recordedDataset);
  const hasRecordedFrames = recorded !== null && recorded.frames.length > 0;
  const reachedCap = !isRecording && recorded !== null && recordingBuffer.isCapacityReached();

  useEffect(() => {
    ensureRecordingAutoStopSync();
    syncRecordingAutoStop();
  }, [isRecording, recorded]);

  return (
    <div
      role="region"
      aria-label={t("record.region")}
      data-testid="record-bar"
      className="pointer-events-auto w-full max-w-3xl rounded-xl border border-white/10 bg-slate-950/72 px-4 py-3 text-slate-100 shadow-2xl backdrop-blur-md"
    >
      <div className="flex h-9 items-center gap-4">
        <button
          type="button"
          data-testid="btn-record-toggle"
          aria-label={t(isRecording ? "record.stop" : "record.start")}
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
          className="flex min-w-0 flex-1 items-center gap-2 font-mono text-xs tabular-nums whitespace-nowrap text-slate-300"
        >
          {isRecording ? (
            <LiveTake />
          ) : recorded ? (
            <>
              {reachedCap && <span className="size-2 shrink-0 rounded-full bg-amber-400" />}
              {t(reachedCap ? "record.full" : "record.recorded", {
                duration: formatDuration(recorded.meta.durationSec),
                frames: recorded.meta.frameCount,
              })}
            </>
          ) : (
            t("record.ready")
          )}
        </span>
        {recorded && !isRecording && (
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              data-testid="btn-export-json"
              disabled={!hasRecordedFrames}
              onClick={() => downloadRecording(recorded)}
              className={`${ACTION_BUTTON} text-slate-300 hover:bg-white/5 hover:text-slate-50`}
            >
              {t("record.exportJson")}
            </button>
            <button
              type="button"
              data-testid="btn-replay-recorded"
              disabled={!hasRecordedFrames}
              onClick={() => replayRecording(recorded)}
              className={`${ACTION_BUTTON} bg-white/15 text-slate-50 hover:bg-white/20`}
            >
              {t("record.viewInReplay")}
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
