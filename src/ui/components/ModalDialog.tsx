import { useEffect, useRef, type DragEventHandler, type ReactNode } from "react";
import { Z_LAYER, useSafeDialogBackdrop } from "../layers";
import { FOCUS_RING } from "./controls";

export interface ModalDialogProps {
  readonly open?: boolean;
  readonly onClose: () => void;
  readonly testId: string;
  readonly titleId: string;
  readonly title?: ReactNode;
  readonly titleSlot?: ReactNode;
  readonly closeTestId: string;
  readonly closeLabel: string;
  readonly maxWidthClass?: string;
  readonly bodyClassName?: string;
  readonly footer?: ReactNode;
  readonly onDragOver?: DragEventHandler<HTMLDialogElement>;
  readonly onDrop?: DragEventHandler<HTMLDialogElement>;
  readonly children: ReactNode;
}

/**
 * Unified top-layer `<dialog>` shell shared by all workbench modals.
 * Enforces drag-safe backdrop dismissal, `.glass-surface-3`, `Z_LAYER.MODAL`,
 * consistent close button focus ring, and bounded viewport height.
 */
export function ModalDialog({
  open = true,
  onClose,
  testId,
  titleId,
  title,
  titleSlot,
  closeTestId,
  closeLabel,
  maxWidthClass = "w-[min(36rem,calc(100vw-2rem))]",
  bodyClassName = "min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4",
  footer,
  onDragOver,
  onDrop,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backdropHandlers = useSafeDialogBackdrop(onClose);

  // StrictMode runs effects twice; showModal() is guarded by `!dialog.open`
  // and cleanup intentionally does not call close() so onClose is not spuriously fired.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      data-testid={testId}
      aria-modal="true"
      aria-labelledby={titleId}
      onClose={onClose}
      onDragOver={onDragOver}
      onDrop={onDrop}
      {...backdropHandlers}
      className={`glass-surface-3 ${Z_LAYER.MODAL} pointer-events-auto m-auto ${maxWidthClass} rounded-2xl text-slate-100 backdrop:bg-slate-950/55`}
    >
      <div className="flex max-h-[calc(100dvh-4rem)] flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-3">
          {titleSlot ?? (
            <h2 id={titleId} className="text-sm font-semibold text-slate-50">
              {title}
            </h2>
          )}
          <button
            type="button"
            data-testid={closeTestId}
            aria-label={closeLabel}
            onClick={onClose}
            className={`grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-slate-300 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
          >
            <svg viewBox="0 0 16 16" className="size-4 stroke-current" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className={bodyClassName}>{children}</div>

        {footer !== undefined && (
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-5 py-3">
            {footer}
          </footer>
        )}
      </div>
    </dialog>
  );
}
