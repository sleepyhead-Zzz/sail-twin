import { useTranslation } from "react-i18next";
import type { FieldMappingSpec, FieldUnitOverride, TelemetryFieldKey } from "@/contracts";
import { FOCUS_RING } from "../controls";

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

const SELECT = `h-8 w-full min-w-0 cursor-pointer rounded-lg border border-white/10 bg-slate-900 px-2 text-xs ${FOCUS_RING}`;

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

export function MappingStep({
  headers,
  mapping,
  onChangeMapping,
}: {
  headers: readonly string[];
  mapping: FieldMappingSpec;
  onChangeMapping: (next: FieldMappingSpec) => void;
}) {
  const { t } = useTranslation();

  function emptyLabel(field: TelemetryFieldKey): string {
    if (field === "timestampSec") return t("import.unmappedRequired");
    return t(field === "x" || field === "z" ? "import.unmappedPosition" : "import.unmappedDerived");
  }

  return (
    <>
      <fieldset>
        <legend className="mb-2 text-xs font-medium text-slate-400">{t("import.units")}</legend>
        <div className="grid grid-cols-3 gap-3">
          {UNIT_PICKERS.map(({ unit, label, options }) => (
            <label key={unit} className="space-y-1 text-xs text-slate-300">
              <span>{t(label)}</span>
              <select
                data-testid={`unit-${unit}`}
                value={mapping.units[unit]}
                onChange={(event) =>
                  onChangeMapping({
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
                  headers={headers}
                  value={mapping.columns[field]}
                  unitOverride={mapping.columnUnits?.[field]}
                  unitOptions={fieldUnitOptions(field)}
                  onChange={(column) => onChangeMapping(mapColumn(mapping, field, column))}
                  onUnitChange={(unit) => onChangeMapping(mapColumnUnit(mapping, field, unit))}
                />
              ))}
              {title === "import.groupTime" &&
                GEO_COLUMNS.map(({ key, label }) => (
                  <ColumnSelect
                    key={key}
                    id={key}
                    label={t(label)}
                    emptyLabel={t("import.unmappedPosition")}
                    headers={headers}
                    value={mapping[key]}
                    onChange={(column) => onChangeMapping(mapGeoColumn(mapping, key, column))}
                  />
                ))}
            </div>
          </fieldset>
        ))}
      </div>
    </>
  );
}
