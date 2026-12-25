import { Component, Suspense, useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FOCUS_RING } from "../components/controls";
import { i18next } from "../i18n";

export interface LazyChunkBoundaryProps {
  readonly resetKey?: string | number | boolean | undefined;
  readonly onError?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly children: ReactNode;
}

interface LazyChunkBoundaryState {
  readonly failed: boolean;
  readonly lastResetKey: string | number | boolean | undefined;
}

function ChunkErrorPill({
  label,
  retryLabel,
  closeLabel,
  onRetry,
  onDismiss,
  floating = false,
}: {
  label: string;
  retryLabel: string;
  closeLabel?: string;
  onRetry?: (() => void) | undefined;
  onDismiss?: () => void;
  floating?: boolean;
}) {
  return (
    <div
      role="alert"
      data-testid="lazy-chunk-error"
      className={`glass-surface-2 pointer-events-auto inline-flex items-center gap-2 rounded-xl border-amber-400/40 px-3 py-1.5 text-xs text-amber-100 ${
        floating ? "fixed bottom-4 left-1/2 z-50 -translate-x-1/2" : ""
      }`}
    >
      <span>{label}</span>
      {onRetry && (
        <button
          type="button"
          data-testid="btn-lazy-chunk-retry"
          onClick={onRetry}
          className={`h-6 cursor-pointer rounded-md border border-amber-300/35 bg-amber-400/15 px-2 text-[11px] font-medium text-amber-50 transition-colors hover:bg-amber-400/25 ${FOCUS_RING}`}
        >
          {retryLabel}
        </button>
      )}
      {onDismiss && closeLabel && (
        <button
          type="button"
          aria-label={closeLabel}
          onClick={onDismiss}
          className={`grid size-5 cursor-pointer place-items-center rounded text-amber-200/80 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
        >
          ×
        </button>
      )}
    </div>
  );
}

/**
 * Isolates dynamic UI chunk load failures so a broken modal/drawer never unmounts HudRoot/App.
 * Renders a lightweight error + retry pill instead of silently disappearing, while still calling
 * `onError` so modal flags reset immediately and hotkeys never deadlock.
 */
export class LazyChunkBoundary extends Component<LazyChunkBoundaryProps, LazyChunkBoundaryState> {
  override state: LazyChunkBoundaryState = {
    failed: false,
    lastResetKey: this.props.resetKey,
  };

  static getDerivedStateFromError(): Partial<LazyChunkBoundaryState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: LazyChunkBoundaryProps,
    state: LazyChunkBoundaryState,
  ): Partial<LazyChunkBoundaryState> | null {
    if (props.resetKey === state.lastResetKey) return null;
    if (state.failed && Boolean(props.resetKey)) {
      return { failed: false, lastResetKey: props.resetKey };
    }
    return { lastResetKey: props.resetKey };
  }

  override componentDidCatch(error: Error) {
    console.error("Lazy UI chunk failed to load", error);
    this.props.onError?.();
  }

  private handleRetry = () => {
    this.setState({ failed: false });
    this.props.onRetry?.();
  };

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <ChunkErrorPill
        label={i18next.t("common.chunkLoadFailed")}
        retryLabel={i18next.t("common.retry")}
        onRetry={this.handleRetry}
      />
    );
  }
}

/** Independent ErrorBoundary + Suspense slot that surfaces a dismissible error + retry pill on chunk failure. */
export function LazySlot({
  active,
  resetKey,
  onError,
  onRetry,
  children,
}: {
  readonly active: boolean;
  readonly resetKey?: string | number | boolean;
  readonly onError?: () => void;
  readonly onRetry?: () => void;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const [slotFailed, setSlotFailed] = useState(false);
  const [prevActive, setPrevActive] = useState(active);
  const [prevResetKey, setPrevResetKey] = useState(resetKey);

  if (active !== prevActive || resetKey !== prevResetKey) {
    const activated = !prevActive && active;
    const resetTriggered = resetKey !== prevResetKey && Boolean(resetKey);
    setPrevActive(active);
    setPrevResetKey(resetKey);
    if (slotFailed && (activated || resetTriggered)) {
      setSlotFailed(false);
    }
  }

  const handleBoundaryError = useCallback(() => {
    setSlotFailed(true);
    onError?.();
  }, [onError]);

  const handleRetry = useCallback(() => {
    setSlotFailed(false);
    onRetry?.();
  }, [onRetry]);

  if (!active) {
    if (!slotFailed) return null;
    return (
      <ChunkErrorPill
        floating
        label={t("common.chunkLoadFailed")}
        retryLabel={t("common.retry")}
        closeLabel={t("live.close")}
        onRetry={onRetry ? handleRetry : undefined}
        onDismiss={() => setSlotFailed(false)}
      />
    );
  }

  return (
    <LazyChunkBoundary resetKey={resetKey} onError={handleBoundaryError} onRetry={handleRetry}>
      <Suspense fallback={null}>{children}</Suspense>
    </LazyChunkBoundary>
  );
}
