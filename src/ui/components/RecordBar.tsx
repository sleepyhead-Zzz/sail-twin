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
import { TactileHelmBar } from "./TactileHelmBar";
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

const ACTION_BUTTON = `h-7 cursor-pointer rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS_RING}`;

export function RecordBar({
  simPanelOpen = false,
  onToggleSimPanel,
}: {
  simPanelOpen?: boolean;
  onToggleSimPanel?: () => void;
} = {}) {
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
      className="glass-surface-2 pointer-events-auto w-full max-w-4xl space-y-2 rounded-2xl px-2.5 py-2 text-slate-100 sm:px-3.5 sm:py-2.5"
    >
      <TactileHelmBar
        simPanelOpen={simPanelOpen}
        onToggleSimPanel={onToggleSimPanel ?? (() => {})}
      />

      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-white/10 pt-2 sm:gap-x-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-2.5">
          <button
            type="button"
            data-testid="btn-record-toggle"
            aria-label={t(isRecording ? "record.stop" : "record.start")}
            onClick={isRecording ? finishRecording : startRecording}
            className={`grid size-7 shrink-0 cursor-pointer place-items-center rounded-full bg-slate-100 text-red-600 transition-colors hover:bg-white ${FOCUS_RING}`}
          >
            <svg viewBox="0 0 16 16" className="size-3.5 fill-current" aria-hidden="true">
              {isRecording ? (
                <rect x="3" y="3" width="10" height="10" rx="1.5" />
              ) : (
                <circle cx="8" cy="8" r="5.5" />
              )}
            </svg>
          </button>
          <span
            data-testid="rec-status"
            className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums whitespace-nowrap text-slate-300"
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
            <div className="flex shrink-0 gap-1.5">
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

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:gap-2">
          <ViewportControls />
        </div>
      </div>
    </div>
  );
}
