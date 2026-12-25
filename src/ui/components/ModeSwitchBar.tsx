import { useTranslation } from "react-i18next";
import type { AppMode, DatasetSourceKind, TelemetryDatasetMeta } from "@/contracts";
import { useAppStore } from "@/store";
import { formatDuration } from "../format";
import { selectTrackDataset, switchMode } from "../recording";
import { FOCUS_RING, SegmentedControl } from "./controls";

const MODES: readonly AppMode[] = ["replay", "simulation", "training", "live"];

function isImportedSource(source: DatasetSourceKind): boolean {
  return (
    source === "imported-csv" ||
    source === "imported-json" ||
    source === "imported-nmea" ||
    source === "imported-gpx"
  );
}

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

function formatDatasetOption(
  meta: TelemetryDatasetMeta,
  sourceLabel: string,
  includeName: boolean,
): string {
  const duration = formatDuration(meta.durationSec);
  if (includeName && meta.name.trim().length > 0) {
    return `${sourceLabel}: ${meta.name} · ${duration}`;
  }
  return `${sourceLabel} · ${duration}`;
}

export function DatasetSourceBadge() {
  const { t } = useTranslation();
  const meta = useAppStore((state) => state.activeDatasetMeta);
  const activeDatasetId = useAppStore((state) => state.activeDatasetId);
  const registry = useAppStore((state) => state.datasetRegistry);
  // Only an imported voyage carries a name of its own, taken from the file.
  const title =
    meta?.source === "builtin" || meta?.source === "recorded"
      ? t(`source.${meta.source}Title`)
      : meta?.name;

  if (registry.length > 1) {
    return (
      <div
        data-testid="dataset-source-badge"
        data-source={meta?.source ?? "none"}
        title={title}
        className="pointer-events-auto relative inline-flex h-7 items-center rounded-lg border border-white/10 bg-slate-950/72 backdrop-blur-md transition-colors hover:border-cyan-300/35"
      >
        <select
          data-testid="dataset-switcher"
          aria-label={t("source.switchTrack")}
          value={activeDatasetId ?? ""}
          onChange={(event) => {
            const id = event.currentTarget.value;
            if (id) selectTrackDataset(id);
          }}
          className={`h-full max-w-52 cursor-pointer appearance-none truncate rounded-lg bg-transparent pr-6 pl-2.5 font-mono text-xs text-slate-100 ${FOCUS_RING}`}
        >
          {registry.map(({ meta: entry }) => (
            <option key={entry.id} value={entry.id} className="bg-slate-900 text-slate-100">
              {formatDatasetOption(
                entry,
                t(`source.${entry.source}`),
                isImportedSource(entry.source),
              )}
            </option>
          ))}
        </select>
        <svg
          viewBox="0 0 16 16"
          className="pointer-events-none absolute right-2 size-3.5 fill-none stroke-slate-400"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4.5 6.5 8 10l3.5-3.5" />
        </svg>
      </div>
    );
  }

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
