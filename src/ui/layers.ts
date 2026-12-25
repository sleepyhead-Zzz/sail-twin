import { useCallback, useRef, type MouseEvent, type PointerEvent } from "react";

/**
 * Single source of truth for UI stacking order inside HudRoot and document.body portals.
 * Browser Top Layer (`dialog.showModal()`) sits above all z-index layers.
 * Fatal Scene overlays (`SceneUnavailable`, `WebGLContextRecoveryOverlay`) sit at `z-40`
 * in the root stacking context above `HudRoot` (`z-10`).
 */
export const Z_LAYER = {
  STAGE: "z-10",
  BOTTOM_DOCK: "z-20",
  FLOATING_ALERT: "z-25",
  HEADER: "z-30",
  HEADER_MENU: "z-40",
  PORTAL_POPOVER: "z-50",
  MODAL: "z-50",
} as const;

export type ZLayerKey = keyof typeof Z_LAYER;

export interface SafeDialogBackdropHandlers {
  readonly onPointerDown: (event: PointerEvent<HTMLDialogElement>) => void;
  readonly onClick: (event: MouseEvent<HTMLDialogElement>) => void;
}

/**
 * Guards `<dialog>` backdrop dismissal so closing only fires when BOTH `pointerdown`
 * and `click` occur directly on the `<dialog>` backdrop element (`e.currentTarget`).
 * Dragging a slider or selecting text inside a modal and releasing outside never closes it.
 */
export function useSafeDialogBackdrop(onClose: () => void): SafeDialogBackdropHandlers {
  const startedOnBackdropRef = useRef(false);

  const onPointerDown = useCallback((event: PointerEvent<HTMLDialogElement>) => {
    startedOnBackdropRef.current = event.target === event.currentTarget;
  }, []);

  const onClick = useCallback(
    (event: MouseEvent<HTMLDialogElement>) => {
      const startedOnBackdrop = startedOnBackdropRef.current;
      startedOnBackdropRef.current = false;
      if (startedOnBackdrop && event.target === event.currentTarget) {
        onClose();
      }
    },
    [onClose],
  );

  return { onPointerDown, onClick };
}
