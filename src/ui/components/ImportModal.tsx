import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  MAX_TELEMETRY_FILE_BYTES,
  TelemetryWorkerError,
  createSampleDirtyCsv,
  createSampleGpx,
  createSampleNmea,
  detectTelemetryFormat,
  inspectTelemetryAsync,
  parseTelemetryAsync,
  type TelemetryImportIssue,
  type TelemetryImportReport,
  type TelemetryWorkerErrorCode,
} from "@/adapters";
import {
  TELEMETRY_FIELD_KEYS,
  normalizeLocale,
  type FieldMappingSpec,
  type FieldUnitOverride,
  type TelemetryDataset,
  type TelemetryFieldKey,
  type TelemetryFormat,
} from "@/contracts";
import { useAppStore } from "@/store";
import { SHARED_UNIT_LABELS } from "../i18n/sharedLabels";
import {
  formatBearing,
  formatClock,
  formatSignedDeg,
  formatSpeed,
  speedUnitLabel,
} from "../format";
import { assignUniqueDatasetId, attachDatasetSeaState, loadImported } from "../recording";
import { useSafeDialogBackdrop } from "../layers";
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

const SPEED_FIELDS = new Set<TelemetryFieldKey>([
  "sogMps",
  "vx",
  "vy",
  "vz",
  "trueWindSpeedMps",
  "apparentWindSpeedMps",
]);

const ANGLE_FIELDS = new Set<TelemetryFieldKey>([
  "headingRad",
  "pitchRad",
  "rollRad",
  "cogRad",
  "trueWindDirRad",
  "apparentWindAngleRad",
  "rudderAngleRad",
  "mainSailAngleRad",
  "jibSailAngleRad",
]);

type UnitOptionLabel = (typeof UNIT_PICKERS)[number]["options"][number]["label"];

interface UnitOption {
  readonly value: FieldUnitOverride;
  readonly label: UnitOptionLabel;
}

function fieldUnitOptions(field: TelemetryFieldKey): readonly UnitOption[] | null {
  if (field === "timestampSec") return UNIT_PICKERS[2].options;
  if (SPEED_FIELDS.has(field)) return UNIT_PICKERS[1].options;
  if (ANGLE_FIELDS.has(field)) return UNIT_PICKERS[0].options;
  return null;
}

