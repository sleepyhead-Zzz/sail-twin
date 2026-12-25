import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type {
  CoachingCue,
  MissionDifficulty,
  MissionId,
  MissionObjectiveProgress,
  MissionScorecard,
} from "@/contracts";
import { MISSION_IDS, getMissionSpec } from "@/domain";
import { useAppStore } from "@/store";
import { formatClock } from "../format";
import { trainingController } from "../trainingController";
import { FOCUS_RING } from "./controls";

type ObjectiveI18nKey =
  | "training.obj.completeTacks"
  | "training.obj.completeGybes"
  | "training.obj.maintainPace"
  | "training.obj.crossStartGate"
  | "training.obj.roundWindward"
  | "training.obj.roundLeeward"
  | "training.obj.crossFinishGate"
  | "training.obj.heavyWeatherControl"
  | "training.obj.enterHarborChannel"
  | "training.obj.roundBasinMark"
  | "training.obj.approachBerthGate";

const OBJECTIVE_KEY_MAP: Readonly<Record<string, ObjectiveI18nKey>> = {
  "training.obj.completeTacks": "training.obj.completeTacks",
  "training.obj.completeGybes": "training.obj.completeGybes",
  "training.obj.maintainPace": "training.obj.maintainPace",
  "training.obj.crossStartGate": "training.obj.crossStartGate",
  "training.obj.roundWindward": "training.obj.roundWindward",
  "training.obj.roundLeeward": "training.obj.roundLeeward",
  "training.obj.crossFinishGate": "training.obj.crossFinishGate",
  "training.obj.heavyWeatherControl": "training.obj.heavyWeatherControl",
  "training.obj.enterHarborChannel": "training.obj.enterHarborChannel",
  "training.obj.roundBasinMark": "training.obj.roundBasinMark",
  "training.obj.approachBerthGate": "training.obj.approachBerthGate",
};

export function resolveObjectiveLabelKey(raw: string): ObjectiveI18nKey | null {
  return OBJECTIVE_KEY_MAP[raw] ?? null;
}

function difficultyBadgeClass(diff: MissionDifficulty): string {
  switch (diff) {
    case "beginner":
      return "border-emerald-400/35 bg-emerald-500/15 text-emerald-200";
    case "intermediate":
      return "border-cyan-300/35 bg-cyan-400/15 text-cyan-100";
    case "advanced":
      return "border-amber-400/40 bg-amber-500/15 text-amber-200";
  }
}

function cueToneClass(cue: CoachingCue): string {
  switch (cue.severity) {
    case "alert":
      return "border-red-400/40 bg-red-500/20 text-red-100";
    case "warn":
      return "border-amber-400/40 bg-amber-500/15 text-amber-100";
    default:
      return "border-cyan-300/30 bg-cyan-400/15 text-cyan-100";
  }
}

function bestScoreForMission(
  history: readonly MissionScorecard[],
  missionId: MissionId,
): MissionScorecard | null {
  let best: MissionScorecard | null = null;
  for (const card of history) {
    if (card.missionId !== missionId) continue;
    if (best === null || card.totalScore > best.totalScore) {
      best = card;
    }
  }
  return best;
}

