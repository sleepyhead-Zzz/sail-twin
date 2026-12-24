import { useAppStore } from "@/store";
import { TelemetryHud } from "./components/TelemetryHud";
import { TimelineBar } from "./components/TimelineBar";
import { formatClock } from "./format";
import { useBootstrapBuiltinTrack } from "./hooks/useBootstrapBuiltinTrack";

export function HudRoot() {
  useBootstrapBuiltinTrack();
  const meta = useAppStore((state) => state.activeDatasetMeta);
  const hudVisible = useAppStore((state) => state.layers.hud);
  const setLayers = useAppStore((state) => state.setLayers);

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col gap-3 p-4">
      <header className="flex min-h-8 items-center gap-4">
        <span className="text-sm font-semibold tracking-wide text-slate-100 text-shadow-md">
          VELA-SIM
        </span>
        {meta && (
          <span
            data-testid="track-badge"
            className="flex items-baseline gap-2 rounded-lg border border-white/10 bg-slate-950/72 px-2.5 py-1 text-xs text-slate-200 backdrop-blur-md"
          >
            {meta.name}
            <span className="font-mono text-slate-400">{formatClock(meta.durationSec)}</span>
          </span>
        )}
        {/* Reserved for the Slice 2 simulation controls. */}
        <div className="min-w-0 flex-1" />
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
      </div>

      <div className="flex justify-center">
        <TimelineBar />
      </div>
    </div>
  );
}
