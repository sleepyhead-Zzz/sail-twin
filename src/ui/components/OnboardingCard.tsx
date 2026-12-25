import { useTranslation } from "react-i18next";
import { useAppStore } from "@/store";
import { markOnboardingDismissed } from "../onboardingPersistence";
import { switchMode } from "../recording";
import { showcaseTourController } from "../showcaseTour";
import { FOCUS_RING } from "./controls";

export interface OnboardingCardProps {
  readonly isTouch?: boolean;
  readonly onClose: () => void;
}

/**
 * Non-blocking first-visit welcome card anchored cleanly without dimming or covering the 3D boat.
 * Provides 3 direct entry points (30s Showcase w/ audio, Simulation Helm, Replay Explore).
 */
export function OnboardingCard({ isTouch = false, onClose }: OnboardingCardProps) {
  const { t } = useTranslation();

  function dismissOnly() {
    markOnboardingDismissed();
    onClose();
  }

  function startTourWithAudio() {
    markOnboardingDismissed();
    const store = useAppStore.getState();
    store.setAudioEnabled(true);
    store.dismissAudioPrompt();
    onClose();
    showcaseTourController.start();
  }

  function startSimulationHelm() {
    markOnboardingDismissed();
    showcaseTourController.stop();
    onClose();
    switchMode("simulation");
    useAppStore.getState().setLayers({ airflow: true, bowArc: true });
  }

  return (
    <section
      role="region"
      aria-label={t("onboarding.title")}
      data-testid="onboarding-card"
      data-onboarding-open="true"
      className="glass-surface-3 animate-panel-in pointer-events-auto w-[min(22rem,calc(100vw-1.5rem))] rounded-2xl p-3.5 text-slate-100"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-wide text-white">
            {t("onboarding.title")}
          </h2>
          <p className="mt-0.5 text-[11px] leading-snug text-slate-300">
            {t("onboarding.subtitle")}
          </p>
        </div>
        <button
          type="button"
          data-testid="btn-onboarding-close"
          aria-label={t("onboarding.close")}
          onClick={dismissOnly}
          className={`grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
        >
          ×
        </button>
      </div>

      <div className="mt-2.5 space-y-1.5">
        <button
          type="button"
          data-testid="btn-onboarding-tour"
          onClick={startTourWithAudio}
          className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-cyan-300/45 bg-gradient-to-r from-cyan-400/22 via-sky-400/18 to-amber-400/22 px-3 py-2 text-left transition-colors hover:border-amber-300/60 hover:from-cyan-400/30 hover:to-amber-400/30 ${FOCUS_RING}`}
        >
          <svg viewBox="0 0 16 16" className="size-4 shrink-0 fill-amber-300" aria-hidden="true">
            <path d="M8 1.2 9.6 5.6 14 7.2 9.6 8.8 8 13.2 6.4 8.8 2 7.2 6.4 5.6Z" />
            <circle cx="12.8" cy="3.2" r="1.1" />
          </svg>
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-semibold text-cyan-50">
              {t("onboarding.tourTitle")}
            </span>
            <span className="block text-[11px] leading-snug text-slate-300">
              {t("onboarding.tourDesc")}
            </span>
          </span>
        </button>

        <button
          type="button"
          data-testid="btn-onboarding-sim"
          onClick={startSimulationHelm}
          className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-white/12 bg-white/[0.06] px-3 py-2 text-left transition-colors hover:border-cyan-300/40 hover:bg-white/10 ${FOCUS_RING}`}
        >
          <svg
            viewBox="0 0 16 16"
            className="size-4 shrink-0 fill-none stroke-cyan-300"
            strokeWidth="1.4"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="5" />
            <circle cx="8" cy="8" r="1.5" />
            <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
          </svg>
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-semibold text-slate-100">
              {t("onboarding.simTitle")}
            </span>
            <span className="block text-[11px] leading-snug text-slate-400">
              {t("onboarding.simDesc")}
            </span>
          </span>
        </button>

        <button
          type="button"
          data-testid="btn-onboarding-explore"
          onClick={dismissOnly}
          className={`flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-left transition-colors hover:bg-white/[0.08] ${FOCUS_RING}`}
        >
          <svg
            viewBox="0 0 16 16"
            className="size-4 shrink-0 fill-none stroke-slate-300"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="8" cy="8" r="6" />
            <path d="M6.8 5.6 11 8l-4.2 2.4z" />
          </svg>
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-semibold text-slate-200">
              {t("onboarding.exploreTitle")}
            </span>
            <span className="block text-[11px] leading-snug text-slate-400">
              {t("onboarding.exploreDesc")}
            </span>
          </span>
        </button>
      </div>

      <p
        data-testid="onboarding-camera-hint"
        className="mt-2.5 border-t border-white/10 pt-2 text-center text-[10px] text-slate-400"
      >
        {t(isTouch ? "onboarding.hintTouch" : "onboarding.hintDesktop")}
      </p>
    </section>
  );
}
