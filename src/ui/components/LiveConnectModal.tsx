import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LiveProtocol, LiveStreamErrorDetail, LiveStreamStatus } from "@/contracts";
import { useAppStore } from "@/store";
import { liveController } from "../liveController";
import { useSafeDialogBackdrop } from "../layers";
import { FOCUS_RING, SegmentedControl } from "./controls";

type TranslateFn = ReturnType<typeof useTranslation>["t"];

function formatLiveErrorDetail(detail: LiveStreamErrorDetail, t: TranslateFn): string {
  switch (detail.code) {
    case "url-required":
      return t("live.error.url-required");
    case "unsupported-scheme":
      return t("live.error.unsupported-scheme", {
        scheme: String(detail.params?.scheme ?? ""),
      });
    case "invalid-url":
      return t("live.error.invalid-url", {
        detail: String(detail.params?.detail ?? ""),
      });
    case "ws-unavailable":
      return t("live.error.ws-unavailable");
    case "simulated-protocol-mismatch":
      return t("live.error.simulated-protocol-mismatch");
    case "ws-construct-failed":
      return t("live.error.ws-construct-failed");
    case "ws-close-failed":
      return t("live.error.ws-close-failed");
    case "transport-error":
      return t("live.error.transport-error");
    case "connection-closed": {
      const code = detail.params?.code;
      return code === undefined
        ? t("live.error.connection-closed-unknown")
        : t("live.error.connection-closed", { code });
    }
  }
}

const PROTOCOLS: readonly {
  readonly value: LiveProtocol;
  readonly labelKey:
    | "live.protoSimulated"
    | "live.protoSignalk"
    | "live.protoJson"
    | "live.protoNmea";
}[] = [
  { value: "simulated", labelKey: "live.protoSimulated" },
  { value: "signalk", labelKey: "live.protoSignalk" },
  { value: "json", labelKey: "live.protoJson" },
  { value: "nmea-ws", labelKey: "live.protoNmea" },
];

const SIMULATED_RATES = [
  { value: 2, label: "2 Hz" },
  { value: 5, label: "5 Hz" },
  { value: 10, label: "10 Hz" },
] as const;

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

