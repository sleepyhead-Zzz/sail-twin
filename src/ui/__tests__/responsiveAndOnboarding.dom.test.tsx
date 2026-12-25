// @vitest-environment happy-dom
import { Suspense, lazy } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PERSISTED_SETTINGS, DEG_TO_RAD, createNeutralTelemetryFrame } from "@/contracts";
import { collisionChannel, telemetryChannel, useAppStore } from "@/store";
import { makeTestSailingDataset } from "@/testHelpers/telemetryFixtures";
import { HudRoot, LazyChunkBoundary, launchDemoPack } from "../HudRoot";
import { TactileHelmBar } from "../components/TactileHelmBar";
import { useViewportTier } from "../hooks/useViewportTier";
import { i18next } from "../i18n";
import {
  ONBOARDING_STORAGE_KEY,
  hasDismissedOnboarding,
  markOnboardingDismissed,
} from "../onboardingPersistence";
import { showcaseTourController } from "../showcaseTour";
import { trainingController } from "../trainingController";

let shouldFailTacticalChart = false;

vi.mock("../components/chart/TacticalChart2D", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../components/chart/TacticalChart2D")>();
  const ActualTacticalChart2D = actual.TacticalChart2D;
  return {
    ...actual,
    TacticalChart2D() {
      if (shouldFailTacticalChart) {
        throw new Error("simulated TacticalChart2D chunk failure");
      }
      return <ActualTacticalChart2D />;
    },
  };
});

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nextProvider i18n={i18next}>{ui}</I18nextProvider>);
}

interface MockMatchMediaController {
  setWidth: (widthPx: number) => void;
  setCoarse: (coarse: boolean) => void;
  restore: () => void;
}

function mockViewportMedia(
  initialWidthPx: number,
  initialCoarse = false,
): MockMatchMediaController {
  let currentWidth = initialWidthPx;
  let currentCoarse = initialCoarse;
  const listenersByQuery = new Map<string, Set<(event: MediaQueryListEvent) => void>>();
  const originalMatchMedia = window.matchMedia;

  const evaluate = (query: string): boolean => {
    const maxMatch = query.match(/max-width:\s*(\d+)px/);
    if (maxMatch) return currentWidth <= Number(maxMatch[1]);
    if (query.includes("pointer: coarse")) return currentCoarse;
    return false;
  };

  const matchMediaImpl = (query: string): MediaQueryList => {
    let listeners = listenersByQuery.get(query);
    if (!listeners) {
      listeners = new Set();
      listenersByQuery.set(query, listeners);
    }
    return {
      media: query,
      get matches() {
        return evaluate(query);
      },
      onchange: null,
      addEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
        if (typeof cb === "function") listeners.add(cb as (event: MediaQueryListEvent) => void);
      },
      removeEventListener: (_type: string, cb: EventListenerOrEventListenerObject) => {
        if (typeof cb === "function") listeners.delete(cb as (event: MediaQueryListEvent) => void);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    } as MediaQueryList;
  };

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: matchMediaImpl,
  });

  const notifyAll = () => {
    for (const [query, listeners] of listenersByQuery) {
      const event = { matches: evaluate(query), media: query } as MediaQueryListEvent;
      for (const cb of listeners) cb(event);
    }
  };

  return {
    setWidth(widthPx: number) {
      currentWidth = widthPx;
      notifyAll();
    },
    setCoarse(coarse: boolean) {
      currentCoarse = coarse;
      notifyAll();
    },
    restore() {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    },
  };
}

function resetState() {
  showcaseTourController.stop();
  trainingController.reset();
  telemetryChannel.reset();
  collisionChannel.reset();
  window.localStorage.clear();

  const ds = makeTestSailingDataset({
    id: "responsive-test-track",
    name: "Responsive Test Track",
  });
  telemetryChannel.publishFrame(ds.frames[0]!);
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    ...DEFAULT_PERSISTED_SETTINGS,
    mode: "replay",
    viewMode: "showcase",
    builtinDataset: ds,
    activeDataset: ds,
    activeDatasetMeta: ds.meta,
    activeDatasetId: ds.meta.id,
    datasetRegistry: [ds],
    tacticalChartOpen: true,
    sceneReady: true,
  });
}

let mediaCtrl: MockMatchMediaController | null = null;

beforeEach(async () => {
  shouldFailTacticalChart = false;
  await i18next.changeLanguage("en");
  resetState();
});

afterEach(() => {
  shouldFailTacticalChart = false;
  mediaCtrl?.restore();
  mediaCtrl = null;
  showcaseTourController.stop();
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useViewportTier boundaries", () => {
  it("defaults safely to desktop when window.matchMedia is absent or throws, and updates reactively on media change", () => {
    function TierProbe() {
      const tier = useViewportTier();
      return <span data-testid="tier-probe">{tier}</span>;
    }

    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    render(<TierProbe />);
    expect(screen.getByTestId("tier-probe").textContent).toBe("desktop");
    cleanup();

    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => {
        throw new Error("matchMedia blocked");
      },
    });
    render(<TierProbe />);
    expect(screen.getByTestId("tier-probe").textContent).toBe("desktop");
    cleanup();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: original,
    });

    mediaCtrl = mockViewportMedia(390, true);
    render(<TierProbe />);
    expect(screen.getByTestId("tier-probe").textContent).toBe("mobile");

    act(() => {
      mediaCtrl!.setWidth(820);
    });
    expect(screen.getByTestId("tier-probe").textContent).toBe("tablet");

    act(() => {
      mediaCtrl!.setWidth(1440);
    });
    expect(screen.getByTestId("tier-probe").textContent).toBe("desktop");
  });
});

