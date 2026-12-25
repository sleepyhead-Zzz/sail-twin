import { useTranslation } from "react-i18next";
import type { TelemetryFieldKey } from "@/contracts";
import { useAppStore } from "@/store";

/** Tells inferred replay readings from sensor data. Simulated ones are neither, so go unmarked. */
export function DerivedBadge({ field }: { field: TelemetryFieldKey }) {
  const { t } = useTranslation();
  const derived = useAppStore(
    ({ mode, activeDataset }) =>
      mode === "replay" && activeDataset?.fieldProvenance[field] === "derived",
  );
  if (!derived) return null;
  const hint = t("hud.derivedHint", { formula: t(`derivedFormula.${field}`) });
  return (
    <span
      role="note"
      data-testid={`badge-derived-${field}`}
      title={hint}
      aria-label={hint}
      className="cursor-help font-sans text-[10px] leading-none font-normal whitespace-nowrap text-slate-400 underline decoration-slate-500 decoration-dotted underline-offset-2"
    >
      {t("hud.derived")}
    </span>
  );
}
