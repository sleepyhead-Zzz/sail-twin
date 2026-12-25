import { useEffect, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { useAppStore } from "@/store";
import {
  MOBILE_START_STEP,
  QUALITY_LADDER,
  advanceGovernor,
  createGovernor,
} from "./adaptiveQuality";

const WINDOW_MS = 1000;
/** Loading, decoding and shader compilation are over by then. */
const SETTLE_MS = 5000;
/** A background tab or a debugger pause, not a frame. */
const STALL_SEC = 0.5;
const MIN_FRAMES = 4;

function isHandheld(): boolean {
  return (
    window.matchMedia("(pointer: coarse)").matches &&
    Math.min(window.screen.width, window.screen.height) < 900
  );
}

/**
 * Lowers rendering load on handhelds and on machines that cannot keep up, and raises it again when
 * there is room. A quality picked by hand in the settings is never touched.
 */
export function QualityGovernor() {
  const locked = useAppStore((state) => state.graphicsQualityLocked);
  const sceneReady = useAppStore((state) => state.sceneReady);
  const frames = useRef({ count: 0, elapsedSec: 0 });

  useFrame((_, delta) => {
    if (delta > STALL_SEC) return;
    frames.current.count++;
    frames.current.elapsedSec += delta;
  });

  useEffect(() => {
    if (locked) return;
    const governor = createGovernor(isHandheld() ? MOBILE_START_STEP : 0);
    const apply = () => useAppStore.getState().adaptGraphics(QUALITY_LADDER[governor.step]!);
    apply();
    if (!sceneReady) return;
    const startedAt = performance.now();
    const timer = setInterval(() => {
      const { count, elapsedSec } = frames.current;
      frames.current.count = 0;
      frames.current.elapsedSec = 0;
      if (document.hidden || performance.now() - startedAt < SETTLE_MS || count < MIN_FRAMES)
        return;
      if (advanceGovernor(governor, (elapsedSec / count) * 1000)) apply();
    }, WINDOW_MS);
    return () => clearInterval(timer);
  }, [locked, sceneReady]);

  return null;
}
