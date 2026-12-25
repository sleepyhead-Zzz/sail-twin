import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  normalizeLocale,
  resolveCourseName,
  resolveMarkLabel,
  type AppLocale,
  type CourseMarkSpec,
  type CourseSpec,
  type RoundingDirection,
} from "@/contracts";
import {
  BUILTIN_COURSE_PRESET_IDS,
  getCoursePreset,
  getVesselProfile,
  resolveCourseResetPose,
} from "@/domain";
import { collisionChannel, useAppStore } from "@/store";
import { i18next } from "../i18n";
import { useSafeDialogBackdrop } from "../layers";
import { restartTrackAt, switchMode } from "../recording";
import { persistCustomCourse, removeCustomCourse } from "../voyageLibrary";
import { FOCUS_RING } from "./controls";

let customCourseCounter = 0;

/** Creates a shallow editable draft cloned from any preset or saved course. */
export function createEditableCourseDraft(course: CourseSpec, locale?: AppLocale): CourseSpec {
  return {
    ...course,
    name: locale ? resolveCourseName(course, locale) : course.name,
    marks: course.marks.map((mark) => ({
      ...mark,
      label: locale ? resolveMarkLabel(mark, locale) : mark.label,
    })),
    obstacles: course.obstacles.map((obs) => ({ ...obs })),
  };
}

/** Appends a new custom buoy mark to a course draft cleanly. */
export function addMarkToCourse(course: CourseSpec, defaultLabel?: string): CourseSpec {
  const index = course.marks.length + 1;
  const mark: CourseMarkSpec = {
    id: `custom-mark-${Date.now()}-${index}`,
    label: defaultLabel ?? i18next.t("course.defaultMarkLabel", { index }),
    role: "custom",
    anchorX: (index % 2 === 0 ? 1 : -1) * 40,
    anchorZ: -30 * index,
    collisionRadiusM: 0.75,
    heightM: 1.9,
    massKg: 140,
    tetherStiffnessNpm: 450,
    tetherDampingNspm: 180,
    tetherLengthM: 4.5,
    roundingSide: "port",
    rounding: "port",
    color: "#f97316",
  };
  return { ...course, marks: [...course.marks, mark] };
}

/** Updates one mark in a course draft, syncing `roundingSide` and `rounding`. */
export function updateMarkInCourse(
  course: CourseSpec,
  markId: string,
  patch: Partial<Pick<CourseMarkSpec, "label" | "anchorX" | "anchorZ" | "roundingSide">>,
): CourseSpec {
  return {
    ...course,
    marks: course.marks.map((mark) => {
      if (mark.id !== markId) return mark;
      const roundingSide = patch.roundingSide ?? mark.roundingSide;
      return {
        ...mark,
        ...patch,
        roundingSide,
        rounding: roundingSide,
      };
    }),
  };
}

/** Removes a mark by id from a course draft. */
export function removeMarkFromCourse(course: CourseSpec, markId: string): CourseSpec {
  return {
    ...course,
    marks: course.marks.filter((mark) => mark.id !== markId),
  };
}

/** Converts an edited course draft into a uniquely identified saveable custom course. */
export function finalizeCustomCourse(draft: CourseSpec, defaultName?: string): CourseSpec {
  customCourseCounter++;
  const isAlreadyCustom = draft.presetId === "custom" && draft.id.startsWith("custom-course-");
  const id = isAlreadyCustom ? draft.id : `custom-course-${Date.now()}-${customCourseCounter}`;
  const trimmedName =
    draft.name.trim() ||
    defaultName ||
    i18next.t("course.defaultCustomName", { index: customCourseCounter });
  return {
    ...draft,
    id,
    name: trimmedName,
    presetId: "custom",
  };
}

/**
 * Applies a course from any mode. Solid obstacles need collision physics, so a harbor applied in
 * live or replay starts a simulation at the course's safe start position.
 */
export function applyCourseWithModeGuard(course: CourseSpec): void {
  const { mode, setActiveCourse, vesselProfileId } = useAppStore.getState();
  const needsPhysics = course.obstacles.length > 0 && (mode === "live" || mode === "replay");
  if (!needsPhysics) {
    setActiveCourse(course);
    return;
  }
  switchMode("simulation");
  const handoffPose = resolveCourseResetPose(course, getVesselProfile(vesselProfileId));
  if (handoffPose) restartTrackAt(handoffPose);
  collisionChannel.reset();
  useAppStore.setState((state) => ({
    activeCourse: course,
    handoffPose,
    simResetVersion: state.simResetVersion + 1,
  }));
}

