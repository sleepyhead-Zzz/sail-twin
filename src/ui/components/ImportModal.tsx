import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  createCsvJsonParser,
  createSampleDirtyCsv,
  extractRawTable,
  suggestFieldMapping,
  type ImportFormat,
  type TelemetryImportIssue,
} from "@/adapters";
import {
  TELEMETRY_FIELD_KEYS,
  type FieldMappingSpec,
  type TelemetryDataset,
  type TelemetryFieldKey,
} from "@/contracts";
import { useAppStore } from "@/store";
import { formatBearing, formatClock, formatKnots, formatSignedDeg } from "../format";
import { attachDatasetSeaState, loadImported } from "../recording";
import { FOCUS_RING } from "./controls";

const PREVIEW_ROWS = 5;

const FIELD_GROUPS = [
  { title: "import.groupTime", fields: ["timestampSec", "x", "z"] },
  {
    title: "import.groupMotion",
    fields: ["headingRad", "rollRad", "pitchRad", "sogMps", "cogRad", "vx", "vz", "y", "vy"],
  },
  {
    title: "import.groupWind",
    fields: [
      "trueWindSpeedMps",
      "trueWindDirRad",
      "apparentWindSpeedMps",
      "apparentWindAngleRad",
      "waveHeightM",
    ],
  },
  { title: "import.groupRig", fields: ["mainSailAngleRad", "jibSailAngleRad", "rudderAngleRad"] },
] as const satisfies readonly { title: string; fields: readonly TelemetryFieldKey[] }[];

const GEO_COLUMNS = [
  { key: "latColumn", label: "import.latitude" },
  { key: "lonColumn", label: "import.longitude" },
] as const;

const UNIT_PICKERS = [
  {
    unit: "angle",
    label: "import.unitAngle",
    options: [
      { value: "deg", label: "import.angleDeg" },
      { value: "rad", label: "import.angleRad" },
    ],
  },
  {
    unit: "speed",
    label: "import.unitSpeed",
    options: [
      { value: "knots", label: "import.speedKnots" },
      { value: "mps", label: "import.speedMps" },
      { value: "kmh", label: "import.speedKmh" },
    ],
  },
  {
    unit: "time",
    label: "import.unitTime",
    options: [
      { value: "sec", label: "import.timeSec" },
      { value: "ms", label: "import.timeMs" },
      { value: "iso", label: "import.timeIso" },
    ],
  },
] as const;

interface Source {
  readonly name: string;
  readonly text: string;
  readonly format: ImportFormat;
  readonly headers: readonly string[];
}

function mapColumn(
  mapping: FieldMappingSpec,
  field: TelemetryFieldKey,
  column: string,
): FieldMappingSpec {
  const columns = { ...mapping.columns };
  if (column === "") delete columns[field];
  else columns[field] = column;
  return { ...mapping, columns };
}

function mapGeoColumn(
  mapping: FieldMappingSpec,
  key: "latColumn" | "lonColumn",
  column: string,
): FieldMappingSpec {
  const next = { ...mapping };
  if (column === "") delete next[key];
  else next[key] = column;
  return next;
}

const SELECT = `h-8 w-full min-w-0 cursor-pointer rounded-lg border border-white/10 bg-slate-900 px-2 text-xs ${FOCUS_RING}`;
const SECONDARY_BUTTON = `h-8 cursor-pointer rounded-lg bg-white/10 px-3 text-xs font-medium whitespace-nowrap text-slate-100 transition-colors hover:bg-white/15 ${FOCUS_RING}`;

function ColumnSelect({
  id,
  label,
  emptyLabel,
  headers,
  value,
  onChange,
}: {
  id: string;
  label: string;
  emptyLabel: string;
  headers: readonly string[];
  value: string | undefined;
  onChange: (column: string) => void;
}) {
  return (
    <label className="grid grid-cols-[8.5rem_1fr] items-center gap-2 text-xs text-slate-300">
      {label}
      <select
        data-testid={`map-${id}`}
        value={value ?? ""}
        onChange={(event) => onChange(event.currentTarget.value)}
        className={`${SELECT} ${value ? "text-slate-50" : "text-slate-400"}`}
      >
        <option value="">{emptyLabel}</option>
        {headers.map((header) => (
          <option key={header} value={header}>
            {header}
          </option>
        ))}
      </select>
    </label>
  );
}

