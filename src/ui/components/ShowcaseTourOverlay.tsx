import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { SHOWCASE_ACTS, showcaseTourController } from "../showcaseTour";
import { FOCUS_RING } from "./controls";

/**
 * Broadcast-grade subtitle & chapter progress overlay shown during the 30s Auto Showcase Reel.
 */
export function ShowcaseTourOverlay() {
  const { t } = useTranslation();
  const snap = useSyncExternalStore(
    showcaseTourController.subscribe,
    showcaseTourController.getSnapshot,
    showcaseTourController.getSnapshot,
  );

  if (!snap.active) return null;

  const act = SHOWCASE_ACTS[snap.actIndex] ?? SHOWCASE_ACTS[0]!;
  const pct = Math.round(snap.actProgress * 100);

  return (
    <aside
      role="region"
      aria-label={t("tour.badge")}
      data-testid="showcase-tour-overlay"
      data-tour-act={snap.actIndex}
      className="glass-surface-3 animate-panel-in pointer-events-auto w-full max-w-2xl overflow-hidden rounded-2xl text-slate-100"
    >
      <div className="px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300/40 bg-gradient-to-r from-cyan-400/20 to-amber-400/20 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-200">
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${snap.paused ? "bg-slate-400" : "animate-pulse bg-cyan-300"}`}
              />
              {t("tour.badge")}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-cyan-200">
              {snap.actIndex + 1} / {SHOWCASE_ACTS.length}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="btn-tour-prev"
              disabled={snap.actIndex === 0}
              onClick={() => showcaseTourController.prev()}
              className={`h-6 cursor-pointer rounded-md bg-white/5 px-2 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-35 ${FOCUS_RING}`}
            >
              {t("tour.prev")}
            </button>
            <button
              type="button"
              data-testid="btn-tour-pause"
              onClick={() => showcaseTourController.togglePause()}
              className={`h-6 cursor-pointer rounded-md bg-white/10 px-2.5 text-[11px] font-medium text-cyan-100 transition-colors hover:bg-white/20 ${FOCUS_RING}`}
            >
              {t(snap.paused ? "tour.resume" : "tour.pause")}
            </button>
            <button
              type="button"
              data-testid="btn-tour-next"
              onClick={() => showcaseTourController.next()}
              className={`h-6 cursor-pointer rounded-md bg-white/5 px-2 text-[11px] font-medium text-slate-200 transition-colors hover:bg-white/15 ${FOCUS_RING}`}
            >
              {t("tour.next")}
            </button>
            <button
              type="button"
              data-testid="btn-tour-exit"
              onClick={() => showcaseTourController.stop()}
              className={`ml-1 h-6 cursor-pointer rounded-md border border-white/15 bg-white/5 px-2.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-rose-400/50 hover:bg-rose-500/15 hover:text-rose-100 ${FOCUS_RING}`}
            >
              {t("tour.exit")}
            </button>
          </div>
        </div>

        <h3 data-testid="tour-act-title" className="mt-1.5 text-sm font-semibold text-white">
          {t(act.titleKey)}
        </h3>
        <p className="mt-0.5 text-xs leading-relaxed text-slate-300">{t(act.descKey)}</p>
      </div>

      {/* 4-act segmented smooth progress bar */}
      <div className="grid grid-cols-4 gap-1 px-4 pb-2.5">
        {SHOWCASE_ACTS.map((item) => {
          const fill = item.index < snap.actIndex ? 100 : item.index === snap.actIndex ? pct : 0;
          return (
            <button
              key={item.index}
              type="button"
              aria-label={t(item.titleKey)}
              onClick={() => showcaseTourController.goToAct(item.index)}
              className={`h-1.5 cursor-pointer overflow-hidden rounded-full bg-white/10 ${FOCUS_RING}`}
            >
              <span
                className="block h-full rounded-full bg-gradient-to-r from-cyan-300 to-amber-300 transition-[width] duration-100 ease-linear motion-reduce:transition-none"
                style={{ width: `${fill}%` }}
              />
            </button>
          );
        })}
      </div>
    </aside>
  );
}