interface Source {
  readonly name: string;
  readonly text: string;
  readonly format: TelemetryFormat;
  readonly headers: readonly string[];
  readonly byteSize?: number;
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

function mapColumnUnit(
  mapping: FieldMappingSpec,
  field: TelemetryFieldKey,
  unit: string,
): FieldMappingSpec {
  const columnUnits = { ...mapping.columnUnits };
  if (unit === "") delete columnUnits[field];
  else columnUnits[field] = unit as FieldUnitOverride;
  return { ...mapping, columnUnits };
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

function workerErrorKey(code: TelemetryWorkerErrorCode) {
  switch (code) {
    case "worker-error":
      return "import.workerError.worker-error" as const;
    case "worker-deserialization":
      return "import.workerError.worker-deserialization" as const;
    case "worker-post-failed":
      return "import.workerError.worker-post-failed" as const;
    case "worker-disposed":
      return "import.workerError.worker-disposed" as const;
    case "worker-parse-failed":
      return "import.workerError.worker-parse-failed" as const;
  }
}

const SELECT = `h-8 w-full min-w-0 cursor-pointer rounded-lg border border-white/10 bg-slate-900 px-2 text-xs ${FOCUS_RING}`;
const SECONDARY_BUTTON = `h-8 cursor-pointer rounded-lg bg-white/10 px-3 text-xs font-medium whitespace-nowrap text-slate-100 transition-colors hover:bg-white/15 ${FOCUS_RING}`;

function ColumnSelect({
  id,
  label,
  emptyLabel,
  headers,
  value,
  unitOverride,
  unitOptions,
  onChange,
  onUnitChange,
}: {
  id: string;
  label: string;
  emptyLabel: string;
  headers: readonly string[];
  value: string | undefined;
  unitOverride?: FieldUnitOverride | undefined;
  unitOptions?: readonly UnitOption[] | null;
  onChange: (column: string) => void;
  onUnitChange?: (unit: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-[8.25rem_1fr_auto] items-center gap-1.5 text-xs text-slate-300">
      <span className="truncate">{label}</span>
      <select
        data-testid={`map-${id}`}
        aria-label={label}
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
      {unitOptions && onUnitChange ? (
        <select
          data-testid={`col-unit-${id}`}
          aria-label={t("import.columnUnitAria", { label })}
          disabled={!value}
          value={unitOverride ?? ""}
          onChange={(event) => onUnitChange(event.currentTarget.value)}
          className={`h-8 w-16 cursor-pointer rounded-lg border border-white/10 bg-slate-900 px-1 text-[11px] text-slate-200 disabled:cursor-default disabled:opacity-35 ${FOCUS_RING}`}
        >
          <option value="">{t("import.columnUnitDefault")}</option>
          {unitOptions.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {t(opt.label)}
            </option>
          ))}
        </select>
      ) : (
        <span className="w-16" aria-hidden="true" />
      )}
    </div>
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
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const speedLabel = speedUnitLabel(speedUnit, locale);
  const meterLabel = SHARED_UNIT_LABELS[locale].distanceM;
  const columns: readonly {
    field: TelemetryFieldKey;
    unit: string;
    format: (value: number) => string;
  }[] = [
    { field: "x", unit: meterLabel, format: (value) => value.toFixed(1) },
    { field: "z", unit: meterLabel, format: (value) => value.toFixed(1) },
    { field: "sogMps", unit: speedLabel, format: (value) => formatSpeed(value, speedUnit) },
    { field: "headingRad", unit: "°", format: formatBearing },
    { field: "rollRad", unit: "°", format: formatSignedDeg },
    {
      field: "trueWindSpeedMps",
      unit: speedLabel,
      format: (value) => formatSpeed(value, speedUnit),
    },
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
  const backdropHandlers = useSafeDialogBackdrop(onClose);
  /** The newest open request, so a slower file read cannot replace a later choice. */
  const requestIdRef = useRef(0);
  const parseIdRef = useRef(0);
  const seaState = useAppStore((state) => state.seaState);
  const [source, setSource] = useState<Source | null>(null);
  const [mapping, setMapping] = useState<FieldMappingSpec>({ columns: {}, units: {} });
  const [report, setReport] = useState<TelemetryImportReport | null>(null);
  const [parsing, setParsing] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  // A modal dialog brings Escape, focus containment and an inert page behind it.
  // StrictMode runs this twice; closing in a cleanup instead would fire onClose.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    if (!source) return;
    const currentParseId = ++parseIdRef.current;
    let active = true;
    const isTabular = source.format === "csv" || source.format === "json";

    void (async () => {
      try {
        const nextReport = await parseTelemetryAsync({
          text: source.text,
          format: source.format,
          name: source.name,
          seaState,
          ...(isTabular ? { mapping } : {}),
          ...(source.byteSize !== undefined ? { byteSize: source.byteSize } : {}),
        });
        if (!active || currentParseId !== parseIdRef.current) return;
        setReport(nextReport);
      } catch (error) {
        if (!active || currentParseId !== parseIdRef.current) return;
        if (error instanceof TelemetryWorkerError) {
          setReadError(t(workerErrorKey(error.code)));
        } else {
          const message = error instanceof Error ? error.message : String(error);
          setReadError(t("import.readError", { message }));
        }
        setReport(null);
      } finally {
        if (active && currentParseId === parseIdRef.current) {
          setParsing(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [source, mapping, seaState, t]);

  const dataset = report?.dataset ?? null;

  async function openText(name: string, text: string, format: TelemetryFormat, byteSize?: number) {
    const requestId = ++requestIdRef.current;
    setReadError(null);
    setParsing(true);
    setReport(null);
    try {
      const inspected = await inspectTelemetryAsync({
        text,
        format,
        ...(byteSize !== undefined ? { byteSize } : {}),
      });
      if (requestId !== requestIdRef.current) return;
      if (inspected.tooLarge) {
        setReadError(t("import.fileTooLarge"));
        setSource(null);
        setParsing(false);
        return;
      }
      setSource({
        name,
        text,
        format,
        headers: inspected.headers,
        ...(byteSize !== undefined ? { byteSize } : {}),
      });
      setMapping(inspected.suggestedMapping ?? { columns: {}, units: {} });
    } catch (error) {
      if (requestId !== requestIdRef.current) return;
      if (error instanceof TelemetryWorkerError) {
        setReadError(t(workerErrorKey(error.code)));
      } else {
        const message = error instanceof Error ? error.message : String(error);
        setReadError(t("import.readError", { message }));
      }
      setParsing(false);
    }
  }

  async function openFile(file: File) {
    const requestId = ++requestIdRef.current;
    setReadError(null);
    if (file.size > MAX_TELEMETRY_FILE_BYTES) {
      setReadError(t("import.fileTooLarge"));
      setSource(null);
      setReport(null);
      return;
    }
    setParsing(true);
    try {
      const text = await file.text();
      if (requestId !== requestIdRef.current) return;
      const format = detectTelemetryFormat(file.name, text);
      await openText(file.name, text, format, file.size);
    } catch (error) {
      if (requestId !== requestIdRef.current) return;
      if (error instanceof TelemetryWorkerError) {
        setReadError(t(workerErrorKey(error.code)));
      } else {
        const message = error instanceof Error ? error.message : String(error);
        setReadError(t("import.readError", { message }));
      }
      setParsing(false);
    }
  }

  function openSampleCsv() {
    void openText("sample-voyage.csv", createSampleDirtyCsv(), "csv");
  }

  function openSampleNmea() {
    void openText("sample-coastal.nmea", createSampleNmea(), "nmea");
  }

  function openSampleGpx() {
    void openText("sample-coastal.gpx", createSampleGpx(), "gpx");
  }

  function emptyLabel(field: TelemetryFieldKey): string {
    if (field === "timestampSec") return t("import.unmappedRequired");
    return t(field === "x" || field === "z" ? "import.unmappedPosition" : "import.unmappedDerived");
  }

  const measured = dataset
    ? TELEMETRY_FIELD_KEYS.filter((key) => dataset.fieldProvenance[key] === "measured").length
    : 0;
  const isTabular = source?.format === "csv" || source?.format === "json";

  return (
    <dialog
      ref={dialogRef}
      data-testid="import-modal"
      aria-modal="true"
      aria-labelledby="import-title"
      onClose={onClose}
      {...backdropHandlers}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        const file = event.dataTransfer.files[0];
        if (file) void openFile(file);
      }}
      className="pointer-events-auto m-auto w-[min(60rem,calc(100vw-2rem))] rounded-2xl border border-white/10 bg-slate-950/88 text-slate-100 shadow-2xl backdrop-blur-xl backdrop:bg-slate-950/50"
    >
      <div className="flex max-h-[calc(100dvh-4rem)] flex-col">
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-3">
          <div className="flex items-center gap-2.5">
            <h2 id="import-title" className="text-sm font-semibold">
              {t("import.title")}
            </h2>
            {source && (
              <span className="rounded-md border border-cyan-300/30 bg-cyan-400/10 px-2 py-0.5 font-mono text-[10px] font-medium text-cyan-200 uppercase">
                {t("import.formatDetected", { format: source.format.toUpperCase() })}
              </span>
            )}
          </div>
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
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-white/20 px-4 py-3">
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
                accept=".csv,.tsv,.json,.jsonl,.ndjson,.nmea,.nma,.log,.txt,.gpx"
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
              onClick={openSampleCsv}
              className={SECONDARY_BUTTON}
            >
              {t("import.loadSample")}
            </button>
            <button
              type="button"
              data-testid="btn-load-sample-nmea"
              onClick={openSampleNmea}
              className={SECONDARY_BUTTON}
            >
              {t("import.loadSampleNmea")}
            </button>
            <button
              type="button"
              data-testid="btn-load-sample-gpx"
              onClick={openSampleGpx}
              className={SECONDARY_BUTTON}
            >
              {t("import.loadSampleGpx")}
            </button>
          </div>

          {readError && (
            <div
              role="alert"
              data-testid="import-error"
              className="rounded-lg border border-red-400/40 bg-red-500/15 px-3 py-2 text-xs text-red-100"
            >
              {readError}
            </div>
          )}

          {parsing && (
            <div
              role="status"
              data-testid="import-parsing"
              className="flex items-center gap-2 rounded-lg border border-cyan-300/25 bg-cyan-400/10 px-3 py-2 text-xs text-cyan-100"
            >
              <span
                aria-hidden="true"
                className="size-3 animate-spin rounded-full border-2 border-cyan-300/30 border-t-cyan-300 motion-reduce:animate-none"
              />
              {t("import.parsing")}
            </div>
          )}

          {report && report.issues.length > 0 && <IssueList issues={report.issues} />}

          {source && !isTabular && (
            <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-slate-300">
              {t("import.directFormatNote", { format: source.format.toUpperCase() })}
            </div>
          )}

          {dataset && <Preview dataset={dataset} />}

          {source && isTabular && source.headers.length > 0 && (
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
                        onChange={(event) => {
                          setParsing(true);
                          setMapping({
                            ...mapping,
                            units: { ...mapping.units, [unit]: event.currentTarget.value },
                          });
                        }}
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
                          unitOverride={mapping.columnUnits?.[field]}
                          unitOptions={fieldUnitOptions(field)}
                          onChange={(column) => {
                            setParsing(true);
                            setMapping(mapColumn(mapping, field, column));
                          }}
                          onUnitChange={(unit) => {
                            setParsing(true);
                            setMapping(mapColumnUnit(mapping, field, unit));
                          }}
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
                            onChange={(column) => {
                              setParsing(true);
                              setMapping(mapGeoColumn(mapping, key, column));
                            }}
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
            disabled={dataset === null || parsing}
            onClick={() => {
              if (!dataset) return;
              loadImported(assignUniqueDatasetId(attachDatasetSeaState(dataset, seaState)));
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
