import { useEffect, useRef, useState } from "react";

export type ViewportTier = "mobile" | "tablet" | "desktop";

export const MOBILE_MAX_WIDTH_PX = 767;
export const TABLET_MAX_WIDTH_PX = 1023;

const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_MAX_WIDTH_PX}px)`;
const TABLET_MEDIA_QUERY = `(max-width: ${TABLET_MAX_WIDTH_PX}px)`;
const COARSE_POINTER_QUERY = "(pointer: coarse)";

/** Classifies a CSS viewport width into responsive layout tiers. */
export function classifyViewportWidth(widthPx: number): ViewportTier {
  if (!Number.isFinite(widthPx)) return "desktop";
  if (widthPx < MOBILE_MAX_WIDTH_PX + 1) return "mobile";
  if (widthPx < TABLET_MAX_WIDTH_PX + 1) return "tablet";
  return "desktop";
}

function safeMatchMedia(query: string): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  try {
    return window.matchMedia(query) ?? null;
  } catch {
    return null;
  }
}

function readViewportTier(): ViewportTier {
  const mobileMql = safeMatchMedia(MOBILE_MEDIA_QUERY);
  const tabletMql = safeMatchMedia(TABLET_MEDIA_QUERY);
  if (mobileMql === null && tabletMql === null) return "desktop";
  if (mobileMql?.matches) return "mobile";
  if (tabletMql?.matches) return "tablet";
  return "desktop";
}

function readCoarsePointer(): boolean {
  return safeMatchMedia(COARSE_POINTER_QUERY)?.matches ?? false;
}

function subscribeMediaQuery(mql: MediaQueryList | null, handler: () => void): () => void {
  if (mql === null) return () => {};
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }
  return () => {};
}

/** Tracks mobile (< 768px), tablet (768–1023px), and desktop (>= 1024px) via matchMedia. */
export function useViewportTier(
  onTierChange?: (next: ViewportTier, prev: ViewportTier) => void,
): ViewportTier {
  const [tier, setTier] = useState<ViewportTier>(readViewportTier);
  const tierRef = useRef<ViewportTier>(tier);
  const onTierChangeRef = useRef(onTierChange);

  useEffect(() => {
    onTierChangeRef.current = onTierChange;
  }, [onTierChange]);

  useEffect(() => {
    const mobileMql = safeMatchMedia(MOBILE_MEDIA_QUERY);
    const tabletMql = safeMatchMedia(TABLET_MEDIA_QUERY);
    const handleChange = () => {
      const next = readViewportTier();
      const prev = tierRef.current;
      if (next === prev) return;
      tierRef.current = next;
      setTier(next);
      onTierChangeRef.current?.(next, prev);
    };
    const unsubMobile = subscribeMediaQuery(mobileMql, handleChange);
    const unsubTablet = subscribeMediaQuery(tabletMql, handleChange);
    window.addEventListener("resize", handleChange);
    return () => {
      unsubMobile();
      unsubTablet();
      window.removeEventListener("resize", handleChange);
    };
  }, []);

  return tier;
}

/** Tracks whether the primary pointer is coarse (touchscreen). Defaults to false when absent. */
export function useIsCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState<boolean>(readCoarsePointer);

  useEffect(() => {
    const mql = safeMatchMedia(COARSE_POINTER_QUERY);
    const update = () => setCoarse(readCoarsePointer());
    update();
    return subscribeMediaQuery(mql, update);
  }, []);

  return coarse;
}
