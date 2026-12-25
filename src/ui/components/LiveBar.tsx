import { useTranslation } from "react-i18next";
import { recordingBuffer, telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatDuration } from "../format";
import { liveController } from "../liveController";
import { liveStatusDotClass, liveStatusLabelKey } from "./LiveConnectModal";
import { FOCUS_RING, ViewportControls } from "./controls";

function LiveRecordingCounter() {
  const { t } = useTranslation();
  useThrottledTelemetry(telemetryChannel, 12);
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums text-red-200">
      <span className="size-2 shrink-0 rounded-full bg-red-500" />
      {t("live.recordingLive", {
        duration: formatDuration(recordingBuffer.getDurationSec()),
        frames: recordingBuffer.getCount(),
      })}
    </span>
  );
}

const BAR_BTN = `h-8 cursor-pointer rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-colors ${FOCUS_RING}`;

export function LiveBar({ onConfigure }: { onConfigure: () => void }) {
  const { t } = useTranslation();
  const status = useAppStore((state) => state.liveStatus);
  const stats = useAppStore((state) => state.liveStats);
  const isRecording = useAppStore((state) => state.isRecording);
  const connected = status !== "disconnected";

  return (
    <div
      role="region"
      aria-label={t("live.region")}
      data-testid="live-bar"
      className="pointer-events-auto w-full max-w-3xl rounded-xl border border-white/10 bg-slate-950/72 px-4 py-3 text-slate-100 shadow-2xl backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span
            data-testid="live-status-pill"
            data-live-status={status}
            className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-xs font-medium text-slate-100"
          >
            <span className={`size-2 rounded-full ${liveStatusDotClass(status)}`} />
            {t(liveStatusLabelKey(status))}
          </span>
          <span className="font-mono text-xs tabular-nums text-slate-300">
            {stats.rxHz.toFixed(1)} Hz · {Math.round(stats.latencyMs)} ms
          </span>
          {isRecording && <LiveRecordingCounter />}
        </div>

        <div className="flex items-center gap-2">
          {!connected ? (
            <button
              type="button"
              data-testid="btn-live-start-sim"
              onClick={() => liveController.startSimulated(5)}
              className={`${BAR_BTN} bg-cyan-300 text-slate-950 hover:bg-cyan-200`}
            >
              {t("live.startSimulated")}
            </button>
          ) : (
            <>
              <button
                type="button"
                data-testid="btn-live-record-toggle"
                onClick={() => {
                  if (isRecording) void liveController.stopLiveRecording();
                  else liveController.startLiveRecording();
                }}
                className={`${BAR_BTN} ${
                  isRecording
                    ? "bg-red-500/25 text-red-100 ring-1 ring-red-400/50"
                    : "bg-white/10 text-slate-100 hover:bg-white/15"
                }`}
              >
                {t(isRecording ? "live.recordStop" : "live.recordStart")}
              </button>
              <button
                type="button"
                data-testid="btn-live-bar-disconnect"
                onClick={() => liveController.disconnect()}
                className={`${BAR_BTN} bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white`}
              >
                {t("live.disconnect")}
              </button>
            </>
          )}
          <button
            type="button"
            data-testid="btn-live-configure"
            onClick={onConfigure}
            className={`${BAR_BTN} border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10 hover:text-white`}
          >
            {t("live.configure")}
          </button>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <ViewportControls />
      </div>
    </div>
  );
}
