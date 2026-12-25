import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { RAD_TO_DEG, normalizeLocale, type AppLocale, type SpeedUnit } from "@/contracts";
import {
  computePointPolarMetrics,
  evaluateSailingNarrative,
  getVesselProfile,
  type SailingNarrative,
} from "@/domain";
import { telemetryChannel, useAppStore } from "@/store";
import { formatSpeedWithUnit } from "../format";

const STORY_POLL_MS = 500;

function formatStoryHeadline(t: TFunction, narrative: SailingNarrative): string {
  switch (narrative.headlineCode) {
    case "calm":
      return t("story.headline.calm");
    case "irons":
      return t("story.headline.irons");
    case "close-hauled":
      return t("story.headline.closeHauled");
    case "beam-reach":
      return t("story.headline.beamReach");
    case "broad-reach":
      return t("story.headline.broadReach");
    case "running":
      return t("story.headline.running");
  }
}

function formatStoryDetail(
  t: TFunction,
  narrative: SailingNarrative,
  speedUnit: SpeedUnit,
  locale: AppLocale,
): string {
  const m = narrative.metrics;
  const polarText = m.polarPct === null ? t("hud.polarNa") : `${m.polarPct}%`;
  const tws = formatSpeedWithUnit(m.twsMps, speedUnit, 1, locale);
  const sog = formatSpeedWithUnit(m.sogMps, speedUnit, 1, locale);
  const twaDeg = Math.round(m.absTwaRad * RAD_TO_DEG);
  const heelDeg = Math.round(m.absHeelRad * RAD_TO_DEG);
  const noGoDeg = Math.round(m.noGoRad * RAD_TO_DEG);
  switch (narrative.detailCode) {
    case "calm":
      return t("story.detail.calm", { tws });
    case "irons":
      return t("story.detail.irons", { noGoDeg });
    case "heavy-heel":
      return t("story.detail.heavyHeel", { heelDeg, sog });
    case "peak":
      return t("story.detail.peak", {
        sog,
        polarText,
        twaDeg,
      });
    case "good":
      return t("story.detail.good", {
        sog,
        polarText,
        twaDeg,
        heelDeg,
      });
    case "moderate":
      return t("story.detail.moderate", {
        sog,
        polarText,
        twaDeg,
      });
    case "stalled":
      return t("story.detail.stalled", { sog });
  }
}

function formatStoryHint(t: TFunction, narrative: SailingNarrative): string | null {
  switch (narrative.actionHintCode) {
    case "bear-away":
      return t("story.hint.bearAway");
    case "ease-or-reef":
      return t("story.hint.easeOrReef");
    case "trim-and-build-speed":
      return t("story.hint.trimAndBuildSpeed");
    case "optimize-trim":
      return t("story.hint.optimizeTrim", {
        targetUpwindDeg: Math.round(narrative.metrics.targetUpwindRad * RAD_TO_DEG),
      });
    default:
      return null;
  }
}

function statusDotClass(narrative: SailingNarrative): string {
  if (narrative.pointOfSail === "irons" || narrative.efficiencyTier === "stalled") {
    return "bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.75)]";
  }
  if (narrative.heelStatus === "heavy") {
    return "bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)]";
  }
  if (narrative.efficiencyTier === "peak") {
    return "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]";
  }
  return "bg-cyan-300 shadow-[0_0_8px_rgba(103,232,249,0.65)]";
}

function computeNarrativeSnapshot(
  vesselProfileId: ReturnType<typeof useAppStore.getState>["vesselProfileId"],
  activeCourse: ReturnType<typeof useAppStore.getState>["activeCourse"],
  mode: ReturnType<typeof useAppStore.getState>["mode"],
  previous: SailingNarrative | null,
): SailingNarrative {
  const frame = telemetryChannel.getLiveFrame();
  const vessel = getVesselProfile(vesselProfileId);
  const polar = computePointPolarMetrics(frame, vessel);
  return evaluateSailingNarrative(frame, vessel, polar, activeCourse, mode, previous);
}

/**
 * America's Cup broadcast commentary banner floating cleanly above the bottom dock.
 * Polls `evaluateSailingNarrative` at ~2 Hz with hysteresis to keep commentary smooth and readable.
 */
export function LiveStoryBanner() {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const mode = useAppStore((state) => state.mode);
  const vesselProfileId = useAppStore((state) => state.vesselProfileId);
  const activeCourse = useAppStore((state) => state.activeCourse);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const showcaseTourActive = useAppStore((state) => state.showcaseTourActive);
  const playbackPlaying = useAppStore((state) => state.playback.isPlaying);
  const playbackTimeSec = useAppStore((state) => state.playback.timeSec);
  const seekGeneration = useAppStore((state) => state.playback.seekGeneration);
  const pollPaused = showcaseTourActive || (mode === "replay" && !playbackPlaying);

  const prevRef = useRef<SailingNarrative | null>(null);
  const initialNarrative = useMemo(
    () => computeNarrativeSnapshot(vesselProfileId, activeCourse, mode, null),
    [vesselProfileId, activeCourse, mode],
  );
  const [narrative, setNarrative] = useState<SailingNarrative>(initialNarrative);

  useEffect(() => {
    if (showcaseTourActive) return;
    const sync = () => {
      const next = computeNarrativeSnapshot(vesselProfileId, activeCourse, mode, prevRef.current);
      prevRef.current = next;
      setNarrative(next);
    };
    sync();
    if (pollPaused) return;
    const timer = setInterval(sync, STORY_POLL_MS);
    return () => clearInterval(timer);
  }, [
    vesselProfileId,
    activeCourse,
    mode,
    showcaseTourActive,
    pollPaused,
    playbackTimeSec,
    seekGeneration,
  ]);

  if (showcaseTourActive) return null;

  const headline = formatStoryHeadline(t, narrative);
  const detail = formatStoryDetail(t, narrative, speedUnit, locale);
  const hint = formatStoryHint(t, narrative);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t("story.region")}
      data-testid="live-story-banner"
      data-point-of-sail={narrative.pointOfSail}
      className="glass-surface-1 pointer-events-none flex max-w-3xl flex-wrap items-center justify-center gap-x-2.5 gap-y-1 rounded-full px-3.5 py-1.5 text-xs text-slate-100"
    >
      <span className="inline-flex items-center gap-1.5 font-semibold whitespace-nowrap text-white">
        <span
          aria-hidden="true"
          className={`size-2 shrink-0 rounded-full ${statusDotClass(narrative)}`}
        />
        <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200">
          {t(`story.tack.${narrative.tackSide}`)}
        </span>
        <span>{headline}</span>
      </span>

      <span className="text-[11px] text-slate-300">{detail}</span>

      {hint && (
        <span
          data-testid="live-story-hint"
          className="rounded-full border border-amber-300/35 bg-amber-400/15 px-2 py-0.5 text-[11px] font-medium text-amber-100"
        >
          {hint}
        </span>
      )}
    </div>
  );
}
