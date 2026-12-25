import { useTranslation } from "react-i18next";
import type { TelemetryImportIssue } from "@/adapters";
import { normalizeLocale, type TelemetryDataset, type TelemetryFieldKey } from "@/contracts";
import { useAppStore } from "@/store";
import {
  formatBearing,
  formatClock,
  formatSignedDeg,
  formatSpeed,
  speedUnitLabel,
} from "../../format";
import { SHARED_UNIT_LABELS } from "../../i18n/sharedLabels";

const PREVIEW_ROWS = 5;

export function IssueList({ issues }: { issues: readonly TelemetryImportIssue[] }) {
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

export function ImportPreview({
  dataset: { frames, fieldProvenance },
}: {
  dataset: TelemetryDataset;
}) {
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
