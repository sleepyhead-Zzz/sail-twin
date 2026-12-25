import { useTranslation } from "react-i18next";
import type { AppMode } from "@/contracts";
import { useAppStore } from "@/store";
import { formatDuration } from "../format";
import { switchMode } from "../recording";
import { SegmentedControl } from "./controls";

const MODES: readonly AppMode[] = ["replay", "simulation"];

export function ModeSwitchBar() {
  const { t } = useTranslation();
  const mode = useAppStore((state) => state.mode);
  return (
    <div className="pointer-events-auto rounded-xl border border-white/10 bg-slate-950/72 p-0.5 shadow-2xl backdrop-blur-md">
      <SegmentedControl
        label={t("mode.label")}
        testIdPrefix="btn-mode"
        options={MODES.map((value) => ({ value, label: t(`mode.${value}`) }))}
        value={mode}
        onChange={switchMode}
      />
    </div>
  );
}

export function DatasetSourceBadge() {
  const { t } = useTranslation();
  const meta = useAppStore((state) => state.activeDatasetMeta);
  // Only an imported voyage carries a name of its own, taken from the file.
  const title =
    meta?.source === "builtin" || meta?.source === "recorded"
      ? t(`source.${meta.source}Title`)
      : meta?.name;
  return (
    <span
      data-testid="dataset-source-badge"
      data-source={meta?.source ?? "none"}
      title={title}
      className="rounded-lg border border-white/10 bg-slate-950/72 px-2.5 py-1 text-xs whitespace-nowrap text-slate-200 backdrop-blur-md"
    >
      {meta
        ? `${t(`source.${meta.source}`)} · ${formatDuration(meta.durationSec)}`
        : t("source.none")}
    </span>
  );
}
