import type { ReactNode } from "react";
import { TactileHelmBar } from "./TactileHelmBar";
import { ViewportControls } from "./controls";

export interface BottomDockShellProps {
  readonly ariaLabel: string;
  readonly testId: string;
  readonly simPanelOpen: boolean;
  readonly onToggleSimPanel: () => void;
  readonly statusSlot: ReactNode;
}

/** Shared bottom helm dock container used by Simulation (`RecordBar`) and Training (`TrainingBottomBar`). */
export function BottomDockShell({
  ariaLabel,
  testId,
  simPanelOpen,
  onToggleSimPanel,
  statusSlot,
}: BottomDockShellProps) {
  return (
    <div
      role="region"
      aria-label={ariaLabel}
      data-testid={testId}
      className="glass-surface-2 pointer-events-auto w-full max-w-4xl space-y-2 rounded-2xl px-2.5 py-2 text-slate-100 sm:px-3.5 sm:py-2.5"
    >
      <TactileHelmBar simPanelOpen={simPanelOpen} onToggleSimPanel={onToggleSimPanel} />
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-white/10 pt-2 sm:gap-x-3">
        {statusSlot}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:gap-2">
          <ViewportControls />
        </div>
      </div>
    </div>
  );
}
