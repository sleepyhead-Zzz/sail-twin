import { useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { exportScorecardHtml, exportScorecardJson } from "@/adapters";
import {
  DEFAULT_COURSE_SPEC,
  RAD_TO_DEG,
  normalizeLocale,
  type AppLocale,
  type CourseSpec,
  type MissionGrade,
  type MissionScorecard,
  type SpeedUnit,
} from "@/contracts";
import { COURSE_PRESETS, computeVoyageAnalytics, getVesselProfile } from "@/domain";
import { useAppStore } from "@/store";
import { formatClock, formatDuration, formatMeters } from "../format";
import { createReportLocalizer } from "../i18n/reportLocalizer";
import { resolveCollisionTargetLabel, resolveGradeLabel } from "../i18n/sharedLabels";
import { useSafeDialogBackdrop } from "../layers";
import { trainingController } from "../trainingController";
import { formatPolarEfficiency } from "./TelemetryHud";
import { resolveObjectiveLabelKey } from "./TrainingMissionPanel";
import { FOCUS_RING } from "./controls";

type DimensionI18nKey =
  | "scorecard.dim.courseCompletion"
  | "scorecard.dim.polarEfficiency"
  | "scorecard.dim.vmgTactics"
  | "scorecard.dim.safetyTrim"
  | "scorecard.dim.maneuverQuality";

const DIMENSION_KEY_MAP: Readonly<Record<string, DimensionI18nKey>> = {
  "scorecard.dim.courseCompletion": "scorecard.dim.courseCompletion",
  "scorecard.dim.polarEfficiency": "scorecard.dim.polarEfficiency",
  "scorecard.dim.vmgTactics": "scorecard.dim.vmgTactics",
  "scorecard.dim.safetyTrim": "scorecard.dim.safetyTrim",
  "scorecard.dim.maneuverQuality": "scorecard.dim.maneuverQuality",
};

function gradeBadgeClass(grade: MissionGrade): string {
  switch (grade) {
    case "S":
      return "border-emerald-300/60 bg-emerald-400/20 text-emerald-200";
    case "A":
      return "border-cyan-300/60 bg-cyan-400/20 text-cyan-100";
    case "B":
      return "border-sky-300/50 bg-sky-400/20 text-sky-100";
    case "C":
      return "border-amber-300/50 bg-amber-400/20 text-amber-100";
    default:
      return "border-red-400/50 bg-red-500/20 text-red-100";
  }
}

function resolveScorecardCourse(
  courseId: string,
  activeCourse: CourseSpec,
  customCourses: readonly CourseSpec[],
): CourseSpec | null {
  if (activeCourse.id === courseId) return activeCourse;
  return (
    customCourses.find((c) => c.id === courseId) ??
    Object.values(COURSE_PRESETS).find((c) => c.id === courseId) ??
    (DEFAULT_COURSE_SPEC.id === courseId ? DEFAULT_COURSE_SPEC : null)
  );
}

/** Builds a self-contained offline HTML5 printable scorecard report using the linked run dataset. */
export function buildScorecardHtmlReport(
  scorecard: MissionScorecard,
  locale: AppLocale,
  missionTitle?: string,
  speedUnit?: SpeedUnit,
): string {
  const state = useAppStore.getState();
  const linked = scorecard.datasetId
    ? (state.datasetRegistry.find((d) => d.meta.id === scorecard.datasetId) ?? null)
    : null;
  const vessel = getVesselProfile(scorecard.vesselProfileId);
  const analytics = linked ? computeVoyageAnalytics(linked, vessel) : null;
  const course = resolveScorecardCourse(
    scorecard.courseId,
    state.activeCourse,
    state.customCourses,
  );
  return exportScorecardHtml(scorecard, linked, analytics, createReportLocalizer(locale), {
    course,
    speedUnit: speedUnit ?? state.speedUnit,
    ...(missionTitle !== undefined ? { missionTitle } : {}),
  });
}

function triggerFileDownload(content: string, mimeType: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function downloadScorecardHtml(
  scorecard: MissionScorecard,
  locale: AppLocale,
  missionTitle?: string,
  speedUnit?: SpeedUnit,
): void {
  const html = buildScorecardHtmlReport(scorecard, locale, missionTitle, speedUnit);
  const stamp = new Date(scorecard.completedAtMs).toISOString().replaceAll(":", "-").slice(0, 19);
  triggerFileDownload(
    html,
    "text/html;charset=utf-8",
    `vela-scorecard-${scorecard.missionId}-${stamp}.html`,
  );
}

export function downloadScorecardJson(scorecard: MissionScorecard): void {
  const json = exportScorecardJson(scorecard);
  const stamp = new Date(scorecard.completedAtMs).toISOString().replaceAll(":", "-").slice(0, 19);
  triggerFileDownload(
    json,
    "application/json",
    `vela-scorecard-${scorecard.missionId}-${stamp}.json`,
  );
}

export function ScorecardModal() {
  const { t, i18n } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const open = useAppStore((state) => state.scorecardModalOpen);
  const setOpen = useAppStore((state) => state.setScorecardModalOpen);
  const scorecard = useAppStore((state) => state.activeScorecard);
  const datasetRegistry = useAppStore((state) => state.datasetRegistry);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const activeCourse = useAppStore((state) => state.activeCourse);
  const customCourses = useAppStore((state) => state.customCourses);
  const handleClose = useCallback(() => setOpen(false), [setOpen]);
  const backdropHandlers = useSafeDialogBackdrop(handleClose);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open, scorecard]);

  const linkedDataset = useMemo(() => {
    if (!scorecard?.datasetId) return null;
    return datasetRegistry.find((d) => d.meta.id === scorecard.datasetId) ?? null;
  }, [scorecard, datasetRegistry]);

  const maneuvers = useMemo(() => {
    if (!scorecard || !linkedDataset || linkedDataset.frames.length < 2) return [];
    return computeVoyageAnalytics(linkedDataset, getVesselProfile(scorecard.vesselProfileId))
      .maneuvers;
  }, [scorecard, linkedDataset]);

  if (!open || !scorecard) return null;

  const locale = normalizeLocale(i18n.language);
  const missionTitle = t(`training.mission.${scorecard.missionId}`);
  const isComplete = scorecard.completionStatus === "completed";
  const scorecardCourse = resolveScorecardCourse(scorecard.courseId, activeCourse, customCourses);

  return (
    <dialog
      ref={dialogRef}
      data-testid="scorecard-modal"
      aria-modal="true"
      aria-labelledby="scorecard-title"
      onClose={handleClose}
      {...backdropHandlers}
      className="pointer-events-auto m-auto w-[min(46rem,calc(100vw-2rem))] rounded-2xl border border-white/15 bg-slate-950/92 text-slate-100 shadow-2xl backdrop-blur-xl backdrop:bg-slate-950/60"
    >
      <div className="flex max-h-[calc(100dvh-4rem)] flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-3">
          <div>
            <h2 id="scorecard-title" className="text-sm font-semibold text-slate-50">
              {t("scorecard.title")} · {missionTitle}
            </h2>
            <span
              data-testid="scorecard-status"
              className={`mt-0.5 inline-block text-xs font-medium ${
                isComplete ? "text-emerald-300" : "text-amber-300"
              }`}
            >
              {t(isComplete ? "scorecard.completed" : "scorecard.incomplete")}
            </span>
          </div>
          <button
            type="button"
            data-testid="btn-scorecard-close"
            aria-label={t("scorecard.close")}
            onClick={() => setOpen(false)}
            className={`grid size-8 cursor-pointer place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
          >
            ×
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-white/[0.04] p-4">
            <div className="flex items-center gap-4">
              <div
                data-testid="scorecard-grade"
                className={`grid min-w-16 place-items-center rounded-xl border px-3 py-2 font-mono text-2xl font-bold ${gradeBadgeClass(scorecard.grade)}`}
              >
                {resolveGradeLabel(scorecard.grade, locale)}
              </div>
              <div>
                <div
                  data-testid="scorecard-total-score"
                  className="font-mono text-3xl leading-none font-bold tabular-nums text-slate-50"
                >
                  {scorecard.totalScore.toFixed(1)}
                  <span className="ml-1 text-sm font-normal text-slate-400">/ 100</span>
                </div>
                <div className="mt-1 flex gap-3 font-mono text-xs tabular-nums text-slate-400">
                  <span>{t("scorecard.baseScore", { score: scorecard.baseScore.toFixed(1) })}</span>
                  <span className={scorecard.totalPenaltyPoints > 0 ? "text-amber-300" : ""}>
                    {t("scorecard.penaltyTotal", { points: scorecard.totalPenaltyPoints })}
                  </span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-5 gap-y-1 font-mono text-xs tabular-nums">
              <div className="text-slate-400">
                {t("analytics.kpiDuration")}
                {t("common.colon")}
                <span className="text-slate-100">
                  {formatDuration(scorecard.durationSec, locale)}
                </span>
              </div>
              <div className="text-slate-400">
                {t("analytics.kpiDistance")}
                {t("common.colon")}
                <span className="text-slate-100">{formatMeters(scorecard.distanceM, locale)}</span>
              </div>
              <div className="text-slate-400">
                {t("analytics.kpiAvgPolar")}
                {t("common.colon")}
                <span className="text-slate-100">
                  {scorecard.meanPolarEfficiencyPct === null
                    ? t("hud.polarNa")
                    : formatPolarEfficiency(scorecard.meanPolarEfficiencyPct)}
                </span>
              </div>
              <div className="text-slate-400">
                {t("analytics.kpiMaxHeel")}
                {t("common.colon")}
                <span className="text-slate-100">
                  {(scorecard.maxAbsRollRad * RAD_TO_DEG).toFixed(1)}°
                </span>
              </div>
            </div>
          </div>

          <section>
            <h3 className="mb-2 text-xs font-semibold text-slate-300">
              {t("scorecard.dimensions")}
            </h3>
            <div className="space-y-2">
              {scorecard.dimensions.map((dim) => {
                const key = DIMENSION_KEY_MAP[dim.labelKey];
                return (
                  <div key={dim.id} className="space-y-1">
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="text-slate-200">
                        {key ? t(key) : dim.labelKey}{" "}
                        <span className="font-mono text-[10px] text-slate-400">
                          ({dim.weightPct}%)
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-cyan-200">
                        {dim.score.toFixed(1)}
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-cyan-300"
                        style={{ width: `${Math.max(0, Math.min(100, dim.score))}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="grid gap-4 md:grid-cols-2">
            <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <h3 className="mb-2 text-xs font-semibold text-slate-300">
                {t("training.objectives")}
              </h3>
              <ul className="space-y-1.5 text-xs">
                {scorecard.objectives.map((obj) => {
                  const key = resolveObjectiveLabelKey(obj.labelKey);
                  return (
                    <li key={obj.id} className="flex items-center justify-between gap-2">
                      <span className={obj.completed ? "text-emerald-200" : "text-slate-400"}>
                        {obj.completed ? "✓ " : "○ "}
                        {key ? t(key) : obj.labelKey}
                      </span>
                      {obj.targetValue !== undefined && (
                        <span className="font-mono text-[11px] tabular-nums text-slate-400">
                          {obj.currentValue ?? 0}/{obj.targetValue}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <h3 className="mb-2 text-xs font-semibold text-slate-300">
                {t("scorecard.penalties")}
              </h3>
              {scorecard.penalties.length === 0 ? (
                <p className="text-xs text-emerald-300/90">{t("scorecard.noPenalties")}</p>
              ) : (
                <ul data-testid="scorecard-penalties" className="space-y-1.5 text-xs">
                  {scorecard.penalties.map((pen) => {
                    const targetLabel = pen.targetId
                      ? resolveCollisionTargetLabel(pen.kind, pen.targetId, scorecardCourse, locale)
                      : "";
                    return (
                      <li
                        key={pen.id}
                        className="flex items-center justify-between gap-2 rounded-md bg-amber-500/10 px-2 py-1"
                      >
                        <span className="truncate text-amber-100">
                          {t(`training.penaltyKind.${pen.kind}`)}
                          {targetLabel ? ` · ${targetLabel}` : ""}{" "}
                          <span className="font-mono text-[10px] text-amber-200/80">
                            @{formatClock(pen.timestampSec)}
                          </span>
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[11px] text-amber-300">
                            −{pen.points}
                          </span>
                          {linkedDataset && (
                            <button
                              type="button"
                              data-testid={`btn-penalty-inspect-${pen.id}`}
                              onClick={() =>
                                trainingController.inspectScorecardInReplay(
                                  scorecard,
                                  Math.max(0, pen.timestampSec - 2),
                                )
                              }
                              className={`h-5 cursor-pointer rounded bg-white/10 px-1.5 text-[10px] text-slate-100 hover:bg-white/20 ${FOCUS_RING}`}
                            >
                              {t("scorecard.jumpToReplay")}
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          {maneuvers.length > 0 && (
            <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <h3 className="mb-2 text-xs font-semibold text-slate-300">
                {t("scorecard.maneuvers")}
              </h3>
              <ul className="space-y-1 text-xs">
                {maneuvers.slice(0, 8).map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-2">
                    <span>
                      {t(m.kind === "tack" ? "analytics.maneuverTack" : "analytics.maneuverGybe")}{" "}
                      <span className="font-mono text-[11px] text-slate-400">
                        @{formatClock(m.timestampSec)}
                      </span>
                    </span>
                    <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                      <span className="text-amber-200">−{m.speedLossPct.toFixed(1)}%</span>
                      <button
                        type="button"
                        onClick={() =>
                          trainingController.inspectScorecardInReplay(
                            scorecard,
                            Math.max(0, m.timestampSec - 2),
                          )
                        }
                        className={`h-5 cursor-pointer rounded bg-white/10 px-1.5 text-[10px] text-slate-100 hover:bg-white/20 ${FOCUS_RING}`}
                      >
                        {t("scorecard.jumpToReplay")}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 px-5 py-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="btn-scorecard-retry"
              onClick={() => trainingController.startMission(scorecard.missionId)}
              className={`h-8 cursor-pointer rounded-lg bg-cyan-300 px-3 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-200 ${FOCUS_RING}`}
            >
              {t("scorecard.retryMission")}
            </button>
            <button
              type="button"
              data-testid="btn-scorecard-debrief"
              disabled={!linkedDataset}
              onClick={() => trainingController.inspectScorecardInReplay(scorecard, 0)}
              className={`h-8 cursor-pointer rounded-lg bg-white/10 px-3 text-xs font-medium text-slate-100 transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS_RING}`}
            >
              {t("scorecard.debriefReplay")}
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="btn-scorecard-export-html"
              onClick={() => downloadScorecardHtml(scorecard, locale, missionTitle, speedUnit)}
              className={`h-8 cursor-pointer rounded-lg border border-cyan-300/35 bg-cyan-400/15 px-3 text-xs font-medium text-cyan-100 transition-colors hover:bg-cyan-400/25 ${FOCUS_RING}`}
            >
              {t("scorecard.printReport")}
            </button>
            <button
              type="button"
              data-testid="btn-scorecard-export-json"
              onClick={() => downloadScorecardJson(scorecard)}
              className={`h-8 cursor-pointer rounded-lg bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
            >
              {t("scorecard.exportJson")}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}
