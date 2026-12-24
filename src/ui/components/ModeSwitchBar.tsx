import type { AppMode, DatasetSourceKind } from "@/contracts";
import { useAppStore } from "@/store";
import { formatDuration } from "../format";
import { switchMode } from "../recording";
import { SegmentedControl } from "./controls";

const MODES: readonly { value: AppMode; label: string }[] = [
  { value: "replay", label: "Replay" },
  { value: "simulation", label: "Simulation" },
];

const SOURCE_LABEL: Record<DatasetSourceKind, string> = {
  builtin: "Built-in",
  recorded: "Recorded",
  "imported-csv": "CSV",
  "imported-json": "JSON",
};

export function ModeSwitchBar() {
  const mode = useAppStore((state) => state.mode);
  return (
    <div className="pointer-events-auto rounded-xl border border-white/10 bg-slate-950/72 p-0.5 shadow-2xl backdrop-blur-md">
      <SegmentedControl
        label="Mode"
        testIdPrefix="btn-mode"
        options={MODES}
        value={mode}
        onChange={switchMode}
      />
    </div>
  );
}

export function DatasetSourceBadge() {
  const meta = useAppStore((state) => state.activeDatasetMeta);
  return (
    <span
      data-testid="dataset-source-badge"
      data-source={meta?.source ?? "none"}
      title={meta?.name}
      className="rounded-lg border border-white/10 bg-slate-950/72 px-2.5 py-1 text-xs whitespace-nowrap text-slate-200 backdrop-blur-md"
    >
      {meta ? `${SOURCE_LABEL[meta.source]} · ${formatDuration(meta.durationSec)}` : "No track"}
    </span>
  );
}
