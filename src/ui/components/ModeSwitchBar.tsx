import { useTranslation } from "react-i18next";
import {
  normalizeLocale,
  type AppLocale,
  type AppMode,
  type TelemetryDatasetMeta,
} from "@/contracts";
import { useAppStore } from "@/store";
import { formatDuration } from "../format";
import { resolveDatasetDisplayName } from "../i18n/sharedLabels";
import { selectTrackDataset, switchMode } from "../recording";
import { FOCUS_RING, SegmentedControl } from "./controls";

const MODES: readonly AppMode[] = ["replay", "simulation", "training", "live"];

export function ModeSwitchBar() {
  const { t } = useTranslation();
  const mode = useAppStore((state) => state.mode);
  return (
    <div className="pointer-events-auto shrink-0 rounded-lg border border-white/10 bg-white/[0.04] p-0.5">
      <SegmentedControl
        label={t("mode.label")}
        testIdPrefix="btn-mode"
        options={MODES.map((value) => ({ value, label: t(`mode.${value}`) }))}
        value={mode}
        onChange={switchMode}
        compact
      />
    </div>
  );
}

function shouldShowDatasetName(meta: TelemetryDatasetMeta): boolean {
  return !(meta.source === "builtin" && meta.id.startsWith("builtin"));
}

function formatDatasetOption(
  meta: TelemetryDatasetMeta,
  sourceLabel: string,
  colon: string,
  locale: AppLocale,
): string {
  const duration = formatDuration(meta.durationSec, locale);
  const displayName = resolveDatasetDisplayName(meta, locale).trim();
  if (shouldShowDatasetName(meta) && displayName.length > 0) {
    return `${sourceLabel}${colon}${displayName} · ${duration}`;
  }
  return `${sourceLabel} · ${duration}`;
}

export function DatasetSourceBadge() {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const meta = useAppStore((state) => state.activeDatasetMeta);
  const activeDatasetId = useAppStore((state) => state.activeDatasetId);
  const registry = useAppStore((state) => state.datasetRegistry);
  const title = meta ? resolveDatasetDisplayName(meta, locale) : undefined;
  const colon = t("common.colon");

  if (registry.length > 1) {
    return (
      <div
        data-testid="dataset-source-badge"
        data-source={meta?.source ?? "none"}
        title={title}
        className="pointer-events-auto relative flex h-7 w-full items-center rounded-lg border border-white/10 bg-white/[0.06] transition-colors hover:border-cyan-300/35"
      >
        <select
          data-testid="dataset-switcher"
          aria-label={t("source.switchTrack")}
          value={activeDatasetId ?? ""}
          onChange={(event) => {
            const id = event.currentTarget.value;
            if (id) selectTrackDataset(id);
          }}
          className={`h-full w-full min-w-0 cursor-pointer appearance-none truncate rounded-lg bg-transparent pr-6 pl-2.5 font-mono text-xs text-slate-100 ${FOCUS_RING}`}
        >
          {registry.map(({ meta: entry }) => (
            <option key={entry.id} value={entry.id} className="bg-slate-900 text-slate-100">
              {formatDatasetOption(entry, t(`source.${entry.source}`), colon, locale)}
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
      className="block w-full truncate rounded-lg border border-white/10 bg-white/[0.06] px-2.5 py-1 text-xs text-slate-200"
    >
      {meta
        ? `${t(`source.${meta.source}`)} · ${formatDuration(meta.durationSec, locale)}`
        : t("source.none")}
    </span>
  );
}
