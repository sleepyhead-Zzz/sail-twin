import { useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ViewportPopover, type PopoverSide } from "./ViewportPopover";
import { FOCUS_RING } from "./controls";

export type GlossaryTermId =
  | "sog"
  | "vmg"
  | "polar"
  | "wind"
  | "heel"
  | "noGo"
  | "laylines"
  | "reef"
  | "autopilot";

/**
 * Plain-language maritime glossary trigger ("What it is + How to read it").
 * Renders its popover in a viewport-clamped document.body portal so scrollable or
 * blurred ancestors never clip it. Accessible via hover, focus, click/tap, and Escape.
 */
export function GlossaryTerm({
  term,
  children,
  align = "left",
  preferredSide = "bottom",
  className = "",
}: {
  term: GlossaryTermId;
  children?: ReactNode;
  align?: "left" | "right";
  preferredSide?: PopoverSide;
  className?: string;
}) {
  const { t } = useTranslation();
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  const title = t(`glossary.${term}.title`);
  const what = t(`glossary.${term}.what`);
  const how = t(`glossary.${term}.how`);

  return (
    <span className={`relative inline-flex items-center ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        data-testid={`glossary-trigger-${term}`}
        aria-expanded={open}
        aria-describedby={open ? popoverId : undefined}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((cur) => !cur);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setOpen(false);
            event.currentTarget.blur();
          }
        }}
        className={`inline-flex cursor-help items-center gap-1 rounded-xs border-0 bg-transparent p-0 text-left text-inherit decoration-slate-500/70 decoration-dotted underline-offset-2 transition-colors hover:text-cyan-200 hover:underline focus-visible:text-cyan-200 ${FOCUS_RING}`}
      >
        <span>{children ?? title}</span>
        <span
          aria-hidden="true"
          className="inline-grid size-3.5 shrink-0 place-items-center rounded-full border border-white/15 bg-white/5 font-mono text-[9px] leading-none text-slate-400"
        >
          ?
        </span>
      </button>

      <ViewportPopover
        open={open}
        anchorRef={triggerRef}
        preferredSide={preferredSide}
        preferredAlign={align === "right" ? "end" : "start"}
        offset={6}
        padding={8}
        id={popoverId}
        role="tooltip"
        data-testid={`glossary-popover-${term}`}
        onClose={() => setOpen(false)}
        className="glass-surface-3 w-60 rounded-xl px-3 py-2.5 text-left font-sans text-[11px] leading-relaxed font-normal whitespace-normal text-slate-100"
      >
        <span className="block text-xs font-semibold text-cyan-200">{title}</span>
        <span className="mt-1 block text-slate-200">
          <span className="font-medium text-slate-400">
            {t("glossary.whatLabel")}
            {t("common.colon")}
          </span>
          {what}
        </span>
        <span className="mt-1 block text-emerald-200/95">
          <span className="font-medium text-emerald-300/80">
            {t("glossary.howLabel")}
            {t("common.colon")}
          </span>
          {how}
        </span>
      </ViewportPopover>
    </span>
  );
}
