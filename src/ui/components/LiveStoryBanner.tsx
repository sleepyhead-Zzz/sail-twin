import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { normalizeLocale, type AppLocale, type SpeedUnit } from "@/contracts";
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
  switch (narrative.headlineKey) {
    case "story.headline.calm":
      return t("story.headline.calm");
    case "story.headline.irons":
      return t("story.headline.irons");
    case "story.headline.closeHauled":
      return t("story.headline.closeHauled");
    case "story.headline.beamReach":
      return t("story.headline.beamReach");
    case "story.headline.broadReach":
      return t("story.headline.broadReach");
    default:
      return t("story.headline.running");
  }
}

function formatStoryDetail(
  t: TFunction,
  narrative: SailingNarrative,
  speedUnit: SpeedUnit,
  locale: AppLocale,
): string {
  const p = narrative.params;
  const polarText = p.polarPct === null ? t("hud.polarNa") : `${p.polarPct}%`;
  const tws = formatSpeedWithUnit(p.twsMps, speedUnit, 1, locale);
  const sog = formatSpeedWithUnit(p.sogMps, speedUnit, 1, locale);
  switch (narrative.detailKey) {
    case "story.detail.calm":
      return t("story.detail.calm", { tws });
    case "story.detail.irons":
      return t("story.detail.irons", { noGoDeg: p.noGoDeg });
    case "story.detail.heavyHeel":
      return t("story.detail.heavyHeel", { heelDeg: p.heelDeg, sog });
    case "story.detail.peak":
      return t("story.detail.peak", {
        sog,
        polarText,
        twaDeg: p.twaDeg,
      });
    case "story.detail.good":
      return t("story.detail.good", {
        sog,
        polarText,
        twaDeg: p.twaDeg,
        heelDeg: p.heelDeg,
      });
    case "story.detail.moderate":
      return t("story.detail.moderate", {
        sog,
        polarText,
        twaDeg: p.twaDeg,
      });
    default:
      return t("story.detail.stalled", { sog });
  }
}

function formatStoryHint(t: TFunction, narrative: SailingNarrative): string | null {
  switch (narrative.actionHintKey) {
    case "story.hint.bearAway":
      return t("story.hint.bearAway");
    case "story.hint.easeOrReef":
      return t("story.hint.easeOrReef");
    case "story.hint.trimAndBuildSpeed":
      return t("story.hint.trimAndBuildSpeed");
    case "story.hint.optimizeTrim":
      return t("story.hint.optimizeTrim", { targetUpwindDeg: narrative.params.targetUpwindDeg });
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

  const prevRef = useRef<SailingNarrative | null>(null);
  const initialNarrative = useMemo(
    () => computeNarrativeSnapshot(vesselProfileId, activeCourse, mode, null),
    [vesselProfileId, activeCourse, mode],
  );
  const [narrative, setNarrative] = useState<SailingNarrative>(initialNarrative);

  useEffect(() => {
    const sync = () => {
      const next = computeNarrativeSnapshot(vesselProfileId, activeCourse, mode, prevRef.current);
      prevRef.current = next;
      setNarrative(next);
    };
    sync();
    const timer = setInterval(sync, STORY_POLL_MS);
    return () => clearInterval(timer);
  }, [vesselProfileId, activeCourse, mode]);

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
