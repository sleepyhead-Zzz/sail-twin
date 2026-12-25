import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEG_TO_RAD, RAD_TO_DEG, type ManeuverAssistKind } from "@/contracts";
import {
  computeGybeTargetHeading,
  computeOptimalVmgAngles,
  computeTackTargetHeading,
  getVesselProfile,
} from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatSidedDeg } from "../format";
import { FOCUS_RING } from "./controls";

const MAX_RUDDER_DEG = 35;
const MAX_MAIN_DEG = 80;
const MAX_JIB_DEG = 75;
const DRAG_PIXELS_PER_FULL_LOCK = 68;
const WHEEL_SPOKE_ANGLES = [0, 60, 120, 180, 240, 300] as const;

const CLICK_RUDDER_STEP_DEG = 10;
const HOLD_INITIAL_STEP_DEG = 8;
const HOLD_REPEAT_STEP_DEG = 4;
const HOLD_INITIAL_DELAY_MS = 150;
const HOLD_REPEAT_INTERVAL_MS = 75;

const TOUCH_BTN_HEIGHT = "min-h-11 md:min-h-0 md:h-7 [@media(pointer:coarse)]:min-h-11";

type HoldDirection = -1 | 1;

function clampRad(rad: number, limitDeg: number): number {
  const limit = limitDeg * DEG_TO_RAD;
  return Math.max(-limit, Math.min(limit, rad));
}

function applyManualHelmRudder(rudderAngleRad: number): void {
  const { autopilot, maneuverAssist, clearManeuverAssist, setAutopilot, setControls } =
    useAppStore.getState();
  if (maneuverAssist !== null) clearManeuverAssist();
  if (autopilot.mode !== "off") setAutopilot({ mode: "off" });
  setControls({ rudderAngleRad: clampRad(rudderAngleRad, MAX_RUDDER_DEG) });
}

function readLiveOrManualRudderRad(): number {
  const state = useAppStore.getState();
  const isAssisted = state.autopilot.mode !== "off" || state.maneuverAssist !== null;
  return isAssisted
    ? clampRad(telemetryChannel.getLiveFrame().rudderAngleRad, MAX_RUDDER_DEG)
    : state.controls.rudderAngleRad;
}

/** Triggers or cancels 1-click Tack / Gybe maneuver assist from the current live vessel frame. */
export function toggleOneClickManeuver(kind: ManeuverAssistKind): void {
  const state = useAppStore.getState();
  if (state.maneuverAssist?.kind === kind) {
    state.clearManeuverAssist();
    return;
  }
  const frame = telemetryChannel.getLiveFrame();
  const vessel = getVesselProfile(state.vesselProfileId);
  const optimal = computeOptimalVmgAngles(vessel, frame.trueWindSpeedMps);
  const targetHeadingRad =
    kind === "tack"
      ? computeTackTargetHeading(frame.headingRad, frame.trueWindDirRad, optimal.upwindTwaRad)
      : computeGybeTargetHeading(frame.headingRad, frame.trueWindDirRad, optimal.downwindTwaRad);
  if (state.autopilot.mode !== "off") state.setAutopilot({ mode: "off" });
  state.triggerManeuverAssist(kind, targetHeadingRad, frame.timestampSec);
}

/**
 * Interactive 6-spoke ship's helm wheel + 1-click novice actions (Auto-Trim, Tack, Gybe, Physics Lab).
 * Supports >= 44px touch targets on mobile/coarse pointers and press-and-hold continuous rudder stepping.
 */
