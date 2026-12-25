import { useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeLocale, type ExportFormat, type TelemetryDataset } from "@/contracts";
import { useAppStore } from "@/store";
import { formatDuration } from "../format";
import { resolveDatasetDisplayName } from "../i18n/sharedLabels";
import { selectTrackDataset } from "../recording";
import { deleteVoyage, downloadDatasetAs, renameVoyage } from "../voyageLibrary";
import { FOCUS_RING } from "./controls";

const EXPORT_FORMATS: readonly {
  readonly format: ExportFormat;
  readonly labelKey: "voyages.exportJson" | "voyages.exportCsv" | "voyages.exportGpx";
}[] = [
  { format: "json", labelKey: "voyages.exportJson" },
  { format: "csv", labelKey: "voyages.exportCsv" },
  { format: "gpx", labelKey: "voyages.exportGpx" },
];

const MINI_BTN = `h-6 cursor-pointer rounded-md bg-white/5 px-2 text-[10px] font-medium text-slate-300 transition-colors hover:bg-white/15 hover:text-white ${FOCUS_RING}`;

function VoyageRow({
  dataset,
  active,
  comparisonColor,
  isGhost,
}: {
  dataset: TelemetryDataset;
  active: boolean;
  comparisonColor: string | null;
  isGhost: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const toggleComparisonTrack = useAppStore((state) => state.toggleComparisonTrack);
  const setGhostDatasetId = useAppStore((state) => state.setGhostDatasetId);
  const { meta } = dataset;
  const isBuiltin = meta.source === "builtin";
  const displayName = resolveDatasetDisplayName(meta, locale);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(displayName);

  function submitRename() {
    const trimmed = draftName.trim();
    if (trimmed && trimmed !== displayName) {
      void renameVoyage(meta.id, trimmed);
    }
    setEditing(false);
  }

  return (
    <li
      data-testid={`voyage-item-${meta.id}`}
      className={`rounded-lg border p-2.5 transition-colors ${
        active
          ? "border-cyan-300/40 bg-cyan-400/10"
          : "border-white/10 bg-white/[0.03] hover:border-white/20"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {editing ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                submitRename();
              }}
              className="flex items-center gap-1"
            >
              <input
                type="text"
                data-testid={`input-rename-${meta.id}`}
                value={draftName}
                onChange={(event) => setDraftName(event.currentTarget.value)}
                autoFocus
                className={`h-6 min-w-0 flex-1 rounded border border-cyan-300/40 bg-slate-900 px-1.5 text-xs text-slate-100 ${FOCUS_RING}`}
              />
              <button type="submit" className={`${MINI_BTN} bg-cyan-300/20 text-cyan-100`}>
                {t("voyages.saveName")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraftName(displayName);
                  setEditing(false);
                }}
                className={MINI_BTN}
              >
                {t("voyages.cancel")}
              </button>
            </form>
          ) : (
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-medium text-slate-100" title={displayName}>
                {displayName}
              </span>
              {active && (
                <span className="shrink-0 rounded bg-cyan-300/20 px-1.5 py-0.5 text-[9px] font-semibold text-cyan-100">
                  {t("voyages.active")}
                </span>
              )}
            </div>
          )}
          <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] tabular-nums text-slate-400">
            <span>{t(`source.${meta.source}`)}</span>
            <span>·</span>
            <span>{formatDuration(meta.durationSec, locale)}</span>
            <span>·</span>
            <span>{t("voyages.framesCount", { count: meta.frameCount })}</span>
          </div>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1">
          {!active && (
            <button
              type="button"
              data-testid={`btn-voyage-load-${meta.id}`}
              onClick={() => selectTrackDataset(meta.id)}
              className={`${MINI_BTN} bg-cyan-300/20 text-cyan-100 hover:bg-cyan-300/30`}
            >
              {t("voyages.load")}
            </button>
          )}
          <button
            type="button"
            data-testid={`btn-voyage-compare-${meta.id}`}
            aria-pressed={comparisonColor !== null}
            onClick={() =>
              toggleComparisonTrack({
                datasetId: meta.id,
                label: displayName,
                alignment: "timestamp",
                isGhost: false,
              })
            }
            className={`${MINI_BTN} inline-flex items-center gap-1 ${
              comparisonColor !== null ? "bg-white/15 text-slate-50 ring-1 ring-white/25" : ""
            }`}
          >
            {comparisonColor && (
              <span
                className="size-1.5 rounded-full"
                style={{ backgroundColor: comparisonColor }}
              />
            )}
            {t(comparisonColor !== null ? "voyages.comparing" : "voyages.compare")}
          </button>
          <button
            type="button"
            data-testid={`btn-voyage-ghost-${meta.id}`}
            aria-pressed={isGhost}
            onClick={() => setGhostDatasetId(isGhost ? null : meta.id)}
            className={`${MINI_BTN} ${
              isGhost ? "bg-sky-400/25 text-sky-100 ring-1 ring-sky-300/40" : ""
            }`}
          >
            {t(isGhost ? "voyages.ghostActive" : "voyages.setGhost")}
          </button>
          {!isBuiltin && !editing && (
            <button
              type="button"
              data-testid={`btn-voyage-rename-${meta.id}`}
              onClick={() => {
                setDraftName(displayName);
                setEditing(true);
              }}
              className={MINI_BTN}
            >
              {t("voyages.rename")}
            </button>
          )}
          {!isBuiltin && (
            <button
              type="button"
              data-testid={`btn-voyage-delete-${meta.id}`}
              onClick={() => void deleteVoyage(meta.id)}
              className={`${MINI_BTN} text-amber-200/80 hover:bg-red-500/20 hover:text-red-100`}
            >
              {t("voyages.delete")}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          {EXPORT_FORMATS.map(({ format, labelKey }) => (
            <button
              key={format}
              type="button"
              data-testid={`btn-voyage-export-${format}-${meta.id}`}
              onClick={() => downloadDatasetAs(dataset, format)}
              className={MINI_BTN}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
      </div>
    </li>
  );
}

export function VoyageLibraryDrawer({ persistent = true }: { persistent?: boolean }) {
  const { t } = useTranslation();
  const open = useAppStore((state) => state.voyageLibraryOpen);
  const setOpen = useAppStore((state) => state.setVoyageLibraryOpen);
  const registry = useAppStore((state) => state.datasetRegistry);
  const activeDatasetId = useAppStore((state) => state.activeDatasetId);
  const comparisonTracks = useAppStore((state) => state.comparisonTracks);
  const ghostDatasetId = useAppStore((state) => state.ghostDatasetId);

  if (!open) return null;

  return (
    <aside
      data-testid="voyage-library-drawer"
      aria-label={t("voyages.title")}
      className="pointer-events-auto flex max-h-full w-80 flex-col overflow-hidden rounded-xl border border-white/10 bg-slate-950/85 text-slate-100 shadow-2xl backdrop-blur-xl"
    >
      <header className="flex items-center justify-between border-b border-white/10 px-4 py-2.5">
        <div className="flex items-baseline gap-2">
          <h2 className="text-xs font-semibold text-slate-100">{t("voyages.title")}</h2>
          <span className="font-mono text-[10px] text-slate-400">
            {t("voyages.count", { count: registry.length })}
          </span>
        </div>
        <button
          type="button"
          data-testid="btn-close-voyages"
          aria-label={t("voyages.close")}
          onClick={() => setOpen(false)}
          className={`grid size-6 cursor-pointer place-items-center rounded-md text-slate-400 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
        >
          ×
        </button>
      </header>

      <div className="border-b border-white/5 px-4 py-1.5 text-[10px] text-slate-400">
        {persistent ? t("voyages.persisted") : t("voyages.storageFallback")}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {registry.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-400">{t("voyages.empty")}</p>
        ) : (
          <ul className="space-y-2">
            {registry.map((dataset) => {
              const cmp = comparisonTracks.find((track) => track.datasetId === dataset.meta.id);
              return (
                <VoyageRow
                  key={dataset.meta.id}
                  dataset={dataset}
                  active={dataset.meta.id === activeDatasetId}
                  comparisonColor={cmp?.color ?? null}
                  isGhost={ghostDatasetId === dataset.meta.id}
                />
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
