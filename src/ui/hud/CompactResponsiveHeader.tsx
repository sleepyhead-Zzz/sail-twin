import { useTranslation } from "react-i18next";
import type { AppMode, ViewMode } from "@/contracts";
import { useAppStore } from "@/store";
import { liveStatusDotClass } from "../components/LiveBar";
import { BrandMark } from "../components/BrandMark";
import { DatasetSourceBadge, ModeSwitchBar } from "../components/ModeSwitchBar";
import { FOCUS_RING, SegmentedControl } from "../components/controls";
import type { ViewportTier } from "../hooks/useViewportTier";
import { Z_LAYER } from "../layers";
import { switchMode } from "../recording";
import { showcaseTourController } from "../showcaseTour";
import {
  AudioToggle,
  DEMO_PACK_ITEMS,
  HEADER_BUTTON,
  HEADER_BUTTON_ACTIVE,
  SparkleIcon,
  UtilityMenuItems,
  WeatherQuickSelect,
} from "./HeaderMenus";
import type { HudController } from "./useHudController";

const VIEW_MODES: readonly ViewMode[] = ["showcase", "pro"];
const APP_MODES: readonly AppMode[] = ["replay", "simulation", "training", "live"];

/** Context-aware mode action pills (max 2 per mode), shared by desktop header & mobile drawer. */
export function ModeContextPills({
  variant,
  simPanelOpen,
  onToggleSimPanel,
  onToggleVoyages,
  onToggleAnalytics,
  onOpenLiveConnect,
  onAfterAction,
}: {
  variant: "desktop" | "drawer";
  simPanelOpen: boolean;
  onToggleSimPanel: () => void;
  onToggleVoyages: () => void;
  onToggleAnalytics: () => void;
  onOpenLiveConnect: () => void;
  onAfterAction?: () => void;
}) {
  const { t } = useTranslation();
  const mode = useAppStore((state) => state.mode);
  const voyageCount = useAppStore((state) => state.datasetRegistry.length);
  const voyageLibraryOpen = useAppStore((state) => state.voyageLibraryOpen);
  const analyticsDrawerOpen = useAppStore((state) => state.analyticsDrawerOpen);
  const courseEditorOpen = useAppStore((state) => state.courseEditorOpen);
  const setCourseEditorOpen = useAppStore((state) => state.setCourseEditorOpen);
  const trainingPanelOpen = useAppStore((state) => state.trainingPanelOpen);
  const setTrainingPanelOpen = useAppStore((state) => state.setTrainingPanelOpen);
  const liveStatus = useAppStore((state) => state.liveStatus);

  const pillClass = (active: boolean) =>
    variant === "desktop"
      ? active
        ? HEADER_BUTTON_ACTIVE
        : HEADER_BUTTON
      : `flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium whitespace-nowrap transition-colors ${FOCUS_RING} ${
          active
            ? "border-cyan-300/45 bg-cyan-400/18 text-cyan-100"
            : "border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/10 hover:text-white"
        }`;

  const wrap = (fn: () => void) => () => {
    fn();
    onAfterAction?.();
  };

  let buttons;
  if (mode === "replay") {
    buttons = (
      <>
        <button
          type="button"
          data-testid="btn-toggle-voyages"
          aria-pressed={voyageLibraryOpen}
          onClick={wrap(onToggleVoyages)}
          className={pillClass(voyageLibraryOpen)}
        >
          <span>{t("header.voyages")}</span>
          {voyageCount > 0 && (
            <span
              className={
                variant === "desktop"
                  ? "ml-1 font-mono text-[10px] opacity-75"
                  : "font-mono text-[10px] opacity-75"
              }
            >
              {voyageCount}
            </span>
          )}
        </button>
        <button
          type="button"
          data-testid="btn-toggle-analytics"
          aria-pressed={analyticsDrawerOpen}
          onClick={wrap(onToggleAnalytics)}
          className={pillClass(analyticsDrawerOpen)}
        >
          {t("header.analytics")}
        </button>
      </>
    );
  } else if (mode === "simulation") {
    buttons = (
      <>
        <button
          type="button"
          data-testid="btn-open-courses"
          aria-pressed={courseEditorOpen}
          onClick={wrap(() => setCourseEditorOpen(!courseEditorOpen))}
          className={pillClass(courseEditorOpen)}
        >
          {t("header.courses")}
        </button>
        <button
          type="button"
          data-testid="btn-toggle-physics-lab"
          aria-pressed={simPanelOpen}
          onClick={wrap(onToggleSimPanel)}
          className={pillClass(simPanelOpen)}
        >
          {t("header.physicsLab")}
        </button>
      </>
    );
  } else if (mode === "training") {
    buttons = (
      <>
        <button
          type="button"
          data-testid="btn-open-missions"
          aria-pressed={trainingPanelOpen}
          onClick={wrap(() => setTrainingPanelOpen(!trainingPanelOpen))}
          className={pillClass(trainingPanelOpen)}
        >
          {t("header.missions")}
        </button>
        <button
          type="button"
          data-testid="btn-open-courses"
          aria-pressed={courseEditorOpen}
          onClick={wrap(() => setCourseEditorOpen(!courseEditorOpen))}
          className={pillClass(courseEditorOpen)}
        >
          {t("header.courses")}
        </button>
      </>
    );
  } else {
    buttons = (
      <>
        <button
          type="button"
          data-testid="btn-open-live-connect"
          onClick={wrap(onOpenLiveConnect)}
          className={`${pillClass(liveStatus !== "disconnected")} inline-flex items-center gap-1.5`}
        >
          <span className={`size-1.5 rounded-full ${liveStatusDotClass(liveStatus)}`} />
          <span>{t("header.liveConnect")}</span>
        </button>
        <button
          type="button"
          data-testid="btn-toggle-voyages"
          aria-pressed={voyageLibraryOpen}
          onClick={wrap(onToggleVoyages)}
          className={pillClass(voyageLibraryOpen)}
        >
          {t("header.voyages")}
        </button>
      </>
    );
  }

  if (variant === "desktop") return buttons;
  return mode === "replay" ? (
    <div className="space-y-1.5">
      <DatasetSourceBadge />
      <div className="flex gap-1.5">{buttons}</div>
    </div>
  ) : (
    <div className="flex gap-1.5">{buttons}</div>
  );
}