function IssueList({ issues }: { issues: readonly TelemetryImportIssue[] }) {
  const { t } = useTranslation();
  return (
    <ul data-testid="import-issues" aria-live="polite" className="space-y-1.5">
      {issues.map(({ severity, code, field, rows, firstRow }) => (
        <li
          key={`${code}-${field}`}
          data-testid={`import-issue-${code}`}
          data-severity={severity}
          className={`flex gap-2 rounded-lg px-3 py-2 text-xs ${
            severity === "error" ? "bg-red-500/15 text-red-100" : "bg-amber-500/15 text-amber-100"
          }`}
        >
          <svg viewBox="0 0 16 16" className="size-4 shrink-0 fill-current" aria-hidden="true">
            <path
              fillRule="evenodd"
              d={
                severity === "error"
                  ? "M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1zM7.2 4v5h1.6V4zm0 6.4V12h1.6v-1.6z"
                  : "M8 1.5 15.2 14H.8zM7.2 6v4h1.6V6zm0 5v1.5h1.6V11z"
              }
            />
          </svg>
          <span>
            {field && <strong className="font-semibold">{t(`field.${field}`)} · </strong>}
            {t(`importIssue.${code}`)}
            {rows > 0 && (
              <span className="opacity-75"> {t("import.affectedRows", { rows, firstRow })}</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Preview({ dataset: { frames, fieldProvenance } }: { dataset: TelemetryDataset }) {
  const { t } = useTranslation();
  const columns: readonly {
    field: TelemetryFieldKey;
    unit: string;
    format: (value: number) => string;
  }[] = [
    { field: "x", unit: "m", format: (value) => value.toFixed(1) },
    { field: "z", unit: "m", format: (value) => value.toFixed(1) },
    { field: "sogMps", unit: "kn", format: formatKnots },
    { field: "headingRad", unit: "°", format: formatBearing },
    { field: "rollRad", unit: "°", format: formatSignedDeg },
    { field: "trueWindSpeedMps", unit: "kn", format: formatKnots },
    { field: "trueWindDirRad", unit: "°", format: formatBearing },
  ];
  return (
    <div className="overflow-x-auto rounded-lg border border-white/10">
      <table data-testid="import-preview" className="w-full text-right text-xs">
        <caption className="sr-only">{t("import.preview")}</caption>
        <thead className="text-slate-400">
          <tr className="border-b border-white/10 align-bottom">
            <th scope="col" className="px-3 py-2 text-left font-medium">
              {t("import.previewTime")}
            </th>
            {columns.map(({ field, unit }) => (
              <th key={field} scope="col" className="px-3 py-2 font-medium">
                {field === "x" || field === "z"
                  ? `${field.toUpperCase()} (${unit})`
                  : `${t(`field.${field}`)} (${unit})`}
                {fieldProvenance[field] === "derived" && (
                  <span className="block text-[10px] font-normal text-slate-500">
                    {t("hud.derived")}
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono text-slate-100">
          {frames.slice(0, PREVIEW_ROWS).map((frame, i) => (
            <tr key={i}>
              <td className="px-3 py-1 text-left">{formatClock(frame.timestampSec)}</td>
              {columns.map(({ field, format }) => (
                <td key={field} className="px-3 py-1">
                  {format(frame[field])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ImportModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  /** The newest open request, so a slower file read cannot replace a later choice. */
  const requestIdRef = useRef(0);
  const seaState = useAppStore((state) => state.seaState);
  const [source, setSource] = useState<Source | null>(null);
  const [mapping, setMapping] = useState<FieldMappingSpec>({ columns: {}, units: {} });

  // A modal dialog brings Escape, focus containment and an inert page behind it.
  // StrictMode runs this twice; closing in a cleanup instead would fire onClose.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const report = useMemo(
    () =>
      source &&
      createCsvJsonParser({ seaState, name: source.name }).parseWithIssues(
        source.text,
        source.format,
        mapping,
      ),
    [source, mapping, seaState],
  );
  const dataset = report?.dataset ?? null;

  function openText(name: string, text: string, format: ImportFormat) {
    const { headers, rows } = extractRawTable(text, format);
    setSource({ name, text, format, headers });
    setMapping(suggestFieldMapping(headers, rows));
  }

  async function openFile(file: File) {
    const requestId = ++requestIdRef.current;
    const text = await file.text();
    if (requestId !== requestIdRef.current) return;
    openText(file.name, text, /\.(json|jsonl|ndjson)$/i.test(file.name) ? "json" : "csv");
  }

  function openSample() {
    requestIdRef.current++;
    openText("sample-voyage.csv", createSampleDirtyCsv(), "csv");
  }

  function emptyLabel(field: TelemetryFieldKey): string {
    if (field === "timestampSec") return t("import.unmappedRequired");
    return t(field === "x" || field === "z" ? "import.unmappedPosition" : "import.unmappedDerived");
  }

  const measured = dataset
    ? TELEMETRY_FIELD_KEYS.filter((key) => dataset.fieldProvenance[key] === "measured").length
    : 0;

  return (
    <dialog
      ref={dialogRef}
      data-testid="import-modal"
      aria-modal="true"
      aria-labelledby="import-title"
      onClose={onClose}
      onClick={(event) => {
        // The panel covers the whole dialog box, so only the backdrop targets the dialog itself.
        if (event.target === event.currentTarget) onClose();
      }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        const file = event.dataTransfer.files[0];
        if (file) void openFile(file);
      }}
      className="pointer-events-auto m-auto w-[min(56rem,calc(100vw-2rem))] rounded-2xl border border-white/10 bg-slate-950/85 text-slate-100 shadow-2xl backdrop-blur-xl backdrop:bg-slate-950/50"
    >
      <div className="flex max-h-[calc(100dvh-4rem)] flex-col">
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-3">
          <h2 id="import-title" className="text-sm font-semibold">
            {t("import.title")}
          </h2>
          <button
            type="button"
            data-testid="btn-import-close"
            aria-label={t("import.close")}
            onClick={onClose}
            className={`grid size-8 cursor-pointer place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
          >
            <svg viewBox="0 0 16 16" className="size-4 stroke-current" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-white/20 px-4 py-3">
            <span
              data-testid="import-source-name"
              className="min-w-0 flex-1 truncate text-xs text-slate-300"
            >
              {source?.name ?? t("import.dropHint")}
            </span>
            <label
              className={`${SECONDARY_BUTTON} grid place-items-center focus-within:ring-2 focus-within:ring-cyan-300`}
            >
              {t("import.chooseFile")}
              <input
                type="file"
                data-testid="input-import-file"
                accept=".csv,.json,.jsonl,.ndjson"
                className="sr-only"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  if (file) void openFile(file);
                  // Lets the same file be chosen again after it was edited.
                  event.currentTarget.value = "";
                }}
              />
            </label>
            <button
              type="button"
              data-testid="btn-load-sample"
              onClick={openSample}
              className={SECONDARY_BUTTON}
            >
              {t("import.loadSample")}
            </button>
          </div>

          {report && <IssueList issues={report.issues} />}

          {source && source.headers.length > 0 && (
            <>
              <fieldset>
                <legend className="mb-2 text-xs font-medium text-slate-400">
                  {t("import.units")}
                </legend>
                <div className="grid grid-cols-3 gap-3">
                  {UNIT_PICKERS.map(({ unit, label, options }) => (
                    <label key={unit} className="space-y-1 text-xs text-slate-300">
                      <span>{t(label)}</span>
                      <select
                        data-testid={`unit-${unit}`}
                        value={mapping.units[unit]}
                        onChange={(event) =>
                          setMapping({
                            ...mapping,
                            units: { ...mapping.units, [unit]: event.currentTarget.value },
                          })
                        }
                        className={`${SELECT} text-slate-50`}
                      >
                        {options.map((option) => (
                          <option key={option.value} value={option.value}>
                            {t(option.label)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              </fieldset>

              {dataset && <Preview dataset={dataset} />}

              <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
                {FIELD_GROUPS.map(({ title, fields }) => (
                  <fieldset key={title} className="min-w-0">
                    <legend className="mb-2 text-xs font-medium text-slate-400">{t(title)}</legend>
                    <div className="space-y-1.5">
                      {fields.map((field) => (
                        <ColumnSelect
                          key={field}
                          id={field}
                          label={t(`field.${field}`)}
                          emptyLabel={emptyLabel(field)}
                          headers={source.headers}
                          value={mapping.columns[field]}
                          onChange={(column) => setMapping(mapColumn(mapping, field, column))}
                        />
                      ))}
                      {title === "import.groupTime" &&
                        GEO_COLUMNS.map(({ key, label }) => (
                          <ColumnSelect
                            key={key}
                            id={key}
                            label={t(label)}
                            emptyLabel={t("import.unmappedPosition")}
                            headers={source.headers}
                            value={mapping[key]}
                            onChange={(column) => setMapping(mapGeoColumn(mapping, key, column))}
                          />
                        ))}
                    </div>
                  </fieldset>
                ))}
              </div>
            </>
          )}
        </div>

        <footer className="flex items-center justify-between gap-4 border-t border-white/10 px-5 py-3">
          <span data-testid="import-summary" className="text-xs text-slate-300">
            {dataset
              ? t("import.summary", {
                  frames: dataset.meta.frameCount,
                  rows: report!.rowCount,
                  measured,
                  derived: TELEMETRY_FIELD_KEYS.length - measured,
                })
              : report && t("import.summaryBlocked")}
          </span>
          <button
            type="button"
            data-testid="btn-import-load"
            disabled={dataset === null}
            onClick={() => {
              if (!dataset) return;
              loadImported(attachDatasetSeaState(dataset, seaState));
              onClose();
            }}
            className={`h-9 cursor-pointer rounded-lg bg-slate-100 px-4 text-xs font-semibold whitespace-nowrap text-slate-950 transition-colors hover:bg-white disabled:cursor-default disabled:opacity-40 ${FOCUS_RING}`}
          >
            {t("import.load")}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