export function TactileHelmBar({
  simPanelOpen,
  onToggleSimPanel,
}: {
  simPanelOpen: boolean;
  onToggleSimPanel: () => void;
}) {
  const { t } = useTranslation();
  const controls = useAppStore((state) => state.controls);
  const setControls = useAppStore((state) => state.setControls);
  const autopilotMode = useAppStore((state) => state.autopilot.mode);
  const maneuverAssist = useAppStore((state) => state.maneuverAssist);
  const frame = useThrottledTelemetry(telemetryChannel, 12);

  const [keysHeld, setKeysHeld] = useState<{ a: boolean; d: boolean }>({ a: false, d: false });
  const [pointerHeld, setPointerHeld] = useState<HoldDirection | null>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startRad: number }>({
    active: false,
    startX: 0,
    startRad: 0,
  });
  const holdRef = useRef<{
    activePointer: number | null;
    timeoutId: ReturnType<typeof setTimeout> | null;
    intervalId: ReturnType<typeof setInterval> | null;
    cleanupWindow: (() => void) | null;
  }>({ activePointer: null, timeoutId: null, intervalId: null, cleanupWindow: null });
  const suppressNextClickRef = useRef(false);

  const stopHoldSteer = useCallback((resetClickSuppression = false) => {
    const hold = holdRef.current;
    hold.activePointer = null;
    if (hold.timeoutId !== null) {
      clearTimeout(hold.timeoutId);
      hold.timeoutId = null;
    }
    if (hold.intervalId !== null) {
      clearInterval(hold.intervalId);
      hold.intervalId = null;
    }
    if (hold.cleanupWindow !== null) {
      hold.cleanupWindow();
      hold.cleanupWindow = null;
    }
    if (resetClickSuppression) {
      suppressNextClickRef.current = false;
    }
    setPointerHeld(null);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "KeyA") setKeysHeld((cur) => (cur.a ? cur : { ...cur, a: true }));
      if (event.code === "KeyD") setKeysHeld((cur) => (cur.d ? cur : { ...cur, d: true }));
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "KeyA") setKeysHeld((cur) => (cur.a ? { ...cur, a: false } : cur));
      if (event.code === "KeyD") setKeysHeld((cur) => (cur.d ? { ...cur, d: false } : cur));
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      stopHoldSteer(true);
    };
  }, [stopHoldSteer]);

  const assisted = autopilotMode !== "off" || maneuverAssist !== null;
  const activeRudderRad = assisted
    ? clampRad(frame.rudderAngleRad, MAX_RUDDER_DEG)
    : controls.rudderAngleRad;
  const rudderDeg = activeRudderRad * RAD_TO_DEG;
  const wheelSpinDeg = rudderDeg * 3.2;
  const formattedRudder = formatSidedDeg(activeRudderRad, 0);

  function steerManual(nextRad: number) {
    applyManualHelmRudder(nextRad);
  }

  function stepRudder(dir: HoldDirection, stepDeg: number) {
    steerManual(readLiveOrManualRudderRad() + dir * stepDeg * DEG_TO_RAD);
  }

  function startHoldSteer(dir: HoldDirection, event: React.PointerEvent<HTMLButtonElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    stopHoldSteer(false);
    const pointer = event.pointerId;
    holdRef.current.activePointer = pointer;
    suppressNextClickRef.current = true;
    setPointerHeld(dir);
    stepRudder(dir, HOLD_INITIAL_STEP_DEG);

    const onWindowPointerUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      stopHoldSteer(false);
    };
    const onWindowPointerCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      stopHoldSteer(true);
    };
    const onWindowBlur = () => stopHoldSteer(true);
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerCancel);
    window.addEventListener("blur", onWindowBlur);
    holdRef.current.cleanupWindow = () => {
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerCancel);
      window.removeEventListener("blur", onWindowBlur);
    };

    holdRef.current.timeoutId = setTimeout(() => {
      holdRef.current.timeoutId = null;
      holdRef.current.intervalId = setInterval(() => {
        stepRudder(dir, HOLD_REPEAT_STEP_DEG);
      }, HOLD_REPEAT_INTERVAL_MS);
    }, HOLD_INITIAL_DELAY_MS);
  }

  function handleSteerPointerUp(event: React.PointerEvent<HTMLButtonElement>) {
    if (holdRef.current.activePointer !== event.pointerId) return;
    stopHoldSteer(false);
  }

  function handleSteerPointerCancel(event: React.PointerEvent<HTMLButtonElement>) {
    if (holdRef.current.activePointer !== event.pointerId) return;
    stopHoldSteer(true);
  }

  function handleSteerPointerLeave(event: React.PointerEvent<HTMLButtonElement>) {
    // On touchscreens, pointerleave fires AFTER pointerup and BEFORE click; ignore it once inactive
    // so suppressNextClickRef stays intact and never double-steps on finger lift.
    if (holdRef.current.activePointer !== event.pointerId) return;
    stopHoldSteer(true);
  }

  function handleSteerBlur() {
    if (holdRef.current.activePointer === null) return;
    stopHoldSteer(true);
  }

  function handleSteerKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Enter" || event.key === " ") {
      suppressNextClickRef.current = false;
    }
  }

  function handleSteerClick(dir: HoldDirection) {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    stepRudder(dir, CLICK_RUDDER_STEP_DEG);
  }

  function toggleAutoTrim() {
    if (!controls.autoTrim) {
      setControls({ autoTrim: true });
      return;
    }
    const { mainSailAngleRad, jibSailAngleRad } = telemetryChannel.getLiveFrame();
    setControls({
      autoTrim: false,
      mainSailAngleRad: clampRad(mainSailAngleRad, MAX_MAIN_DEG),
      jibSailAngleRad: clampRad(jibSailAngleRad, MAX_JIB_DEG),
    });
  }

  const tacking = maneuverAssist?.kind === "tack";
  const gybing = maneuverAssist?.kind === "gybe";
  const portActive = keysHeld.a || pointerHeld === -1;
  const stbdActive = keysHeld.d || pointerHeld === 1;

  return (
    <div
      role="group"
      aria-label={t("helm.region")}
      data-testid="tactile-helm-bar"
      className="flex flex-wrap items-center justify-between gap-2 sm:gap-2.5"
    >
      {/* Left: Tactile 6-spoke wheel + A/D indicators + press-and-hold Port/Center/Stbd */}
      <div className="flex max-w-full items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          data-testid="btn-helm-port"
          onPointerDown={(event) => startHoldSteer(-1, event)}
          onPointerUp={handleSteerPointerUp}
          onPointerCancel={handleSteerPointerCancel}
          onPointerLeave={handleSteerPointerLeave}
          onBlur={handleSteerBlur}
          onKeyDown={handleSteerKeyDown}
          onClick={() => handleSteerClick(-1)}
          className={`flex ${TOUCH_BTN_HEIGHT} min-w-11 cursor-pointer touch-none items-center justify-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium select-none transition-colors md:min-w-0 md:px-2 [@media(pointer:coarse)]:min-w-11 ${FOCUS_RING} ${
            portActive
              ? "border-cyan-300 bg-cyan-400/25 text-cyan-100 shadow-[0_0_10px_rgba(34,211,238,0.4)]"
              : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
          }`}
        >
          <kbd className="hidden font-mono text-[10px] text-cyan-200 sm:inline">A</kbd>
          <span>{t("helm.portBtn")}</span>
        </button>

        {/* Interactive draggable 6-spoke ship's helm wheel */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          <div
            role="slider"
            tabIndex={0}
            data-testid="tactile-helm-wheel"
            aria-label={t("helm.wheelLabel")}
            aria-valuemin={-MAX_RUDDER_DEG}
            aria-valuemax={MAX_RUDDER_DEG}
            aria-valuenow={Math.round(rudderDeg)}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture?.(event.pointerId);
              dragRef.current = {
                active: true,
                startX: event.clientX,
                startRad: activeRudderRad,
              };
            }}
            onPointerMove={(event) => {
              if (!dragRef.current.active) return;
              const dx = event.clientX - dragRef.current.startX;
              const deltaRad = (dx / DRAG_PIXELS_PER_FULL_LOCK) * MAX_RUDDER_DEG * DEG_TO_RAD;
              steerManual(dragRef.current.startRad + deltaRad);
            }}
            onPointerUp={(event) => {
              dragRef.current.active = false;
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }}
            onPointerCancel={(event) => {
              dragRef.current.active = false;
              if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
            }}
            onDoubleClick={() => steerManual(0)}
            onKeyDown={(event) => {
              if (event.key === "ArrowLeft") {
                event.preventDefault();
                steerManual(activeRudderRad - 5 * DEG_TO_RAD);
              } else if (event.key === "ArrowRight") {
                event.preventDefault();
                steerManual(activeRudderRad + 5 * DEG_TO_RAD);
              } else if (event.key === "Home" || event.key === "0") {
                event.preventDefault();
                steerManual(0);
              }
            }}
            className={`relative grid size-14 shrink-0 cursor-grab touch-none place-items-center rounded-full border border-cyan-300/30 bg-slate-900/80 shadow-inner select-none active:cursor-grabbing md:size-12 [@media(pointer:coarse)]:size-14 ${FOCUS_RING}`}
          >
            <svg
              viewBox="-26 -26 52 52"
              className="size-12 md:size-11 [@media(pointer:coarse)]:size-12"
              aria-hidden="true"
            >
              <g transform={`rotate(${wheelSpinDeg.toFixed(1)})`}>
                <circle r="16.5" className="fill-none stroke-amber-300/80" strokeWidth="2.6" />
                <circle r="5" className="fill-slate-800 stroke-cyan-300/75" strokeWidth="1.5" />
                {WHEEL_SPOKE_ANGLES.map((deg) => (
                  <g key={deg} transform={`rotate(${deg})`}>
                    <line
                      y1="-5"
                      y2="-23"
                      className={deg === 0 ? "stroke-cyan-300" : "stroke-amber-200/80"}
                      strokeWidth={deg === 0 ? "2.4" : "1.8"}
                      strokeLinecap="round"
                    />
                    <circle
                      cy="-23.2"
                      r={deg === 0 ? "2" : "1.5"}
                      className={deg === 0 ? "fill-cyan-300" : "fill-amber-300/90"}
                    />
                  </g>
                ))}
              </g>
            </svg>
          </div>

          <div className="flex flex-col">
            <span
              data-testid="helm-rudder-readout"
              className="font-mono text-xs font-semibold tabular-nums text-cyan-100"
            >
              {formattedRudder.magnitude}°
              {formattedRudder.side === "center"
                ? ""
                : ` ${t(`side.${formattedRudder.side}Short`)}`}
            </span>
            <button
              type="button"
              data-testid="btn-helm-center"
              onClick={() => steerManual(0)}
              className={`mt-0.5 inline-flex min-h-11 cursor-pointer items-center text-left text-[11px] text-slate-300 transition-colors hover:text-cyan-200 md:min-h-0 md:text-[10px] md:text-slate-400 [@media(pointer:coarse)]:min-h-11 ${FOCUS_RING}`}
            >
              {t("helm.centerBtn")}
            </button>
          </div>
        </div>

        <button
          type="button"
          data-testid="btn-helm-starboard"
          onPointerDown={(event) => startHoldSteer(1, event)}
          onPointerUp={handleSteerPointerUp}
          onPointerCancel={handleSteerPointerCancel}
          onPointerLeave={handleSteerPointerLeave}
          onBlur={handleSteerBlur}
          onKeyDown={handleSteerKeyDown}
          onClick={() => handleSteerClick(1)}
          className={`flex ${TOUCH_BTN_HEIGHT} min-w-11 cursor-pointer touch-none items-center justify-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium select-none transition-colors md:min-w-0 md:px-2 [@media(pointer:coarse)]:min-w-11 ${FOCUS_RING} ${
            stbdActive
              ? "border-cyan-300 bg-cyan-400/25 text-cyan-100 shadow-[0_0_10px_rgba(34,211,238,0.4)]"
              : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
          }`}
        >
          <span>{t("helm.starboardBtn")}</span>
          <kbd className="hidden font-mono text-[10px] text-cyan-200 sm:inline">D</kbd>
        </button>
      </div>

      {/* Right: Novice 1-click actions (Auto-Trim, 1-Click Tack, 1-Click Gybe, Physics Lab) */}
      <div className="flex max-w-full flex-wrap items-center gap-1.5">
        <button
          type="button"
          data-testid="btn-helm-auto-trim"
          aria-pressed={controls.autoTrim}
          onClick={toggleAutoTrim}
          className={`${TOUCH_BTN_HEIGHT} cursor-pointer rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors ${FOCUS_RING} ${
            controls.autoTrim
              ? "border-emerald-400/45 bg-emerald-500/18 text-emerald-100"
              : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
          }`}
        >
          {t("helm.autoTrim")}
        </button>

        <button
          type="button"
          data-testid="btn-helm-tack"
          aria-pressed={tacking}
          onClick={() => toggleOneClickManeuver("tack")}
          className={`${TOUCH_BTN_HEIGHT} cursor-pointer rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors ${FOCUS_RING} ${
            tacking
              ? "animate-pulse border-amber-300 bg-amber-400/25 text-amber-100"
              : "border-cyan-300/30 bg-cyan-400/12 text-cyan-100 hover:bg-cyan-400/22"
          }`}
        >
          {t(tacking ? "helm.tackingActive" : "helm.tackBtn")}
        </button>

        <button
          type="button"
          data-testid="btn-helm-gybe"
          aria-pressed={gybing}
          onClick={() => toggleOneClickManeuver("gybe")}
          className={`${TOUCH_BTN_HEIGHT} cursor-pointer rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors ${FOCUS_RING} ${
            gybing
              ? "animate-pulse border-amber-300 bg-amber-400/25 text-amber-100"
              : "border-sky-300/30 bg-sky-400/12 text-sky-100 hover:bg-sky-400/22"
          }`}
        >
          {t(gybing ? "helm.gybingActive" : "helm.gybeBtn")}
        </button>

        <button
          type="button"
          data-testid="btn-helm-physics-lab"
          aria-pressed={simPanelOpen}
          onClick={onToggleSimPanel}
          className={`${TOUCH_BTN_HEIGHT} cursor-pointer rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors ${FOCUS_RING} ${
            simPanelOpen
              ? "border-cyan-300/45 bg-cyan-400/18 text-cyan-100"
              : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
          }`}
        >
          {t("helm.physicsLab")}
        </button>
      </div>
    </div>
  );
}
