import type { GraphicsQuality } from "@/contracts";

export interface QualityStep {
  readonly quality: GraphicsQuality;
  /** Multiplies the device pixel ratio of the tier. */
  readonly renderScale: number;
}

/** Each step sheds load the eye notices least: a little sharpness first, then effects. */
export const QUALITY_LADDER: readonly QualityStep[] = [
  { quality: "high", renderScale: 1 },
  { quality: "high", renderScale: 0.82 },
  { quality: "medium", renderScale: 1 },
  { quality: "medium", renderScale: 0.8 },
  { quality: "low", renderScale: 1 },
];

/** Phones and tablets start one tier down; everything else starts at full quality. */
export const MOBILE_START_STEP = 2;

const STRUGGLING_FRAME_MS = 34;
const COMFORTABLE_FRAME_MS = 18.5;
/** Slow one-second windows in a row before a step down: a real shortfall, not a loading hitch. */
const STEP_DOWN_AFTER = 4;
const STEP_UP_AFTER = 30;
/** A step up that fails this soon marks the ceiling, which is then never tried again. */
const RELAPSE_WINDOWS = 20;

export interface GovernorState {
  step: number;
  /** Best step this device has shown it can hold. */
  ceiling: number;
  slowWindows: number;
  fastWindows: number;
  windowsSinceStepUp: number;
}

export function createGovernor(step: number): GovernorState {
  return {
    step,
    ceiling: step,
    slowWindows: 0,
    fastWindows: 0,
    windowsSinceStepUp: Number.POSITIVE_INFINITY,
  };
}

/** Feeds one window's mean frame time in, in place. Returns true when the step has changed. */
export function advanceGovernor(state: GovernorState, meanFrameMs: number): boolean {
  state.windowsSinceStepUp++;
  state.slowWindows = meanFrameMs > STRUGGLING_FRAME_MS ? state.slowWindows + 1 : 0;
  state.fastWindows = meanFrameMs < COMFORTABLE_FRAME_MS ? state.fastWindows + 1 : 0;
  if (state.slowWindows >= STEP_DOWN_AFTER && state.step < QUALITY_LADDER.length - 1) {
    if (state.windowsSinceStepUp <= RELAPSE_WINDOWS) state.ceiling = state.step + 1;
    state.step++;
    state.slowWindows = 0;
    state.fastWindows = 0;
    return true;
  }
  if (state.fastWindows >= STEP_UP_AFTER && state.step > state.ceiling) {
    state.step--;
    state.fastWindows = 0;
    state.windowsSinceStepUp = 0;
    return true;
  }
  return false;
}
