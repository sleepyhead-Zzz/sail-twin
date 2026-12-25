import { useTranslation } from "react-i18next";
import { normalizeLocale } from "@/contracts";
import { computePointPolarMetrics, getVesselProfile } from "@/domain";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { BrandMark } from "../components/BrandMark";
import { BottomDockShell } from "../components/BottomDockShell";
import { FOCUS_RING } from "../components/controls";
import { formatPolarEfficiency } from "../components/telemetry/TelemetryHud";
import { formatBearingWithRef, formatSpeedWithUnit } from "../format";
import { Z_LAYER } from "../layers";
import { switchMode } from "../recording";

export function AudioUnlockInvite() {
  const { t } = useTranslation();
  const audioEnabled = useAppStore((state) => state.audioEnabled);
  const audioStatus = useAppStore((state) => state.audioStatus);
  const audioPromptDismissed = useAppStore((state) => state.audioPromptDismissed);
  const setAudioEnabled = useAppStore((state) => state.setAudioEnabled);
  const dismissAudioPrompt = useAppStore((state) => state.dismissAudioPrompt);

  if (audioEnabled || audioPromptDismissed || audioStatus === "unsupported") return null;

  return (
    <div
      data-testid="audio-unlock-invite"
      className="glass-surface-2 animate-panel-in pointer-events-auto inline-flex items-center gap-1.5 rounded-full py-1 pr-1.5 pl-2.5 text-xs text-slate-100"
    >
      <button
        type="button"
        data-testid="btn-audio-unlock-invite"
        onClick={() => {
          setAudioEnabled(true);
          dismissAudioPrompt();
        }}
        className={`inline-flex cursor-pointer items-center gap-1.5 font-medium text-cyan-100 transition-colors hover:text-white ${FOCUS_RING}`}
      >
        <svg
          viewBox="0 0 16 16"
          className="size-3.5 shrink-0 fill-none stroke-cyan-300"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 6h2.75L8.5 3.25v9.5L5.25 10H2.5z" />
          <path d="M10.75 5.75a3.2 3.2 0 0 1 0 4.5" />
          <path d="M12.75 3.75a6 6 0 0 1 0 8.5" />
        </svg>
        <span>{t("header.audioInvite")}</span>
      </button>
      <button
        type="button"
        data-testid="btn-dismiss-audio-invite"
        aria-label={t("header.audioInviteDismiss")}
        onClick={dismissAudioPrompt}
        className={`grid size-5 cursor-pointer place-items-center rounded-full text-slate-400 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
      >
        ×
      </button>
    </div>
  );
}

export function SceneLoadingPill() {
  const { t } = useTranslation();
  const sceneReady = useAppStore((state) => state.sceneReady);
  if (sceneReady) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="scene-loading-pill"
      className="glass-surface-1 pointer-events-none inline-flex items-center gap-2 rounded-full border-cyan-300/30 px-3.5 py-1.5 text-xs font-medium text-cyan-100"
    >
      <span
        aria-hidden="true"
        className="size-2.5 animate-spin rounded-full border-2 border-cyan-300/30 border-t-cyan-300 motion-reduce:animate-none"
      />
      <span>{t("scene.loading")}</span>
    </div>
  );
}

export function PhysicsEngineStatusPill() {
  const { t } = useTranslation();
  const status = useAppStore((state) => state.physicsEngineStatus);
  if (status !== "loading" && status !== "error") return null;

  if (status === "loading") {
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="physics-status-pill"
        data-status="loading"
        className="glass-surface-1 pointer-events-auto inline-flex items-center gap-2 rounded-full border-cyan-300/30 px-3.5 py-1.5 text-xs font-medium text-cyan-100"
      >
        <span
          aria-hidden="true"
          className="size-2.5 animate-spin rounded-full border-2 border-cyan-300/30 border-t-cyan-300 motion-reduce:animate-none"
        />
        <span>{t("physics.loading")}</span>
      </div>
    );
  }

  return (
    <div
      role="alert"
      data-testid="physics-status-pill"
      data-status="error"
      className="glass-surface-2 pointer-events-auto inline-flex items-center gap-3 rounded-xl border-amber-400/40 px-3.5 py-2 text-xs text-amber-100"
    >
      <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 fill-amber-300" aria-hidden="true">
        <path d="M8 1.5 15 14H1L8 1.5zm-.8 4.2v3.8h1.6V5.7H7.2zm0 5v1.6h1.6v-1.6H7.2z" />
      </svg>
      <span className="font-medium">{t("physics.error")}</span>
      <button
        type="button"
        data-testid="btn-physics-return-replay"
        onClick={() => switchMode("replay")}
        className={`h-6 cursor-pointer rounded-md border border-amber-300/30 bg-amber-400/15 px-2.5 text-[11px] font-medium text-amber-50 transition-colors hover:bg-amber-400/25 ${FOCUS_RING}`}
      >
        {t("physics.returnToReplay")}
      </button>
    </div>
  );
}

/** Ultra-minimal corner telemetry watermark shown in full-bleed Presentation / Kiosk Mode. */
export function PresentationOverlay() {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const magVarRad = useAppStore((state) => state.magneticVariationRad);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const setPresentationMode = useAppStore((state) => state.setPresentationMode);
  const polar = computePointPolarMetrics(frame, getVesselProfile(vesselProfileId));

  return (
    <div
      className={`safe-hud-inset pointer-events-none fixed inset-0 ${Z_LAYER.STAGE} flex flex-col justify-between sm:p-5`}
    >
      <div className="flex items-start justify-between">
        <span className="inline-flex items-center gap-2 text-sm font-semibold tracking-widest text-slate-100/80 text-shadow-md">
          <BrandMark className="size-6" />
          VELA-SIM
        </span>
        <button
          type="button"
          data-testid="btn-exit-presentation"
          onClick={() => setPresentationMode(false)}
          className={`glass-surface-1 pointer-events-auto h-7 cursor-pointer rounded-full px-3 text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-300/40 hover:text-white ${FOCUS_RING}`}
        >
          {t("header.exitPresentation")}
        </button>
      </div>

      <div className="flex justify-start">
        <div
          data-testid="presentation-watermark"
          className="glass-surface-1 pointer-events-none inline-flex items-baseline gap-4 rounded-xl px-4 py-2.5 font-mono tabular-nums"
        >
          <div>
            <span className="block font-sans text-[10px] text-slate-400">{t("hud.speed")}</span>
            <span className="text-xl font-semibold text-slate-50">
              {formatSpeedWithUnit(frame.sogMps, speedUnit, 1, locale)}
            </span>
          </div>
          <div className="h-6 w-px bg-white/10" />
          <div>
            <span className="block font-sans text-[10px] text-slate-400">{t("hud.heading")}</span>
            <span className="text-xl font-semibold text-slate-50">
              {formatBearingWithRef(frame.headingRad, magVarRad, locale)}
            </span>
          </div>
          <div className="h-6 w-px bg-white/10" />
          <div>
            <span className="block font-sans text-[10px] text-slate-400">{t("hud.polarEff")}</span>
            <span className="text-xl font-semibold text-cyan-200">
              {polar.polarEfficiencyPct === null
                ? t("hud.polarNa")
                : formatPolarEfficiency(polar.polarEfficiencyPct)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Bottom bar for Training mode: Tactile Helm + viewport controls & mission status (NEVER RecordBar!). */
export function TrainingBottomBar({
  simPanelOpen,
  onToggleSimPanel,
}: {
  simPanelOpen: boolean;
  onToggleSimPanel: () => void;
}) {
  const { t } = useTranslation();
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const isRecording = useAppStore((state) => state.isRecording);
  return (
    <BottomDockShell
      ariaLabel={t("training.hallTitle")}
      testId="training-bottom-bar"
      simPanelOpen={simPanelOpen}
      onToggleSimPanel={onToggleSimPanel}
      statusSlot={
        <div className="flex min-w-0 items-center gap-2 text-xs text-slate-300">
          {activeMissionId !== null && (
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${isRecording ? "bg-cyan-300" : "bg-emerald-400"}`}
            />
          )}
          <span className="truncate font-medium text-slate-200">
            {activeMissionId !== null
              ? t(`training.mission.${activeMissionId}`)
              : t("training.previewBanner")}
          </span>
        </div>
      }
    />
  );
}
