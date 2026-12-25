import { useEffect } from "react";
import { useAppStore } from "@/store";

export const BOOT_COVER_ID = "boot-cover";
/** On a slow connection the workbench is usable long before the boat has arrived. */
export const BOOT_COVER_LIMIT_MS = 8000;
/** Matches the fade in index.html. */
export const BOOT_COVER_FADE_MS = 700;

/**
 * Lifts the static cover of index.html off the first finished picture of the scene.
 * Two animation frames let that picture reach the screen, shader compilation included.
 */
export function useBootCover(): void {
  const sceneReady = useAppStore((state) => state.sceneReady);

  useEffect(() => {
    const cover = document.getElementById(BOOT_COVER_ID);
    if (!cover) return;
    let frame = 0;
    const lift = () => {
      cover.dataset.lifted = "true";
      // Outlives the effect on purpose: once lifted, the cover never comes back.
      setTimeout(() => cover.remove(), BOOT_COVER_FADE_MS);
    };
    if (sceneReady) {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(lift);
      });
      return () => cancelAnimationFrame(frame);
    }
    const limit = setTimeout(lift, BOOT_COVER_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [sceneReady]);
}