describe("Responsive Header, Mobile Telemetry Pill, Chart Initial Collapse & Side Panel Mutex", () => {
  it("renders compact tablet header (820px) with drawer containing all controls and Escape dismissal", async () => {
    markOnboardingDismissed();
    mediaCtrl = mockViewportMedia(820, true);
    renderWithI18n(<HudRoot />);

    const header = screen.getByTestId("workbench-header");
    expect(header.getAttribute("data-viewport-tier")).toBe("tablet");
    expect(screen.getByTestId("btn-mode-replay")).toBeTruthy();
    expect(screen.getByTestId("btn-showcase-tour")).toBeTruthy();
    expect(screen.getByTestId("btn-mobile-menu")).toBeTruthy();
    expect(screen.queryByTestId("btn-header-more")).toBeNull();
    // Tablet keeps full TelemetryHud and default tacticalChartOpen=true (lazy-loaded)
    expect(screen.getByTestId("hud-panel")).toBeTruthy();
    expect(await screen.findByTestId("tactical-chart-panel")).toBeTruthy();

    fireEvent.click(screen.getByTestId("btn-mobile-menu"));
    const drawer = screen.getByTestId("mobile-menu-drawer");
    expect(drawer.getAttribute("data-header-menu-open")).toBe("true");
    expect(screen.getByTestId("btn-view-pro")).toBeTruthy();
    expect(screen.getByTestId("btn-open-onboarding")).toBeTruthy();
    expect(screen.getByTestId("btn-open-settings")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("mobile-menu-drawer")).toBeNull();
  });

  it("renders mobile compact header, 3-metric HUD pill, initial collapsed chart without mutating store default, and enforces strict panel mutex", async () => {
    markOnboardingDismissed();
    mediaCtrl = mockViewportMedia(390, true);
    expect(useAppStore.getState().tacticalChartOpen).toBe(true);

    renderWithI18n(<HudRoot />);

    // Compact mobile header with select mode switcher and menu trigger
    const header = screen.getByTestId("workbench-header");
    expect(header.getAttribute("data-viewport-tier")).toBe("mobile");
    expect(screen.getByTestId("mobile-mode-select")).toBeTruthy();
    expect(screen.getByTestId("btn-mobile-menu")).toBeTruthy();

    // TelemetryHud starts collapsed as 3-metric pill (SOG / HDG / TWS)
    const pill = screen.getByTestId("hud-mobile-pill");
    expect(pill.textContent).toContain("SOG");
    expect(pill.textContent).toContain("HDG");
    expect(pill.textContent).toContain("TWS");
    expect(screen.queryByTestId("hud-panel")).toBeNull();

    // TacticalChart2D defaults collapsed on mobile WITHOUT mutating desktop store default tacticalChartOpen=true
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();
    expect(useAppStore.getState().tacticalChartOpen).toBe(true);

    // Tap pill -> expands full HUD; tap collapse button -> collapses back to pill
    fireEvent.click(pill);
    expect(screen.getByTestId("hud-panel")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-collapse-mobile-hud"));
    expect(screen.queryByTestId("hud-panel")).toBeNull();
    expect(screen.getByTestId("hud-mobile-pill")).toBeTruthy();

    // Strict mobile side-panel mutex & AudioUnlockInvite collision guard:
    // 1) Expand HUD -> open Chart -> HUD auto-collapses & AudioUnlockInvite hides so nothing sits behind Chart
    expect(screen.getByTestId("audio-unlock-invite")).toBeTruthy();
    fireEvent.click(screen.getByTestId("hud-mobile-pill"));
    expect(screen.getByTestId("hud-panel")).toBeTruthy();
    expect(screen.queryByTestId("audio-unlock-invite")).toBeNull();
    fireEvent.click(screen.getByTestId("btn-mobile-menu"));
    fireEvent.click(screen.getByTestId("btn-toggle-chart"));
    expect(await screen.findByTestId("tactical-chart-panel")).toBeTruthy();
    expect(screen.queryByTestId("hud-panel")).toBeNull();
    expect(screen.queryByTestId("audio-unlock-invite")).toBeNull();

    // Closing Chart restores AudioUnlockInvite on mobile when no competing panel is open
    fireEvent.click(screen.getByTestId("btn-mobile-menu"));
    fireEvent.click(screen.getByTestId("btn-toggle-chart"));
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();
    expect(screen.getByTestId("audio-unlock-invite")).toBeTruthy();

    // Re-open Chart -> 2) Open Voyages -> Chart auto-closes & AudioUnlockInvite stays hidden
    fireEvent.click(screen.getByTestId("btn-mobile-menu"));
    fireEvent.click(screen.getByTestId("btn-toggle-chart"));
    expect(await screen.findByTestId("tactical-chart-panel")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-mobile-menu"));
    fireEvent.click(screen.getByTestId("btn-toggle-voyages"));
    expect(await screen.findByTestId("voyage-library-drawer")).toBeTruthy();
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();
    expect(screen.queryByTestId("audio-unlock-invite")).toBeNull();

    // 3) Open Analytics -> Voyages auto-closes
    fireEvent.click(screen.getByTestId("btn-mobile-menu"));
    fireEvent.click(screen.getByTestId("btn-toggle-analytics"));
    expect(await screen.findByTestId("analytics-drawer")).toBeTruthy();
    expect(screen.queryByTestId("voyage-library-drawer")).toBeNull();

    // 4) Expanding HUD -> Analytics auto-closes
    fireEvent.click(screen.getByTestId("hud-mobile-pill"));
    expect(screen.getByTestId("hud-panel")).toBeTruthy();
    expect(screen.queryByTestId("analytics-drawer")).toBeNull();

    // 5) Switching to Simulation via mobile mode select -> SimControlPanel is NOT rendered while collapsed
    //    (preventing overlap over hud-mobile-pill) and hud-right-column offsets below hud-mobile-pill (top-10).
    useAppStore.getState().setViewMode("pro");
    fireEvent.click(screen.getByTestId("btn-collapse-mobile-hud"));
    fireEvent.change(screen.getByTestId("mobile-mode-select"), { target: { value: "simulation" } });
    expect(useAppStore.getState().mode).toBe("simulation");
    expect(screen.queryByTestId("sim-control-panel")).toBeNull();
    expect(screen.getByTestId("hud-right-column").className).toContain("top-10");
    expect(screen.getByTestId("audio-unlock-invite")).toBeTruthy();

    // Opening Physics Lab mounts expanded SimControlPanel, hides AudioUnlockInvite, and auto-collapses HUD
    fireEvent.click(screen.getByTestId("hud-mobile-pill"));
    expect(screen.getByTestId("hud-panel")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-helm-physics-lab"));
    expect(await screen.findByTestId("sim-control-panel")).toBeTruthy();
    expect(screen.getByTestId("btn-reset-origin")).toBeTruthy();
    expect(screen.queryByTestId("hud-panel")).toBeNull();
    expect(screen.queryByTestId("audio-unlock-invite")).toBeNull();

    // Closing Physics Lab unmounts SimControlPanel and restores AudioUnlockInvite
    fireEvent.click(screen.getByTestId("btn-helm-physics-lab"));
    expect(screen.queryByTestId("sim-control-panel")).toBeNull();
    expect(screen.getByTestId("audio-unlock-invite")).toBeTruthy();
  });
});

describe("TactileHelmBar touch targets and press-and-hold continuous rudder stepping", () => {
  it("applies >= 44px touch sizing classes and size-14 wheel on mobile/coarse pointers", () => {
    useAppStore.setState({ mode: "simulation" });
    renderWithI18n(<TactileHelmBar simPanelOpen={false} onToggleSimPanel={vi.fn()} />);

    for (const id of [
      "btn-helm-port",
      "btn-helm-starboard",
      "btn-helm-auto-trim",
      "btn-helm-tack",
      "btn-helm-gybe",
      "btn-helm-physics-lab",
    ]) {
      expect(screen.getByTestId(id).className).toContain("min-h-11");
    }
    const wheel = screen.getByTestId("tactile-helm-wheel");
    expect(wheel.className).toContain("size-14");
    expect(wheel.className).toContain("touch-none");
  });

  it("steps rudder continuously while holding Port/Stbd and clears timers cleanly on pointerup, pointercancel, pointerleave, blur, and unmount", () => {
    vi.useFakeTimers();
    useAppStore.setState({ mode: "simulation" });
    const { unmount } = renderWithI18n(
      <TactileHelmBar simPanelOpen={false} onToggleSimPanel={vi.fn()} />,
    );

    const portBtn = screen.getByTestId("btn-helm-port");
    const stbdBtn = screen.getByTestId("btn-helm-starboard");

    // 1) Hold Port -> steps immediately + repeats while held -> stops completely on pointerUp (+ no double-step on trailing click)
    fireEvent.pointerDown(portBtn, { button: 0, pointerType: "touch" });
    const afterDown = useAppStore.getState().controls.rudderAngleRad;
    expect(afterDown).toBeLessThan(0);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    const afterHold = useAppStore.getState().controls.rudderAngleRad;
    expect(afterHold).toBeLessThan(afterDown - 0.1);

    fireEvent.pointerUp(portBtn);
    fireEvent.click(portBtn); // Synthetic trailing click must NOT double-step!
    const afterUp = useAppStore.getState().controls.rudderAngleRad;
    expect(afterUp).toBe(afterHold);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(afterUp);

    // 2) Hold Starboard -> pointerCancel clears timer with zero residual drift
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    fireEvent.pointerDown(stbdBtn, { button: 0, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    const beforeCancel = useAppStore.getState().controls.rudderAngleRad;
    expect(beforeCancel).toBeGreaterThan(0.15);
    fireEvent.pointerCancel(stbdBtn);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(beforeCancel);

    // 3) Hold Port -> pointerLeave clears timer AND re-enables direct keyboard click
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    fireEvent.pointerDown(portBtn, { button: 0, pointerType: "mouse" });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    const beforeLeave = useAppStore.getState().controls.rudderAngleRad;
    fireEvent.pointerLeave(portBtn);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(beforeLeave);
    // Direct click without pointerDown (keyboard Enter/Space) still steps!
    fireEvent.click(stbdBtn);
    expect(useAppStore.getState().controls.rudderAngleRad).toBeGreaterThan(beforeLeave);

    // 4) Hold Starboard -> window blur clears timer with zero leak
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    fireEvent.pointerDown(stbdBtn, { button: 0, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    const beforeBlur = useAppStore.getState().controls.rudderAngleRad;
    fireEvent.blur(window);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(beforeBlur);

    // 5) Hold Port -> unmount clears timer with zero leak
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    fireEvent.pointerDown(portBtn, { button: 0, pointerType: "touch" });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    const beforeUnmount = useAppStore.getState().controls.rudderAngleRad;
    unmount();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(beforeUnmount);
  });

  it("prevents touch pointerleave double-step, ignores unrelated multi-touch pointerId, restores keyboard click after pointercancel, and steps from liveFrame when assisted", () => {
    vi.useFakeTimers();
    useAppStore.setState({ mode: "simulation" });
    renderWithI18n(<TactileHelmBar simPanelOpen={false} onToggleSimPanel={vi.fn()} />);

    const portBtn = screen.getByTestId("btn-helm-port");
    const stbdBtn = screen.getByTestId("btn-helm-starboard");

    // 1) Full mobile touch tap lifecycle: pointerDown -> pointerUp -> pointerLeave -> click
    //    MUST apply ONLY ONE step (-8 deg), zero trailing +10/-10 double-step!
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    fireEvent.pointerDown(portBtn, { button: 0, pointerType: "touch", pointerId: 1 });
    fireEvent.pointerUp(portBtn, { pointerType: "touch", pointerId: 1 });
    fireEvent.pointerLeave(portBtn, { pointerType: "touch", pointerId: 1 });
    fireEvent.click(portBtn);
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(-8 * DEG_TO_RAD, 6);

    // 2) Multi-touch isolation: lifting a second finger (pointerId=2) MUST NOT cancel active pointerId=1 hold
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    fireEvent.pointerDown(stbdBtn, { button: 0, pointerType: "touch", pointerId: 1 });
    const afterDown = useAppStore.getState().controls.rudderAngleRad;
    fireEvent.pointerUp(window, { pointerType: "touch", pointerId: 2 });
    act(() => {
      vi.advanceTimersByTime(320);
    });
    const afterContinuedHold = useAppStore.getState().controls.rudderAngleRad;
    expect(afterContinuedHold).toBeGreaterThan(afterDown + 0.05);
    fireEvent.pointerUp(stbdBtn, { pointerType: "touch", pointerId: 1 });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(useAppStore.getState().controls.rudderAngleRad).toBe(afterContinuedHold);

    // 3) pointerCancel clears click suppression so subsequent keyboard click is NEVER swallowed
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    fireEvent.pointerDown(portBtn, { button: 0, pointerType: "touch", pointerId: 3 });
    fireEvent.pointerCancel(portBtn, { pointerType: "touch", pointerId: 3 });
    const afterCancel = useAppStore.getState().controls.rudderAngleRad;
    fireEvent.click(portBtn);
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(
      afterCancel - 10 * DEG_TO_RAD,
      6,
    );

    // 4) Press-and-hold while autopilot & maneuverAssist are active disengages both and steps from liveFrame.rudderAngleRad
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    useAppStore.getState().setAutopilot({ mode: "heading", targetRad: 1 });
    useAppStore.getState().triggerManeuverAssist("tack", 2, 10);
    telemetryChannel.publishFrame(createNeutralTelemetryFrame({ rudderAngleRad: 15 * DEG_TO_RAD }));
    fireEvent.pointerDown(portBtn, { button: 0, pointerType: "touch", pointerId: 4 });
    expect(useAppStore.getState().autopilot.mode).toBe("off");
    expect(useAppStore.getState().maneuverAssist).toBeNull();
    // Stepped -8 deg from liveFrame (+15 deg) -> +7 deg (NOT -8 deg from stale manual 0!)
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(7 * DEG_TO_RAD, 6);
    fireEvent.pointerUp(portBtn, { pointerType: "touch", pointerId: 4 });

    // 5) Keyboard Enter/Space recovery when a prior pointerUp left suppressNextClickRef=true (no trailing click fired)
    useAppStore.getState().setControls({ rudderAngleRad: 0 });
    fireEvent.pointerDown(portBtn, { button: 0, pointerType: "touch", pointerId: 9 });
    fireEvent.pointerUp(portBtn, { pointerType: "touch", pointerId: 9 });
    const afterPointerTapNoClick = useAppStore.getState().controls.rudderAngleRad;
    expect(afterPointerTapNoClick).toBeCloseTo(-8 * DEG_TO_RAD, 6);
    fireEvent.keyDown(portBtn, { key: "Enter" });
    fireEvent.click(portBtn);
    expect(useAppStore.getState().controls.rudderAngleRad).toBeCloseTo(
      afterPointerTapNoClick - 10 * DEG_TO_RAD,
      6,
    );
  });
});

describe("OnboardingPersistence & Non-blocking OnboardingCard (CTAs, Mutual Exclusion, Re-open, Escape)", () => {
  it("persists dismissal under vela-sim.onboarding.v1 and handles SecurityError / QuotaExceededError / SSR safely", () => {
    expect(hasDismissedOnboarding()).toBe(false);
    expect(markOnboardingDismissed()).toBe(true);
    expect(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe("1");
    expect(hasDismissedOnboarding()).toBe(true);

    try {
      // Storage methods throwing SecurityError / QuotaExceededError never crash
      vi.stubGlobal("window", {
        localStorage: {
          getItem: () => {
            throw new DOMException("denied", "SecurityError");
          },
          setItem: () => {
            throw new DOMException("full", "QuotaExceededError");
          },
        },
      });
      expect(hasDismissedOnboarding()).toBe(false);
      expect(markOnboardingDismissed()).toBe(false);

      // Blocked storage getter throwing SecurityError never crashes
      vi.stubGlobal(
        "window",
        Object.defineProperty({}, "localStorage", {
          get() {
            throw new DOMException("denied", "SecurityError");
          },
        }),
      );
      expect(hasDismissedOnboarding()).toBe(false);
      expect(markOnboardingDismissed()).toBe(false);

      // SSR (window undefined)
      vi.stubGlobal("window", undefined);
      expect(hasDismissedOnboarding()).toBe(false);
      expect(markOnboardingDismissed()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows OnboardingCard on first visit, hides AudioUnlockInvite while open, and executes all 3 CTAs + touch/desktop hint copy", () => {
    // Desktop visit: desktop drag/zoom hint & mutual exclusion
    renderWithI18n(<HudRoot />);
    const card = screen.getByTestId("onboarding-card");
    expect(card.getAttribute("data-onboarding-open")).toBe("true");
    expect(screen.queryByTestId("audio-unlock-invite")).toBeNull();
    expect(screen.getByTestId("onboarding-camera-hint").textContent).toContain("Scroll");

    // CTA 3: Explore Replay -> dismisses, persists, stays in Replay, reveals AudioUnlockInvite
    fireEvent.click(screen.getByTestId("btn-onboarding-explore"));
    expect(screen.queryByTestId("onboarding-card")).toBeNull();
    expect(hasDismissedOnboarding()).toBe(true);
    expect(useAppStore.getState().mode).toBe("replay");
    expect(screen.getByTestId("audio-unlock-invite")).toBeTruthy();
    cleanup();

    // Subsequent mount respects persistence -> no OnboardingCard, AudioUnlockInvite shown directly
    renderWithI18n(<HudRoot />);
    expect(screen.queryByTestId("onboarding-card")).toBeNull();
    expect(screen.getByTestId("audio-unlock-invite")).toBeTruthy();

    // Re-open Quick Guide via More menu -> hides AudioUnlockInvite again
    fireEvent.click(screen.getByTestId("btn-header-more"));
    fireEvent.click(screen.getByTestId("btn-open-onboarding"));
    expect(screen.getByTestId("onboarding-card")).toBeTruthy();
    expect(screen.queryByTestId("audio-unlock-invite")).toBeNull();

    // CTA 2: Take the Helm -> switches to simulation and enables airflow + bowArc
    useAppStore.getState().setLayers({ airflow: false, bowArc: false });
    fireEvent.click(screen.getByTestId("btn-onboarding-sim"));
    expect(screen.queryByTestId("onboarding-card")).toBeNull();
    expect(useAppStore.getState().mode).toBe("simulation");
    expect(useAppStore.getState().layers.airflow).toBe(true);
    expect(useAppStore.getState().layers.bowArc).toBe(true);
    cleanup();

    // Mobile first visit: touch hint copy + CTA 1 (30s Showcase w/ audio)
    resetState();
    mediaCtrl = mockViewportMedia(390, true);
    renderWithI18n(<HudRoot />);
    expect(screen.getByTestId("onboarding-camera-hint").textContent).toContain("Pinch");
    fireEvent.click(screen.getByTestId("btn-onboarding-tour"));
    expect(screen.queryByTestId("onboarding-card")).toBeNull();
    expect(hasDismissedOnboarding()).toBe(true);
    expect(useAppStore.getState().audioEnabled).toBe(true);
    expect(useAppStore.getState().audioPromptDismissed).toBe(true);
    expect(useAppStore.getState().showcaseTourActive).toBe(true);
    expect(screen.queryByTestId("audio-unlock-invite")).toBeNull();
  });

  it("integrates OnboardingCard into single-layer Escape stack without cascading to Showcase Tour or stealing from menus/dialogs", async () => {
    markOnboardingDismissed();
    renderWithI18n(<HudRoot />);

    // Start 30s Showcase Tour, then re-open Quick Guide via More menu
    fireEvent.click(screen.getByTestId("btn-showcase-tour"));
    expect(useAppStore.getState().showcaseTourActive).toBe(true);

    fireEvent.click(screen.getByTestId("btn-header-more"));
    fireEvent.click(screen.getByTestId("btn-open-onboarding"));
    expect(screen.getByTestId("onboarding-card")).toBeTruthy();

    // Open More menu while OnboardingCard is open -> Escape #1 closes ONLY More menu
    fireEvent.click(screen.getByTestId("btn-header-more"));
    expect(screen.getByTestId("header-more-menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("header-more-menu")).toBeNull();
    expect(screen.getByTestId("onboarding-card")).toBeTruthy();
    expect(useAppStore.getState().showcaseTourActive).toBe(true);

    // Open Settings <dialog> while OnboardingCard is open -> Escape closes ONLY Settings dialog
    fireEvent.click(screen.getByTestId("btn-header-more"));
    fireEvent.click(screen.getByTestId("btn-open-settings"));
    const settingsDialog = (await screen.findByTestId("settings-modal")) as HTMLDialogElement;
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("onboarding-card")).toBeTruthy();
    expect(useAppStore.getState().showcaseTourActive).toBe(true);
    settingsDialog.close();
    await waitFor(() => {
      expect(screen.queryByTestId("settings-modal")).toBeNull();
    });

    // Escape now closes ONLY OnboardingCard (NOT the active Showcase Tour!)
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("onboarding-card")).toBeNull();
    expect(useAppStore.getState().showcaseTourActive).toBe(true);

    // Next Escape stops the Showcase Tour cleanly
    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().showcaseTourActive).toBe(false);
  });

  it("stops an active Showcase Tour when clicking Take the Helm in OnboardingCard", () => {
    vi.useFakeTimers();
    markOnboardingDismissed();
    renderWithI18n(<HudRoot />);

    fireEvent.click(screen.getByTestId("btn-showcase-tour"));
    expect(useAppStore.getState().showcaseTourActive).toBe(true);

    // Re-open Quick Guide while tour is running and click Take the Helm
    fireEvent.click(screen.getByTestId("btn-header-more"));
    fireEvent.click(screen.getByTestId("btn-open-onboarding"));
    fireEvent.click(screen.getByTestId("btn-onboarding-sim"));

    expect(useAppStore.getState().showcaseTourActive).toBe(false);
    expect(useAppStore.getState().mode).toBe("simulation");
    expect(useAppStore.getState().layers.airflow).toBe(true);
    expect(useAppStore.getState().layers.bowArc).toBe(true);

    // Advancing past act boundary must NOT hijack back to Replay/Live!
    act(() => {
      vi.advanceTimersByTime(16000);
    });
    expect(useAppStore.getState().mode).toBe("simulation");
    expect(useAppStore.getState().showcaseTourActive).toBe(false);
  });
});

describe("R1 Adversarial regressions: LazyChunkBoundary, resize/presentation menu cleanup, pending modal Escape, mobile demo/chart sync", () => {
  it("isolates lazy chunk load failures without crashing HudRoot and clears modal flags so hotkeys never deadlock", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    markOnboardingDismissed();

    // 1) Rejecting React.lazy inside LazyChunkBoundary triggers onError reset without throwing
    const BrokenLazy = lazy(() => Promise.reject(new Error("chunk 503")));
    useAppStore.getState().setSettingsModalOpen(true);
    render(
      <div data-testid="survivor-shell">
        <LazyChunkBoundary onError={() => useAppStore.getState().setSettingsModalOpen(false)}>
          <Suspense fallback={null}>
            <BrokenLazy />
          </Suspense>
        </LazyChunkBoundary>
      </div>,
    );
    await waitFor(() => {
      expect(useAppStore.getState().settingsModalOpen).toBe(false);
    });
    expect(screen.getByTestId("survivor-shell")).toBeTruthy();
    expect(screen.getByTestId("lazy-chunk-error")).toBeTruthy();
    expect(screen.getByTestId("btn-lazy-chunk-retry")).toBeTruthy();
    cleanup();

    // 2) Live HudRoot LazySlot isolates a modal render/mount error and immediately unlocks hotkeys
    const showModalSpy = vi
      .spyOn(HTMLDialogElement.prototype, "showModal")
      .mockImplementationOnce(() => {
        throw new Error("dialog top-layer failed");
      });
    renderWithI18n(<HudRoot />);
    fireEvent.keyDown(window, { key: "?" });
    await waitFor(() => {
      expect(useAppStore.getState().shortcutHelpOpen).toBe(false);
    });
    expect(screen.getByTestId("workbench-header")).toBeTruthy();
    fireEvent.keyDown(window, { key: "2" });
    expect(useAppStore.getState().cameraPreset).toBe("stern");

    // 3) Training mode LazySlot stays active across failures: resetKey={trainingPanelOpen} retries cleanly instead of deadlocking!
    showModalSpy.mockImplementationOnce(() => {
      throw new Error("mission hall transient failure");
    });
    fireEvent.click(screen.getByTestId("btn-mode-training"));
    await waitFor(() => {
      expect(useAppStore.getState().mode).toBe("training");
      expect(useAppStore.getState().trainingPanelOpen).toBe(false);
    });
    expect(screen.queryByTestId("training-mission-hall")).toBeNull();
    fireEvent.keyDown(window, { key: "3" });
    expect(useAppStore.getState().cameraPreset).toBe("cockpit");

    // Re-opening Missions flips resetKey false -> true and cleanly mounts the modal on retry
    fireEvent.click(screen.getByTestId("btn-open-missions"));
    expect(await screen.findByTestId("training-mission-hall")).toBeTruthy();

    showModalSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("clears stale header menu across desktop <-> mobile resize and Presentation Mode, and exits Presentation on first Escape", async () => {
    markOnboardingDismissed();
    mediaCtrl = mockViewportMedia(1440, false);
    useAppStore.setState({
      voyageLibraryOpen: true,
      analyticsDrawerOpen: true,
      tacticalChartOpen: true,
    });
    renderWithI18n(<HudRoot />);

    // Open desktop More menu, then enter Presentation Mode -> first Escape MUST exit Presentation Mode immediately!
    fireEvent.click(screen.getByTestId("btn-header-more"));
    expect(screen.getByTestId("header-more-menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "p" });
    await waitFor(() => {
      expect(screen.getByTestId("presentation-watermark")).toBeTruthy();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("presentation-watermark")).toBeNull();
    });
    expect(screen.queryByTestId("header-more-menu")).toBeNull();

    // Open desktop More menu again, then resize to mobile 390px -> clears stale menu & enforces <= 1 mobile panel
    fireEvent.click(screen.getByTestId("btn-header-more"));
    expect(screen.getByTestId("header-more-menu")).toBeTruthy();
    act(() => {
      mediaCtrl!.setWidth(390);
    });
    expect(screen.queryByTestId("header-more-menu")).toBeNull();
    expect(screen.queryByTestId("mobile-menu-drawer")).toBeNull();
    // Both voyageLibraryOpen and analyticsDrawerOpen were open on desktop -> mobile transition closes competing drawer + hides chart
    expect(useAppStore.getState().voyageLibraryOpen).toBe(false);
    expect(useAppStore.getState().analyticsDrawerOpen).toBe(true);
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();
  });

  it("cancels a suspended modal flag on Escape without wrongly dismissing OnboardingCard", async () => {
    renderWithI18n(<HudRoot />);
    expect(screen.getByTestId("onboarding-card")).toBeTruthy();

    // 1) Store modal flag (`courseEditorOpen`) flipped while lazy chunk is still suspended (no <dialog open> in DOM yet)
    act(() => {
      useAppStore.getState().setCourseEditorOpen(true);
    });
    expect(document.querySelector("dialog[open]")).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(useAppStore.getState().courseEditorOpen).toBe(false);
    expect(screen.getByTestId("onboarding-card")).toBeTruthy();

    // 2) Local lazy modal (`importing`) triggered while still suspended -> Escape cancels pending import, NOT OnboardingCard
    fireEvent.click(screen.getByTestId("btn-header-more"));
    fireEvent.click(screen.getByTestId("btn-open-import"));
    expect(document.querySelector("dialog[open]")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("onboarding-card")).toBeTruthy();

    // Await lazy ImportModal chunk resolution + microtasks -> import-modal MUST NOT pop open!
    await act(async () => {
      await import("../components/import/ImportModal");
      await Promise.resolve();
    });
    expect(screen.queryByTestId("import-modal")).toBeNull();
  });

  it("syncs mobile btn-chart-hide cleanly, prevents zombie chart reopen, enforces mutex on external store/tour transitions, and suppresses OnboardingCard", async () => {
    mediaCtrl = mockViewportMedia(390, true);
    renderWithI18n(<HudRoot />);

    // First visit on mobile shows OnboardingCard; expanding HUD dismisses OnboardingCard so they never overlap
    expect(screen.getByTestId("onboarding-card")).toBeTruthy();
    fireEvent.click(screen.getByTestId("hud-mobile-pill"));
    expect(screen.getByTestId("hud-panel")).toBeTruthy();
    expect(screen.queryByTestId("onboarding-card")).toBeNull();

    // External store transition (analyticsDrawerOpen=true) collapses expanded mobile HUD immediately!
    act(() => {
      useAppStore.getState().setAnalyticsDrawerOpen(true);
    });
    expect(await screen.findByTestId("analytics-drawer")).toBeTruthy();
    expect(screen.queryByTestId("hud-panel")).toBeNull();
    expect(screen.getByTestId("hud-mobile-pill")).toBeTruthy();
    act(() => {
      useAppStore.getState().setAnalyticsDrawerOpen(false);
    });

    // External Showcase Tour start also collapses expanded mobile HUD
    fireEvent.click(screen.getByTestId("hud-mobile-pill"));
    expect(screen.getByTestId("hud-panel")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-showcase-tour"));
    expect(useAppStore.getState().showcaseTourActive).toBe(true);
    expect(screen.queryByTestId("hud-panel")).toBeNull();
    act(() => {
      showcaseTourController.stop();
    });

    // Open 2D Chart on mobile, then close it via TacticalChart2D's internal btn-chart-hide
    fireEvent.click(screen.getByTestId("btn-mobile-menu"));
    fireEvent.click(screen.getByTestId("btn-toggle-chart"));
    expect(await screen.findByTestId("tactical-chart-panel")).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-chart-hide"));
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();
    expect(useAppStore.getState().tacticalChartOpen).toBe(false);

    // Re-enabling tacticalChartOpen in store with NO competing panels MUST NOT zombie-reopen chart on mobile!
    act(() => {
      useAppStore.getState().setTacticalChartOpen(true);
    });
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();

    // Launch regatta demo pack (sets both tacticalChartOpen=true & analyticsDrawerOpen=true in store)
    // On mobile, ONLY VoyageChartsDrawer mounts — TacticalChart2D MUST stay hidden!
    act(() => {
      launchDemoPack("regatta");
    });
    expect(await screen.findByTestId("analytics-drawer")).toBeTruthy();
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();
  });

  it("renders lazy-chunk-error and retries LazyTacticalChart2D cleanly on both desktop and mobile viewports", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    markOnboardingDismissed();

    // 1) Desktop: chart fails on mount -> floating error pill renders -> clicking retry re-opens chart
    mediaCtrl = mockViewportMedia(1440, false);
    shouldFailTacticalChart = true;
    renderWithI18n(<HudRoot />);

    await waitFor(() => {
      expect(useAppStore.getState().tacticalChartOpen).toBe(false);
      expect(screen.getByTestId("lazy-chunk-error")).toBeTruthy();
    });
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();

    shouldFailTacticalChart = false;
    fireEvent.click(screen.getByTestId("btn-lazy-chunk-retry"));
    expect(await screen.findByTestId("tactical-chart-panel")).toBeTruthy();
    expect(useAppStore.getState().tacticalChartOpen).toBe(true);
    expect(screen.queryByTestId("lazy-chunk-error")).toBeNull();

    cleanup();
    mediaCtrl.restore();
    resetState();
    markOnboardingDismissed();

    // 2) Mobile: open chart via menu -> fails -> floating error pill renders -> retry sets activeMobilePanel("chart") and re-opens chart
    mediaCtrl = mockViewportMedia(390, true);
    renderWithI18n(<HudRoot />);
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();

    shouldFailTacticalChart = true;
    fireEvent.click(screen.getByTestId("btn-mobile-menu"));
    fireEvent.click(screen.getByTestId("btn-toggle-chart"));

    await waitFor(() => {
      expect(screen.getByTestId("lazy-chunk-error")).toBeTruthy();
      expect(useAppStore.getState().activeMobilePanel).toBeNull();
      expect(useAppStore.getState().tacticalChartOpen).toBe(false);
    });
    expect(screen.queryByTestId("tactical-chart-panel")).toBeNull();

    shouldFailTacticalChart = false;
    fireEvent.click(screen.getByTestId("btn-lazy-chunk-retry"));
    expect(await screen.findByTestId("tactical-chart-panel")).toBeTruthy();
    expect(useAppStore.getState().activeMobilePanel).toBe("chart");
    expect(useAppStore.getState().tacticalChartOpen).toBe(true);
    expect(screen.queryByTestId("lazy-chunk-error")).toBeNull();

    errorSpy.mockRestore();
  });

  it("clears stale LazySlot slotFailed state after reopening via normal trigger/hotkey so closing does not resurrect lazy-chunk-error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    markOnboardingDismissed();

    // 1) active transition false -> true: fail '?' modal -> reopen via '?' hotkey -> close -> NO stale error pill
    const showModalSpy = vi
      .spyOn(HTMLDialogElement.prototype, "showModal")
      .mockImplementationOnce(() => {
        throw new Error("dialog top-layer failed");
      });
    renderWithI18n(<HudRoot />);

    fireEvent.keyDown(window, { key: "?" });
    await waitFor(() => {
      expect(useAppStore.getState().shortcutHelpOpen).toBe(false);
      expect(screen.getByTestId("lazy-chunk-error")).toBeTruthy();
    });

    // Reopen via normal '?' hotkey (NOT via btn-lazy-chunk-retry)
    fireEvent.keyDown(window, { key: "?" });
    const shortcutDialog = (await screen.findByTestId("shortcut-help-modal")) as HTMLDialogElement;
    expect(screen.queryByTestId("lazy-chunk-error")).toBeNull();

    // Close modal -> stale error pill must NOT reappear
    shortcutDialog.close();
    await waitFor(() => {
      expect(useAppStore.getState().shortcutHelpOpen).toBe(false);
      expect(screen.queryByTestId("shortcut-help-modal")).toBeNull();
    });
    expect(screen.queryByTestId("lazy-chunk-error")).toBeNull();

    // 2) resetKey transition to truthy while active stays true: fail Mission Hall -> reopen via btn-open-missions -> close & leave training -> NO stale error pill
    showModalSpy.mockImplementationOnce(() => {
      throw new Error("mission hall transient failure");
    });
    fireEvent.click(screen.getByTestId("btn-mode-training"));
    await waitFor(() => {
      expect(useAppStore.getState().mode).toBe("training");
      expect(useAppStore.getState().trainingPanelOpen).toBe(false);
      expect(screen.getByTestId("lazy-chunk-error")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("btn-open-missions"));
    const hallDialog = (await screen.findByTestId("training-mission-hall")) as HTMLDialogElement;
    expect(screen.queryByTestId("lazy-chunk-error")).toBeNull();

    hallDialog.close();
    await waitFor(() => {
      expect(useAppStore.getState().trainingPanelOpen).toBe(false);
    });
    fireEvent.click(screen.getByTestId("btn-mode-replay"));
    await waitFor(() => {
      expect(useAppStore.getState().mode).toBe("replay");
    });
    expect(screen.queryByTestId("lazy-chunk-error")).toBeNull();

    showModalSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