function MissionSelectionHall({ onClose, canClose }: { onClose: () => void; canClose: boolean }) {
  const { t } = useTranslation();
  const scorecardHistory = useAppStore((state) => state.scorecardHistory);
  const [coachGhost, setCoachGhost] = useState(() => trainingController.getUseCoachGhost());

  return (
    <section
      data-testid="training-mission-hall"
      aria-label={t("training.hallTitle")}
      className="pointer-events-auto flex max-h-[calc(100%-1rem)] w-[min(34rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-white/15 bg-slate-950/88 text-slate-100 shadow-2xl backdrop-blur-xl"
    >
      <header className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold text-slate-50">{t("training.hallTitle")}</h2>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
            <input
              type="checkbox"
              data-testid="toggle-coach-ghost"
              checked={coachGhost}
              onChange={(event) => {
                const next = event.currentTarget.checked;
                setCoachGhost(next);
                trainingController.setUseCoachGhost(next);
              }}
              className="size-3.5 accent-cyan-300"
            />
            <span>{t("training.chaseCoachGhost")}</span>
          </label>
        </div>
        {canClose && (
          <button
            type="button"
            data-testid="btn-close-mission-hall"
            aria-label={t("training.closeHall")}
            onClick={onClose}
            className={`grid size-7 cursor-pointer place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
          >
            ×
          </button>
        )}
      </header>

      <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {MISSION_IDS.map((missionId) => {
          const spec = getMissionSpec(missionId);
          const best = bestScoreForMission(scorecardHistory, missionId);
          return (
            <li
              key={missionId}
              data-testid={`mission-card-${missionId}`}
              className="rounded-xl border border-white/10 bg-white/[0.03] p-3 transition-colors hover:border-cyan-300/35"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-slate-100">
                      {t(`training.mission.${missionId}`)}
                    </span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${difficultyBadgeClass(spec.difficulty)}`}
                    >
                      {t(`training.difficulty.${spec.difficulty}`)}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {t(`course.presetName.${spec.coursePresetId}`)} · {spec.vesselProfileId}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                    {t(`training.missionDesc.${missionId}`)}
                  </p>
                </div>

                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <button
                    type="button"
                    data-testid={`btn-start-mission-${missionId}`}
                    onClick={() =>
                      trainingController.startMission(missionId, { useCoachGhost: coachGhost })
                    }
                    className={`h-7 cursor-pointer rounded-lg bg-cyan-300 px-3 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-200 ${FOCUS_RING}`}
                  >
                    {t("training.startMission")}
                  </button>
                  <span className="font-mono text-[10px] tabular-nums text-slate-400">
                    {best
                      ? t("training.bestScore", {
                          score: best.totalScore.toFixed(1),
                          grade: best.grade,
                        })
                      : t("training.noAttempts")}
                  </span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function TrainingMissionPanel() {
  const { t } = useTranslation();
  const mode = useAppStore((state) => state.mode);
  const activeMissionId = useAppStore((state) => state.activeMissionId);
  const missionStatus = useAppStore((state) => state.missionStatus);
  const trainingPanelOpen = useAppStore((state) => state.trainingPanelOpen);
  const setTrainingPanelOpen = useAppStore((state) => state.setTrainingPanelOpen);

  const runtime = useSyncExternalStore(
    trainingController.subscribe,
    trainingController.getRuntime,
    trainingController.getRuntime,
  );

  // Drive pure mission state machine at 12Hz while a training run is active.
  useEffect(() => {
    if (mode !== "training" || activeMissionId === null) return;
    if (missionStatus !== "running" && missionStatus !== "completed") return;
    const interval = setInterval(() => {
      trainingController.tickMission();
    }, 1000 / 12);
    return () => clearInterval(interval);
  }, [mode, activeMissionId, missionStatus]);

  const showHall = trainingPanelOpen || (mode === "training" && activeMissionId === null);

  if (showHall) {
    return (
      <MissionSelectionHall
        canClose={trainingPanelOpen || activeMissionId !== null}
        onClose={() => setTrainingPanelOpen(false)}
      />
    );
  }

  if (mode !== "training" || activeMissionId === null) return null;

  const spec = runtime?.spec ?? getMissionSpec(activeMissionId);
  const objectives: readonly MissionObjectiveProgress[] =
    runtime?.objectives ?? spec.objectives.map((o) => ({ ...o, completed: false }));
  const progressPct = Math.round((runtime?.progressRatio ?? 0) * 100);
  const penaltyPoints = runtime?.penalties.reduce((sum, p) => sum + p.points, 0) ?? 0;
  const cues = runtime?.coachingCues ?? [];
  const completed = runtime?.completed ?? missionStatus === "completed";

  return (
    <section
      data-testid="training-mission-hud"
      aria-label={t(`training.mission.${activeMissionId}`)}
      className="pointer-events-auto flex w-80 flex-col gap-2 rounded-xl border border-white/10 bg-slate-950/78 p-3 text-slate-100 shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold text-slate-100">
            {t(`training.mission.${activeMissionId}`)}
          </div>
          <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px] tabular-nums text-slate-400">
            <span>
              {t("training.elapsed")} {formatClock(runtime?.elapsedSec ?? 0)}
            </span>
            <span>·</span>
            <span className={penaltyPoints > 0 ? "text-amber-300" : "text-slate-400"}>
              {t("training.penaltiesCount")}:{" "}
              {penaltyPoints > 0 ? t("training.penaltyDeduct", { points: penaltyPoints }) : "0"}
            </span>
          </div>
        </div>
        <span className="font-mono text-xs font-semibold tabular-nums text-cyan-200">
          {progressPct}%
        </span>
      </div>

      <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full rounded-full transition-all ${completed ? "bg-emerald-400" : "bg-cyan-300"}`}
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <ul data-testid="training-objectives" className="space-y-1">
        {objectives.map((obj) => {
          const key = resolveObjectiveLabelKey(obj.labelKey);
          return (
            <li
              key={obj.id}
              data-testid={`objective-${obj.id}`}
              data-completed={obj.completed ? "true" : "false"}
              className="flex items-center justify-between gap-2 text-[11px]"
            >
              <span className="flex items-center gap-1.5 truncate">
                <span
                  className={`inline-grid size-3.5 shrink-0 place-items-center rounded-full text-[9px] font-bold ${
                    obj.completed
                      ? "bg-emerald-400 text-slate-950"
                      : "border border-white/25 text-transparent"
                  }`}
                >
                  ✓
                </span>
                <span className={obj.completed ? "text-emerald-200" : "text-slate-200"}>
                  {key ? t(key) : obj.labelKey}
                </span>
              </span>
              {obj.targetValue !== undefined && (
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-slate-400">
                  {obj.currentValue ?? 0}/{obj.targetValue}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      {cues.length > 0 && (
        <div className="space-y-1">
          {cues.map((cue) => (
            <div
              key={cue.id}
              role="status"
              data-testid={`coaching-cue-${cue.code}`}
              className={`flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-[11px] font-medium ${cueToneClass(cue)}`}
            >
              <span>{t(`training.cue.${cue.code}`)}</span>
              {cue.value !== undefined && (
                <span className="shrink-0 font-mono text-[10px] tabular-nums">{cue.value}</span>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center gap-1.5 pt-0.5">
        <button
          type="button"
          data-testid="btn-finish-mission"
          onClick={() => void trainingController.finishMission()}
          className={`h-7 flex-1 cursor-pointer rounded-lg px-2.5 text-xs font-semibold transition-colors ${FOCUS_RING} ${
            completed
              ? "bg-emerald-400 text-slate-950 hover:bg-emerald-300"
              : "bg-cyan-300/20 text-cyan-100 ring-1 ring-cyan-300/40 hover:bg-cyan-300/30"
          }`}
        >
          {t("training.finishAndScore")}
        </button>
        <button
          type="button"
          data-testid="btn-restart-mission"
          onClick={() => trainingController.restartMission()}
          className={`h-7 cursor-pointer rounded-lg bg-white/5 px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
        >
          {t("training.restartMission")}
        </button>
        <button
          type="button"
          data-testid="btn-open-mission-hall"
          onClick={() => setTrainingPanelOpen(true)}
          className={`h-7 cursor-pointer rounded-lg bg-white/5 px-2 text-xs font-medium text-slate-300 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
        >
          {t("training.openHall")}
        </button>
      </div>
    </section>
  );
}
