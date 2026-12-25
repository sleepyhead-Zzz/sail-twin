import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "@/store";
import { ImportModal } from "./components/ImportModal";
import { DatasetSourceBadge, ModeSwitchBar } from "./components/ModeSwitchBar";
import { RecordBar } from "./components/RecordBar";
import { SimControlPanel } from "./components/SimControlPanel";
import { TelemetryHud } from "./components/TelemetryHud";
import { TimelineBar } from "./components/TimelineBar";
import { FOCUS_RING } from "./components/controls";
import { useBootstrapBuiltinTrack } from "./hooks/useBootstrapBuiltinTrack";
import { setAppLocale } from "./i18n";

const HEADER_BUTTON_BASE = `pointer-events-auto h-7 cursor-pointer rounded-lg border bg-slate-950/72 text-xs font-medium whitespace-nowrap backdrop-blur-md transition-colors hover:text-white ${FOCUS_RING}`;
const HEADER_BUTTON = `${HEADER_BUTTON_BASE} border-white/10 px-2.5 text-slate-200`;

function AudioToggle() {
  const { t } = useTranslation();
  const audioEnabled = useAppStore((state) => state.audioEnabled);
  const setAudioEnabled = useAppStore((state) => state.setAudioEnabled);
  const label = t(audioEnabled ? "header.muteAudio" : "header.enableAudio");
  return (
    <button
      type="button"
      data-testid="btn-toggle-audio"
      aria-pressed={audioEnabled}
      aria-label={label}
      title={label}
      onClick={() => setAudioEnabled(!audioEnabled)}
      className={`${HEADER_BUTTON_BASE} inline-flex items-center justify-center px-2 ${
        audioEnabled ? "border-cyan-300/40 text-cyan-200" : "border-white/10 text-slate-400"
      }`}
    >
      <svg
        viewBox="0 0 16 16"
        className="size-3.5 fill-none stroke-current"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M2.5 6h2.75L8.5 3.25v9.5L5.25 10H2.5z" />
        {audioEnabled ? (
          <>
            <path d="M10.75 5.75a3.2 3.2 0 0 1 0 4.5" />
            <path d="M12.75 3.75a6 6 0 0 1 0 8.5" />
          </>
        ) : (
          <>
            <path d="M11 6l3 4" />
            <path d="M14 6l-3 4" />
          </>
        )}
      </svg>
    </button>
  );
}

function LocaleToggle() {
  const { t, i18n } = useTranslation();
  const chinese = i18n.language === "zh-CN";
  const inkOf = (active: boolean) => (active ? "text-slate-50" : "text-slate-400");
  return (
    <button
      type="button"
      data-testid="btn-toggle-locale"
      aria-label={t("header.switchLanguage")}
      onClick={() => setAppLocale(chinese ? "en" : "zh-CN")}
      className={HEADER_BUTTON}
    >
      <span className={inkOf(chinese)}>中</span> / <span className={inkOf(!chinese)}>EN</span>
    </button>
  );
}

export function HudRoot() {
  useBootstrapBuiltinTrack();
  const { t } = useTranslation();
  const [importing, setImporting] = useState(false);
  const simulating = useAppStore((state) => state.mode === "simulation");
  const hudVisible = useAppStore((state) => state.layers.hud);
  const setLayers = useAppStore((state) => state.setLayers);

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col gap-3 p-4">
      <header className="grid grid-cols-[1fr_auto_1fr] items-center gap-4">
        <span className="text-sm font-semibold tracking-wide text-slate-100 text-shadow-md">
          VELA-SIM
        </span>
        <ModeSwitchBar />
        <div className="flex items-center justify-end gap-2">
          <DatasetSourceBadge />
          <button
            type="button"
            data-testid="btn-open-import"
            onClick={() => setImporting(true)}
            className={HEADER_BUTTON}
          >
            {t("header.import")}
          </button>
          <AudioToggle />
          <LocaleToggle />
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <div className="absolute top-0 left-0 flex max-h-full">
          <TelemetryHud />
        </div>
        {!hudVisible && (
          <button
            type="button"
            data-testid="btn-restore-hud"
            onClick={() => setLayers({ hud: true })}
            className="pointer-events-auto absolute top-0 left-0 h-8 cursor-pointer rounded-lg border border-white/10 bg-slate-950/72 px-3 text-xs font-medium text-slate-200 backdrop-blur-md transition-colors outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-300"
          >
            {t("header.showHud")}
          </button>
        )}
        {simulating && (
          <div className="absolute top-0 right-0 flex max-h-full">
            <SimControlPanel />
          </div>
        )}
      </div>

      <div className="flex justify-center">{simulating ? <RecordBar /> : <TimelineBar />}</div>

      {importing && <ImportModal onClose={() => setImporting(false)} />}
    </div>
  );
}
