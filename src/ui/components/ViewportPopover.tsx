import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Z_LAYER } from "../layers";

export type PopoverSide = "top" | "bottom" | "left" | "right";
export type PopoverAlign = "start" | "center" | "end";

export interface VirtualRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PopoverPosition {
  readonly left: number;
  readonly top: number;
  readonly side: PopoverSide;
}

export interface ViewportPopoverProps {
  readonly open: boolean;
  readonly anchorRef?: RefObject<Element | null>;
  readonly virtualRect?: VirtualRect | null;
  readonly preferredSide?: PopoverSide;
  readonly preferredAlign?: PopoverAlign;
  readonly offset?: number;
  readonly padding?: number;
  readonly role?: string;
  readonly id?: string;
  readonly className?: string;
  readonly interactive?: boolean;
  readonly onClose?: () => void;
  readonly "data-testid"?: string;
  readonly children: ReactNode;
}

function alignAlongAxis(
  anchorStart: number,
  anchorSize: number,
  popSize: number,
  align: PopoverAlign,
): number {
  switch (align) {
    case "center":
      return anchorStart + (anchorSize - popSize) / 2;
    case "end":
      return anchorStart + anchorSize - popSize;
    default:
      return anchorStart;
  }
}

/**
 * Pure viewport-clamped popover placement calculator.
 * Automatically flips across the primary axis when space is insufficient, then clamps
 * both axes strictly inside `[padding, viewport - size - padding]`.
 */
export function computePopoverPosition(
  anchor: VirtualRect,
  popWidth: number,
  popHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  preferredSide: PopoverSide = "bottom",
  preferredAlign: PopoverAlign = "start",
  offset = 6,
  padding = 8,
): PopoverPosition {
  const safePopW = Number.isFinite(popWidth) ? Math.max(0, popWidth) : 0;
  const safePopH = Number.isFinite(popHeight) ? Math.max(0, popHeight) : 0;
  const safeVpW = Number.isFinite(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const safeVpH = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;

  const spaceAbove = anchor.top - offset - padding;
  const spaceBelow = safeVpH - padding - (anchor.top + anchor.height + offset);
  const spaceLeft = anchor.left - offset - padding;
  const spaceRight = safeVpW - padding - (anchor.left + anchor.width + offset);

  let side: PopoverSide = preferredSide;
  if (preferredSide === "bottom" && spaceBelow < safePopH && spaceAbove > spaceBelow) {
    side = "top";
  } else if (preferredSide === "top" && spaceAbove < safePopH && spaceBelow > spaceAbove) {
    side = "bottom";
  } else if (preferredSide === "right" && spaceRight < safePopW && spaceLeft > spaceRight) {
    side = "left";
  } else if (preferredSide === "left" && spaceLeft < safePopW && spaceRight > spaceLeft) {
    side = "right";
  }

  let rawLeft: number;
  let rawTop: number;
  switch (side) {
    case "top":
      rawTop = anchor.top - safePopH - offset;
      rawLeft = alignAlongAxis(anchor.left, anchor.width, safePopW, preferredAlign);
      break;
    case "bottom":
      rawTop = anchor.top + anchor.height + offset;
      rawLeft = alignAlongAxis(anchor.left, anchor.width, safePopW, preferredAlign);
      break;
    case "left":
      rawLeft = anchor.left - safePopW - offset;
      rawTop = alignAlongAxis(anchor.top, anchor.height, safePopH, preferredAlign);
      break;
    case "right":
      rawLeft = anchor.left + anchor.width + offset;
      rawTop = alignAlongAxis(anchor.top, anchor.height, safePopH, preferredAlign);
      break;
  }

  const maxLeft = Math.max(padding, safeVpW - safePopW - padding);
  const maxTop = Math.max(padding, safeVpH - safePopH - padding);
  const left = Math.min(Math.max(rawLeft, padding), maxLeft);
  const top = Math.min(Math.max(rawTop, padding), maxTop);

  return { left, top, side };
}

function readAnchorRect(
  anchorRef?: RefObject<Element | null>,
  virtualRect?: VirtualRect | null,
): VirtualRect | null {
  if (virtualRect) return virtualRect;
  const el = anchorRef?.current;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/**
 * Viewport-aware Portal popover mounted directly into `document.body` at `z-50`.
 * Immune to ancestor `overflow-hidden`, `overflow-y-auto`, `backdrop-filter`, and CSS transforms.
 */
export function ViewportPopover({
  open,
  anchorRef,
  virtualRect,
  preferredSide = "bottom",
  preferredAlign = "start",
  offset = 6,
  padding = 8,
  role,
  id,
  className = "",
  interactive = true,
  onClose,
  "data-testid": testId,
  children,
}: ViewportPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<PopoverPosition>({
    left: padding,
    top: padding,
    side: preferredSide,
  });

  const virtualLeft = virtualRect?.left;
  const virtualTop = virtualRect?.top;
  const virtualWidth = virtualRect?.width;
  const virtualHeight = virtualRect?.height;

  const updatePosition = useCallback(() => {
    if (typeof window === "undefined") return;
    const resolvedVirtual =
      virtualLeft !== undefined &&
      virtualTop !== undefined &&
      virtualWidth !== undefined &&
      virtualHeight !== undefined
        ? { left: virtualLeft, top: virtualTop, width: virtualWidth, height: virtualHeight }
        : null;
    const anchor = readAnchorRect(anchorRef, resolvedVirtual);
    if (!anchor) return;
    const popRect = popoverRef.current?.getBoundingClientRect();
    const next = computePopoverPosition(
      anchor,
      popRect?.width ?? 0,
      popRect?.height ?? 0,
      window.innerWidth,
      window.innerHeight,
      preferredSide,
      preferredAlign,
      offset,
      padding,
    );
    setPosition((prev) =>
      prev.left === next.left && prev.top === next.top && prev.side === next.side ? prev : next,
    );
  }, [
    anchorRef,
    virtualLeft,
    virtualTop,
    virtualWidth,
    virtualHeight,
    preferredSide,
    preferredAlign,
    offset,
    padding,
  ]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;
    const handleReposition = () => updatePosition();
    window.addEventListener("scroll", handleReposition, true);
    window.addEventListener("resize", handleReposition);

    const node = popoverRef.current;
    let observer: ResizeObserver | null = null;
    if (node && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(handleReposition);
      observer.observe(node);
    }

    return () => {
      window.removeEventListener("scroll", handleReposition, true);
      window.removeEventListener("resize", handleReposition);
      observer?.disconnect();
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open || !onClose || typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (document.querySelector("dialog[open]") !== null) return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={popoverRef}
      id={id}
      role={role}
      data-testid={testId}
      data-viewport-popover-open={onClose ? "true" : undefined}
      data-popover-side={position.side}
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      className={`fixed ${Z_LAYER.PORTAL_POPOVER} ${interactive ? "pointer-events-auto" : "pointer-events-none"} ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
}
