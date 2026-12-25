import { useTranslation } from "react-i18next";
import type { TelemetryFieldKey } from "@/contracts";
import { useAppStore } from "@/store";
import { FOCUS_RING } from "./controls";

export type DerivedBadgeProps =
  | { readonly field: TelemetryFieldKey }
  | {
      readonly id: string;
      readonly fields: readonly TelemetryFieldKey[];
      readonly formula: string;
    };

/** Tells inferred replay readings from sensor data. Simulated ones are neither, so go unmarked. */
export function DerivedBadge(props: DerivedBadgeProps) {
  const { t } = useTranslation();
  const derived = useAppStore(({ mode, activeDataset }) => {
    if (mode !== "replay" || activeDataset === null) return false;
    if ("field" in props) return activeDataset.fieldProvenance[props.field] === "derived";
    return props.fields.some((key) => activeDataset.fieldProvenance[key] === "derived");
  });
  if (!derived) return null;
  const id = "field" in props ? props.field : props.id;
  const formula = "field" in props ? t(`derivedFormula.${props.field}`) : props.formula;
  const hint = t("hud.derivedHint", { formula });
  return (
    <span
      role="note"
      tabIndex={0}
      data-testid={`badge-derived-${id}`}
      title={hint}
      aria-label={hint}
      className={`cursor-help rounded-xs font-sans text-[10px] leading-none font-normal whitespace-nowrap text-slate-400 underline decoration-slate-500 decoration-dotted underline-offset-2 ${FOCUS_RING}`}
    >
      {t("hud.derived")}
    </span>
  );
}
