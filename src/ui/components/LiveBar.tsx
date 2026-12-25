import { useTranslation } from "react-i18next";
import { normalizeLocale, type AppLocale, type LiveStreamStatus } from "@/contracts";
import { recordingBuffer, telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatDuration } from "../format";
import { liveController } from "../liveController";
import { FOCUS_RING, ViewportControls } from "./controls";

export function liveStatusLabelKey(status: LiveStreamStatus) {
  switch (status) {
    case "connected":
      return "live.statusConnected" as const;
    case "connecting":
      return "live.statusConnecting" as const;
    case "reconnecting":
      return "live.statusReconnecting" as const;
    case "degraded":
      return "live.statusDegraded" as const;
    case "error":
      return "live.statusError" as const;
    default:
      return "live.statusDisconnected" as const;
  }
}

export function liveStatusDotClass(status: LiveStreamStatus): string {
  switch (status) {
    case "connected":
      return "bg-emerald-400";
    case "connecting":
    case "reconnecting":
      return "bg-cyan-300 animate-pulse motion-reduce:animate-none";
    case "degraded":
      return "bg-amber-400";
    case "error":
      return "bg-red-400";
    default:
      return "bg-slate-500";
  }
}

function LiveRecordingCounter({ locale }: { locale: AppLocale }) {
  const { t } = useTranslation();
  useThrottledTelemetry(telemetryChannel, 12);
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums text-red-200">
      <span className="size-2 shrink-0 rounded-full bg-red-500" />
      {t("live.recordingLive", {
        duration: formatDuration(recordingBuffer.getDurationSec(), locale),
        frames: recordingBuffer.getCount(),
      })}
    </span>
  );
}

const BAR_BTN = `h-8 cursor-pointer rounded-lg px-3 text-xs font-medium whitespace-nowrap transition-colors ${FOCUS_RING}`;

export function LiveBar({ onConfigure }: { onConfigure: () => void }) {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const status = useAppStore((state) => state.liveStatus);
  const stats = useAppStore((state) => state.liveStats);
  const isRecording = useAppStore((state) => state.isRecording);
  const connected = status !== "disconnected";

  return (
    <div
      role="region"
      aria-label={t("live.region")}
      data-testid="live-bar"
      className="glass-surface-2 pointer-events-auto w-full max-w-4xl rounded-2xl px-2.5 py-2 text-slate-100 sm:px-4 sm:py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
          <span
            data-testid="live-status-pill"
            data-live-status={status}
            className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-xs font-medium text-slate-100"
          >
            <span className={`size-2 rounded-full ${liveStatusDotClass(status)}`} />
            {t(liveStatusLabelKey(status))}
          </span>
          <span className="font-mono text-xs tabular-nums text-slate-300">
            {t("live.hzValue", { value: stats.rxHz.toFixed(1) })} ·{" "}
            {t("live.msValue", { value: Math.round(stats.latencyMs) })}
          </span>
          {isRecording && <LiveRecordingCounter locale={locale} />}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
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

      <div className="mt-2 flex min-w-0 max-w-full flex-wrap items-center justify-between gap-x-3 gap-y-1.5 sm:mt-2.5 sm:gap-x-4 sm:gap-y-2">
        <ViewportControls />
      </div>
    </div>
  );
}