export function LiveConnectModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backdropHandlers = useSafeDialogBackdrop(onClose);
  const liveConfig = useAppStore((state) => state.liveConfig);
  const liveStatus = useAppStore((state) => state.liveStatus);
  const liveStats = useAppStore((state) => state.liveStats);

  const [protocol, setProtocol] = useState<LiveProtocol>(liveConfig.protocol);
  const [url, setUrl] = useState(liveConfig.url);
  const [simulatedHz, setSimulatedHz] = useState<number>(liveConfig.simulatedHz ?? 5);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const isActive = liveStatus !== "disconnected";
  const errorMessage = liveStats.lastErrorDetail
    ? formatLiveErrorDetail(liveStats.lastErrorDetail, t)
    : liveStats.lastError;

  function handleConnect() {
    liveController.connect({
      protocol,
      url: url.trim(),
      simulatedHz,
    });
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      data-testid="live-connect-modal"
      aria-modal="true"
      aria-labelledby="live-modal-title"
      onClose={onClose}
      {...backdropHandlers}
      className="pointer-events-auto m-auto w-[min(34rem,calc(100vw-2rem))] rounded-2xl border border-white/10 bg-slate-950/88 text-slate-100 shadow-2xl backdrop-blur-xl backdrop:bg-slate-950/50"
    >
      <div className="flex flex-col">
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-3">
          <div className="flex items-center gap-2">
            <span className={`size-2 rounded-full ${liveStatusDotClass(liveStatus)}`} />
            <h2 id="live-modal-title" className="text-sm font-semibold">
              {t("live.modalTitle")}
            </h2>
          </div>
          <button
            type="button"
            data-testid="btn-live-modal-close"
            aria-label={t("live.close")}
            onClick={onClose}
            className={`grid size-8 cursor-pointer place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
          >
            <svg viewBox="0 0 16 16" className="size-4 stroke-current" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="space-y-4 px-5 py-4">
          <div className="space-y-1.5">
            <span className="block text-xs font-medium text-slate-300">{t("live.protocol")}</span>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {PROTOCOLS.map(({ value, labelKey }) => {
                const selected = protocol === value;
                return (
                  <button
                    key={value}
                    type="button"
                    data-testid={`btn-live-proto-${value}`}
                    aria-pressed={selected}
                    onClick={() => setProtocol(value)}
                    className={`h-8 cursor-pointer rounded-lg px-2 text-xs font-medium transition-colors ${FOCUS_RING} ${
                      selected
                        ? "bg-cyan-300/20 text-cyan-100 ring-1 ring-cyan-300/40 ring-inset"
                        : "bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {t(labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          {protocol === "simulated" ? (
            <div className="space-y-3 rounded-xl border border-cyan-300/20 bg-cyan-400/5 p-3">
              <p className="text-xs leading-relaxed text-slate-300">{t("live.simulatedHint")}</p>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-slate-300">{t("live.rateHz")}</span>
                <SegmentedControl
                  label={t("live.rateHz")}
                  testIdPrefix="btn-live-hz"
                  options={SIMULATED_RATES}
                  value={simulatedHz}
                  onChange={setSimulatedHz}
                />
              </div>
            </div>
          ) : (
            <label className="block space-y-1.5 text-xs text-slate-300">
              <span>{t("live.url")}</span>
              <input
                type="url"
                data-testid="input-live-url"
                value={url}
                onChange={(event) => setUrl(event.currentTarget.value)}
                placeholder="ws://localhost:3000/signalk/v1/stream?subscribe=all"
                className={`h-9 w-full rounded-lg border border-white/10 bg-slate-900 px-3 font-mono text-xs text-slate-100 placeholder:text-slate-500 ${FOCUS_RING}`}
              />
            </label>
          )}

          <div
            data-testid="live-diagnostics"
            className="grid grid-cols-5 gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 font-mono text-[11px] tabular-nums"
          >
            <div>
              <span className="block font-sans text-[10px] text-slate-400">{t("live.rxRate")}</span>
              <span className="text-slate-100">{liveStats.rxHz.toFixed(1)} Hz</span>
            </div>
            <div>
              <span className="block font-sans text-[10px] text-slate-400">
                {t("live.latency")}
              </span>
              <span className="text-slate-100">{Math.round(liveStats.latencyMs)} ms</span>
            </div>
            <div>
              <span className="block font-sans text-[10px] text-slate-400">{t("live.frames")}</span>
              <span className="text-slate-100">{liveStats.frameCount}</span>
            </div>
            <div>
              <span className="block font-sans text-[10px] text-slate-400">
                {t("live.dropped")}
              </span>
              <span className="text-slate-100">{liveStats.droppedCount}</span>
            </div>
            <div>
              <span className="block font-sans text-[10px] text-slate-400">
                {t("live.reconnects")}
              </span>
              <span className="text-slate-100">{liveStats.reconnectAttempts}</span>
            </div>
          </div>

          {errorMessage && (
            <div
              role="alert"
              data-testid="live-error-banner"
              className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-3 py-2 text-xs text-amber-100"
            >
              {errorMessage}
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-white/10 px-5 py-3">
          <span className="text-xs text-slate-400">{t(liveStatusLabelKey(liveStatus))}</span>
          <div className="flex items-center gap-2">
            {isActive && (
              <button
                type="button"
                data-testid="btn-live-disconnect"
                onClick={() => liveController.disconnect()}
                className={`h-8 cursor-pointer rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-slate-200 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
              >
                {t("live.disconnect")}
              </button>
            )}
            <button
              type="button"
              data-testid="btn-live-connect"
              onClick={handleConnect}
              className={`h-8 cursor-pointer rounded-lg bg-cyan-300 px-4 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-200 ${FOCUS_RING}`}
            >
              {t("live.connect")}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
