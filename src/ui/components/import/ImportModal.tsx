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
  type TelemetryImportReport,
  type TelemetryWorkerErrorCode,
} from "@/adapters";
import { TELEMETRY_FIELD_KEYS, type FieldMappingSpec, type TelemetryFormat } from "@/contracts";
import { useAppStore } from "@/store";
import { assignUniqueDatasetId, attachDatasetSeaState, loadImported } from "../../recording";
import { ModalDialog } from "../ModalDialog";
import { FOCUS_RING } from "../controls";
import { ImportPreview, IssueList } from "./ImportPreview";
import { MappingStep } from "./MappingStep";

interface Source {
  readonly name: string;
  readonly text: string;
  readonly format: TelemetryFormat;
  readonly headers: readonly string[];
  readonly byteSize?: number;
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

const SECONDARY_BUTTON = `h-8 cursor-pointer rounded-lg bg-white/10 px-3 text-xs font-medium whitespace-nowrap text-slate-100 transition-colors hover:bg-white/15 ${FOCUS_RING}`;

export function ImportModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  /** The newest open request, so a slower file read cannot replace a later choice. */
  const requestIdRef = useRef(0);
  const parseIdRef = useRef(0);
  const seaState = useAppStore((state) => state.seaState);
  const [source, setSource] = useState<Source | null>(null);
  const [mapping, setMapping] = useState<FieldMappingSpec>({ columns: {}, units: {} });
  const [report, setReport] = useState<TelemetryImportReport | null>(null);
  const [parsing, setParsing] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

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

  const measured = dataset
    ? TELEMETRY_FIELD_KEYS.filter((key) => dataset.fieldProvenance[key] === "measured").length
    : 0;
  const isTabular = source?.format === "csv" || source?.format === "json";

  return (
    <ModalDialog
      onClose={onClose}
      testId="import-modal"
      titleId="import-title"
      closeTestId="btn-import-close"
      closeLabel={t("import.close")}
      maxWidthClass="w-[min(60rem,calc(100vw-2rem))]"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        const file = event.dataTransfer.files[0];
        if (file) void openFile(file);
      }}
      titleSlot={
        <div className="flex items-center gap-2.5">
          <h2 id="import-title" className="text-sm font-semibold text-slate-50">
            {t("import.title")}
          </h2>
          {source && (
            <span className="rounded-md border border-cyan-300/30 bg-cyan-400/10 px-2 py-0.5 font-mono text-[10px] font-medium text-cyan-200 uppercase">
              {t("import.formatDetected", { format: source.format.toUpperCase() })}
            </span>
          )}
        </div>
      }
      footer={
        <>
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
        </>
      }
    >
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
              event.currentTarget.value = "";
            }}
          />
        </label>
        <button
          type="button"
          data-testid="btn-load-sample"
          onClick={() => void openText("sample-voyage.csv", createSampleDirtyCsv(), "csv")}
          className={SECONDARY_BUTTON}
        >
          {t("import.loadSample")}
        </button>
        <button
          type="button"
          data-testid="btn-load-sample-nmea"
          onClick={() => void openText("sample-coastal.nmea", createSampleNmea(), "nmea")}
          className={SECONDARY_BUTTON}
        >
          {t("import.loadSampleNmea")}
        </button>
        <button
          type="button"
          data-testid="btn-load-sample-gpx"
          onClick={() => void openText("sample-coastal.gpx", createSampleGpx(), "gpx")}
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

      {dataset && <ImportPreview dataset={dataset} />}

      {source && isTabular && source.headers.length > 0 && (
        <MappingStep
          headers={source.headers}
          mapping={mapping}
          onChangeMapping={(next) => {
            setParsing(true);
            setMapping(next);
          }}
        />
      )}
    </ModalDialog>
  );
}
