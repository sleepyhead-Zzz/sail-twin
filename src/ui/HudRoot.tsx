import { useAppStore } from "@/store";
import { DatasetSourceBadge, ModeSwitchBar } from "./components/ModeSwitchBar";
import { RecordBar } from "./components/RecordBar";
import { SimControlPanel } from "./components/SimControlPanel";
import { TelemetryHud } from "./components/TelemetryHud";
import { TimelineBar } from "./components/TimelineBar";
import { useBootstrapBuiltinTrack } from "./hooks/useBootstrapBuiltinTrack";

export function HudRoot() {
  useBootstrapBuiltinTrack();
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
        <div className="flex justify-end">
          <DatasetSourceBadge />
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <div className="absolute top-0 left-0">
          <TelemetryHud />
        </div>
        {!hudVisible && (
          <button
            type="button"
            data-testid="btn-restore-hud"
            onClick={() => setLayers({ hud: true })}
            className="pointer-events-auto absolute top-0 left-0 h-8 cursor-pointer rounded-lg border border-white/10 bg-slate-950/72 px-3 text-xs font-medium text-slate-200 backdrop-blur-md transition-colors outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-300"
          >
            Show HUD
          </button>
        )}
        {simulating && (
          <div className="absolute top-0 right-0 flex max-h-full">
            <SimControlPanel />
          </div>
        )}
      </div>

      <div className="flex justify-center">{simulating ? <RecordBar /> : <TimelineBar />}</div>
    </div>
  );
}
