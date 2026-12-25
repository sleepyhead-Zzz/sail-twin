import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNeutralTelemetryFrame } from "@/contracts";
import { createTelemetryChannel } from "../telemetryChannel";

interface HookHarness {
  refValue: { current: unknown } | null;
  stateValue: unknown;
  setStateCalls: number;
  effectCleanup: (() => void) | null;
  effectDeps: readonly unknown[] | null;
  reset(): void;
}

const harness: HookHarness = {
  refValue: null,
  stateValue: undefined,
  setStateCalls: 0,
  effectCleanup: null,
  effectDeps: null,
  reset() {
    this.effectCleanup?.();
    this.refValue = null;
    this.stateValue = undefined;
    this.setStateCalls = 0;
    this.effectCleanup = null;
    this.effectDeps = null;
  },
};

function depsChanged(prev: readonly unknown[] | null, next: readonly unknown[]): boolean {
  if (prev === null || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

vi.mock("react", () => ({
  useRef: <T>(initial: T) => {
    if (harness.refValue === null) harness.refValue = { current: initial };
    return harness.refValue as { current: T };
  },
  useState: <T>(init: T | (() => T)) => {
    if (harness.stateValue === undefined) {
      harness.stateValue = typeof init === "function" ? (init as () => T)() : init;
    }
    const setState = (next: T | ((prev: T) => T)) => {
      harness.setStateCalls++;
      harness.stateValue =
        typeof next === "function" ? (next as (prev: T) => T)(harness.stateValue as T) : next;
    };
    return [harness.stateValue as T, setState] as const;
  },
  useEffect: (effect: () => void | (() => void), deps: readonly unknown[]) => {
    if (depsChanged(harness.effectDeps, deps)) {
      harness.effectCleanup?.();
      harness.effectDeps = deps;
      const cleanup = effect();
      harness.effectCleanup = typeof cleanup === "function" ? cleanup : null;
    }
  },
}));

const { useThrottledTelemetry } = await import("../useThrottledTelemetry");

describe("useThrottledTelemetry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    harness.reset();
  });

  afterEach(() => {
    harness.reset();
    vi.useRealTimers();
  });

  it("snapshots initial frame independently and throttles rapid channel writes to hz", () => {
    const channel = createTelemetryChannel(16);
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 1, x: 5 }));

    const initial = useThrottledTelemetry(channel, 10);
    expect(initial.x).toBe(5);
    expect(harness.setStateCalls).toBe(0);

    // Multiple 60Hz writes between 10Hz ticks must not trigger immediate React updates.
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 1.016, x: 10 }));
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 1.033, x: 20 }));
    channel.publishFrame(createNeutralTelemetryFrame({ timestampSec: 1.05, x: 30 }));
    expect(harness.setStateCalls).toBe(0);

    vi.advanceTimersByTime(100);
    expect(harness.setStateCalls).toBe(1);
    const updated = useThrottledTelemetry(channel, 10);
    expect(updated.x).toBe(30);
    expect(updated).not.toBe(channel.getLiveFrame());

    // Subsequent ticks with no version change must cause zero re-renders.
    vi.advanceTimersByTime(500);
    expect(harness.setStateCalls).toBe(1);
  });

  it("syncs immediately on channel change and clears interval on unmount", () => {
    const channelA = createTelemetryChannel(4);
    const channelB = createTelemetryChannel(4);
    channelA.publishFrame(createNeutralTelemetryFrame({ x: 7 }));
    channelB.publishFrame(createNeutralTelemetryFrame({ x: 99 }));

    expect(useThrottledTelemetry(channelA, 12).x).toBe(7);

    // Switching channels triggers immediate sync without waiting for interval.
    useThrottledTelemetry(channelB, 12);
    expect(harness.setStateCalls).toBe(1);
    expect((harness.stateValue as { x: number }).x).toBe(99);

    // Unmounting cancels the timer so later publishes do not fire setState.
    harness.effectCleanup?.();
    harness.effectCleanup = null;
    channelB.publishFrame(createNeutralTelemetryFrame({ x: 123 }));
    vi.advanceTimersByTime(500);
    expect(harness.setStateCalls).toBe(1);
  });
});