/** Compact zero-overflow header & collapsible drawer for tablet (< 1024px) and mobile (< 768px). */
export function CompactResponsiveHeader({
  tier,
  controller,
}: {
  tier: Exclude<ViewportTier, "desktop">;
  controller: HudController;
}) {
  const { t } = useTranslation();
  const mode = useAppStore((state) => state.mode);
  const viewMode = useAppStore((state) => state.viewMode);
  const setViewMode = useAppStore((state) => state.setViewMode);
  const tourActive = useAppStore((state) => state.showcaseTourActive);

  const menuOpen = controller.effectiveHeaderMenu === "mobile";
  const closeMenu = () => controller.setOpenHeaderMenu(null);
  const drawerItemClass = `flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`;

  return (
    <header
      data-testid="workbench-header"
      data-viewport-tier={tier}
      className={`glass-surface-1 pointer-events-auto relative ${Z_LAYER.HEADER} flex h-11 shrink-0 flex-nowrap items-center justify-between gap-1.5 rounded-xl px-2.5 sm:h-12`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-bold tracking-wider whitespace-nowrap text-slate-50">
          <BrandMark className="size-4.5" />
          VELA-SIM
        </span>
        {tier === "mobile" ? (
          <div className="relative inline-flex h-8 min-w-0 max-w-[8.75rem] items-center rounded-lg border border-white/12 bg-white/[0.05]">
            <select
              data-testid="mobile-mode-select"
              aria-label={t("mode.label")}
              value={mode}
              onChange={(event) => switchMode(event.currentTarget.value as AppMode)}
              className={`h-full w-full min-w-0 cursor-pointer appearance-none truncate rounded-lg bg-transparent pr-6 pl-2.5 text-xs font-semibold text-slate-100 ${FOCUS_RING}`}
            >
              {APP_MODES.map((m) => (
                <option key={m} value={m} className="bg-slate-900 text-slate-100">
                  {t(`mode.${m}`)}
                </option>
              ))}
            </select>
            <svg
              viewBox="0 0 16 16"
              className="pointer-events-none absolute right-1.5 size-3 fill-none stroke-slate-400"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4.5 6.5 8 10l3.5-3.5" />
            </svg>
          </div>
        ) : (
          <ModeSwitchBar />
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="btn-showcase-tour"
          aria-pressed={tourActive}
          aria-label={t("header.showcaseTour")}
          title={t("header.showcaseTour")}
          onClick={() => {
            closeMenu();
            if (tourActive) showcaseTourController.stop();
            else controller.handleCompactStartTour();
          }}
          className={`flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold whitespace-nowrap transition-all ${FOCUS_RING} ${
            tourActive
              ? "border-amber-300/70 bg-gradient-to-r from-cyan-400/35 to-amber-400/35 text-amber-100 shadow-[0_0_16px_rgba(34,211,238,0.35)]"
              : "border-cyan-300/45 bg-gradient-to-r from-cyan-400/20 via-sky-400/18 to-amber-400/22 text-cyan-50 hover:border-amber-300/60"
          }`}
        >
          <SparkleIcon />
          {tier === "tablet" && <span>{t("header.showcaseTour")}</span>}
        </button>

        <div data-header-menu-root="mobile" className="relative">
          <button
            type="button"
            data-testid="btn-mobile-menu"
            aria-expanded={menuOpen}
            aria-label={t("header.menu")}
            onClick={() => controller.toggleHeaderMenu("mobile")}
            className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${FOCUS_RING} ${
              menuOpen
                ? "border-cyan-300/45 bg-cyan-400/18 text-cyan-100"
                : "border-white/12 bg-white/[0.05] text-slate-200 hover:bg-white/10 hover:text-white"
            }`}
          >
            <svg
              viewBox="0 0 16 16"
              className="size-4 fill-none stroke-current"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              {menuOpen ? (
                <path d="M4 4l8 8M12 4l-8 8" />
              ) : (
                <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
              )}
            </svg>
            {tier === "tablet" && <span>{t("header.menu")}</span>}
          </button>

          {menuOpen && (
            <div
              role="menu"
              data-testid="mobile-menu-drawer"
              data-header-menu-open="true"
              className={`glass-surface-3 animate-panel-in absolute top-10 right-0 ${Z_LAYER.HEADER_MENU} max-h-[calc(100dvh-4.5rem)] w-[min(19rem,calc(100vw-1.5rem))] space-y-2 overflow-y-auto rounded-2xl p-2.5`}
            >
              <div className="rounded-lg border border-white/10 bg-white/[0.04] p-0.5">
                <SegmentedControl
                  label={t("header.viewMode")}
                  testIdPrefix="btn-view"
                  options={VIEW_MODES.map((value) => ({
                    value,
                    label: t(value === "showcase" ? "header.viewShowcase" : "header.viewPro"),
                  }))}
                  value={viewMode}
                  onChange={setViewMode}
                  fullWidth
                  compact
                />
              </div>

              <ModeContextPills
                variant="drawer"
                simPanelOpen={controller.simPanelOpen}
                onToggleSimPanel={controller.toggleSimPanelOpen}
                onToggleVoyages={controller.handleToggleVoyages}
                onToggleAnalytics={controller.handleToggleAnalytics}
                onOpenLiveConnect={() => controller.setLiveModalOpen(true)}
                onAfterAction={closeMenu}
              />

              <div className="flex items-center gap-1.5 border-y border-white/10 py-2">
                <WeatherQuickSelect fullWidth />
                <AudioToggle />
              </div>

              <div className="space-y-0.5">
                <UtilityMenuItems
                  chartVisible={controller.showTacticalChart}
                  onToggleChart={controller.handleToggleChart}
                  onOpenImport={() => controller.setImporting(true)}
                  onOpenOnboarding={controller.handleOpenOnboarding}
                  onClose={closeMenu}
                  itemClass={drawerItemClass}
                />
              </div>

              <div className="space-y-0.5 border-t border-white/10 pt-1.5">
                <div className="px-2.5 py-0.5 text-[10px] font-semibold tracking-wide text-slate-400">
                  {t("header.demoPacksMenu")}
                </div>
                {DEMO_PACK_ITEMS.map(({ id, titleKey }) => (
                  <button
                    key={id}
                    type="button"
                    role="menuitem"
                    data-testid={`btn-demo-${id}`}
                    onClick={() => {
                      controller.handleCompactDemoPack(id);
                      closeMenu();
                    }}
                    className={drawerItemClass}
                  >
                    <span className="truncate">{t(titleKey)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