const INPUT = `h-7 rounded-md border border-white/10 bg-slate-900 px-2 text-xs text-slate-100 ${FOCUS_RING}`;

export function CourseEditorModal() {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const open = useAppStore((state) => state.courseEditorOpen);
  const setOpen = useAppStore((state) => state.setCourseEditorOpen);
  const activeCourse = useAppStore((state) => state.activeCourse);
  const customCourses = useAppStore((state) => state.customCourses);
  const handleClose = useCallback(() => setOpen(false), [setOpen]);
  const backdropHandlers = useSafeDialogBackdrop(handleClose);

  const [draft, setDraft] = useState<CourseSpec>(() =>
    createEditableCourseDraft(activeCourse, locale),
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  if (!open) return null;

  function loadIntoDraft(course: CourseSpec) {
    setDraft(createEditableCourseDraft(course, locale));
  }

  function handleApply() {
    applyCourseWithModeGuard(draft);
    setOpen(false);
  }

  async function handleSaveCustom() {
    const saved = finalizeCustomCourse(draft);
    await persistCustomCourse(saved);
    applyCourseWithModeGuard(saved);
    setOpen(false);
  }

  return (
    <dialog
      ref={dialogRef}
      data-testid="course-editor-modal"
      aria-modal="true"
      aria-labelledby="course-editor-title"
      onClose={handleClose}
      {...backdropHandlers}
      className="pointer-events-auto m-auto w-[min(48rem,calc(100vw-2rem))] rounded-2xl border border-white/15 bg-slate-950/90 text-slate-100 shadow-2xl backdrop-blur-xl backdrop:bg-slate-950/55"
    >
      <div className="flex max-h-[calc(100dvh-4rem)] flex-col">
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-3">
          <h2 id="course-editor-title" className="text-sm font-semibold text-slate-50">
            {t("course.title")}
          </h2>
          <button
            type="button"
            data-testid="btn-course-close"
            aria-label={t("course.close")}
            onClick={() => setOpen(false)}
            className={`grid size-8 cursor-pointer place-items-center rounded-lg text-slate-300 hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
          >
            ×
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <section>
            <h3 className="mb-2 text-xs font-semibold text-slate-300">{t("course.presets")}</h3>
            <div className="grid gap-2 sm:grid-cols-3">
              {BUILTIN_COURSE_PRESET_IDS.map((presetId) => {
                const preset = getCoursePreset(presetId);
                const selected = draft.id === preset.id;
                return (
                  <button
                    key={presetId}
                    type="button"
                    data-testid={`btn-course-preset-${presetId}`}
                    aria-pressed={selected}
                    onClick={() => loadIntoDraft(preset)}
                    className={`cursor-pointer rounded-xl border p-2.5 text-left transition-colors ${FOCUS_RING} ${
                      selected
                        ? "border-cyan-300/45 bg-cyan-400/15 text-cyan-100"
                        : "border-white/10 bg-white/[0.03] text-slate-200 hover:border-white/25"
                    }`}
                  >
                    <div className="text-xs font-semibold">{resolveCourseName(preset, locale)}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                      {t("course.marksCount", { count: preset.marks.length })}
                      {preset.obstacles.length > 0 &&
                        ` · ${t("course.obstaclesCount", { count: preset.obstacles.length })}`}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-xs font-semibold text-slate-300">
              {t("course.customCourses")}
            </h3>
            {customCourses.length === 0 ? (
              <p className="text-xs text-slate-400">{t("course.noCustom")}</p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {customCourses.map((course) => (
                  <li
                    key={course.id}
                    data-testid={`custom-course-${course.id}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-xs"
                  >
                    <button
                      type="button"
                      onClick={() => loadIntoDraft(course)}
                      className={`cursor-pointer text-slate-100 hover:text-cyan-200 ${FOCUS_RING}`}
                    >
                      {resolveCourseName(course, locale)}
                    </button>
                    <button
                      type="button"
                      aria-label={t("course.deleteCourse")}
                      onClick={() => void removeCustomCourse(course.id)}
                      className={`ml-1 cursor-pointer text-slate-400 hover:text-red-300 ${FOCUS_RING}`}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="space-y-3 rounded-xl border border-white/10 bg-white/[0.02] p-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <label className="min-w-0 flex-1 space-y-1 text-xs text-slate-300">
                <span>{t("course.courseName")}</span>
                <input
                  type="text"
                  data-testid="input-course-name"
                  value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
                  className={`${INPUT} w-full`}
                />
              </label>
              <button
                type="button"
                data-testid="btn-course-add-mark"
                onClick={() =>
                  setDraft((cur) =>
                    addMarkToCourse(
                      cur,
                      t("course.defaultMarkLabel", { index: cur.marks.length + 1 }),
                    ),
                  )
                }
                className={`h-7 cursor-pointer rounded-lg border border-cyan-300/35 bg-cyan-400/15 px-3 text-xs font-medium text-cyan-100 hover:bg-cyan-400/25 ${FOCUS_RING}`}
              >
                + {t("course.addMark")}
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="grid grid-cols-[1fr_5rem_5rem_6rem_auto] gap-1.5 text-[10px] text-slate-400">
                <span>{t("course.markLabel")}</span>
                <span>{t("course.markX")}</span>
                <span>{t("course.markZ")}</span>
                <span>{t("course.rounding")}</span>
                <span />
              </div>
              {draft.marks.map((mark) => (
                <div
                  key={mark.id}
                  data-testid={`course-mark-row-${mark.id}`}
                  className="grid grid-cols-[1fr_5rem_5rem_6rem_auto] items-center gap-1.5"
                >
                  <input
                    type="text"
                    value={mark.label}
                    onChange={(event) =>
                      setDraft((cur) =>
                        updateMarkInCourse(cur, mark.id, { label: event.currentTarget.value }),
                      )
                    }
                    className={INPUT}
                  />
                  <input
                    type="number"
                    step="5"
                    value={mark.anchorX}
                    onChange={(event) => {
                      const val = event.currentTarget.valueAsNumber;
                      if (Number.isFinite(val)) {
                        setDraft((cur) => updateMarkInCourse(cur, mark.id, { anchorX: val }));
                      }
                    }}
                    className={`${INPUT} font-mono tabular-nums`}
                  />
                  <input
                    type="number"
                    step="5"
                    value={mark.anchorZ}
                    onChange={(event) => {
                      const val = event.currentTarget.valueAsNumber;
                      if (Number.isFinite(val)) {
                        setDraft((cur) => updateMarkInCourse(cur, mark.id, { anchorZ: val }));
                      }
                    }}
                    className={`${INPUT} font-mono tabular-nums`}
                  />
                  <select
                    value={mark.roundingSide}
                    onChange={(event) =>
                      setDraft((cur) =>
                        updateMarkInCourse(cur, mark.id, {
                          roundingSide: event.currentTarget.value as RoundingDirection,
                        }),
                      )
                    }
                    className={INPUT}
                  >
                    <option value="port">{t("course.roundPort")}</option>
                    <option value="starboard">{t("course.roundStarboard")}</option>
                    <option value="gate">{t("course.roundGate")}</option>
                  </select>
                  <button
                    type="button"
                    aria-label={t("course.removeMark")}
                    onClick={() => setDraft((cur) => removeMarkFromCourse(cur, mark.id))}
                    className={`grid size-7 cursor-pointer place-items-center rounded-md bg-white/5 text-xs text-slate-400 hover:bg-red-500/20 hover:text-red-200 ${FOCUS_RING}`}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          </section>
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-white/10 px-5 py-3">
          <button
            type="button"
            data-testid="btn-course-save"
            onClick={() => void handleSaveCustom()}
            className={`h-8 cursor-pointer rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-slate-100 hover:bg-white/10 ${FOCUS_RING}`}
          >
            {t("course.saveCustom")}
          </button>
          <button
            type="button"
            data-testid="btn-course-apply"
            onClick={handleApply}
            className={`h-8 cursor-pointer rounded-lg bg-cyan-300 px-4 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-200 ${FOCUS_RING}`}
          >
            {t("course.applyCourse")}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
