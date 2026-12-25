import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TelemetryFieldKey } from "@/contracts";
import { useAppStore } from "@/store";
import { ViewportPopover } from "./ViewportPopover";
import { FOCUS_RING } from "./controls";

export type DerivedBadgeProps =
  | { readonly field: TelemetryFieldKey }
  | {
      readonly id: string;
      readonly fields: readonly TelemetryFieldKey[];
      readonly formula: string;
    };

/**
 * Tells inferred replay readings from sensor data. Simulated ones are neither, so go unmarked.
 * Keyboard-focusable and touch-toggleable with a viewport-clamped Portal provenance popover.
 */
export function DerivedBadge(props: DerivedBadgeProps) {
  const { t } = useTranslation();
  const tooltipId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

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
    <span className="relative inline-flex items-center">
      <button
        ref={triggerRef}
        type="button"
        data-testid={`badge-derived-${id}`}
        aria-label={hint}
        aria-expanded={open}
        aria-describedby={open ? tooltipId : undefined}
        title={hint}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onClick={() => setOpen((cur) => !cur)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setOpen(false);
            event.currentTarget.blur();
          }
        }}
        className={`cursor-help rounded-xs border-0 bg-transparent p-0 font-sans text-[10px] leading-none font-normal whitespace-nowrap text-slate-400 underline decoration-slate-500 decoration-dotted underline-offset-2 transition-colors hover:text-cyan-200 focus-visible:text-cyan-200 ${FOCUS_RING}`}
      >
        {t("hud.derived")}
      </button>

      <ViewportPopover
        open={open}
        anchorRef={triggerRef}
        preferredSide="top"
        preferredAlign="start"
        offset={6}
        padding={8}
        id={tooltipId}
        role="tooltip"
        data-testid={`tooltip-derived-${id}`}
        onClose={() => setOpen(false)}
        className="w-52 rounded-lg border border-cyan-300/30 bg-slate-950/95 px-2.5 py-1.5 text-left font-sans text-[11px] leading-snug font-normal whitespace-normal text-slate-100 shadow-xl backdrop-blur-md"
      >
        {hint}
      </ViewportPopover>
    </span>
  );
}
