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

const HEADER_BUTTON = `pointer-events-auto h-7 cursor-pointer rounded-lg border border-white/10 bg-slate-950/72 px-2.5 text-xs font-medium whitespace-nowrap text-slate-200 backdrop-blur-md transition-colors hover:text-white ${FOCUS_RING}`;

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
