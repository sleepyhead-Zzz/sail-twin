import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CameraPreset } from "@/contracts";
import { useAppStore } from "@/store";
import { ViewportPopover } from "./ViewportPopover";

export const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 focus-visible:ring-offset-0";

const CAMERAS: readonly CameraPreset[] = ["chase", "stern", "cockpit", "overview", "cinematic"];

export function SegmentedControl<T extends string | number>({
  label,
  testIdPrefix,
  options,
  value,
  onChange,
  fullWidth = false,
  compact = false,
}: {
  label: string;
  testIdPrefix: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  fullWidth?: boolean;
  compact?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`flex rounded-lg bg-white/5 p-0.5 ${fullWidth ? "w-full" : ""}`}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          data-testid={`${testIdPrefix}-${option.value}`}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`cursor-pointer rounded-md font-medium whitespace-nowrap transition-colors ${FOCUS_RING} ${
            compact ? "h-6 px-2 text-[11px]" : "h-7 px-2.5 text-xs"
          } ${fullWidth ? "flex-1" : ""} ${
            option.value === value
              ? "bg-white/15 text-slate-50"
              : "text-slate-400 hover:text-slate-100"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function LayerToggle({
  label,
  testId,
  pressed,
  onToggle,
  fullWidth = false,
}: {
  label: string;
  testId: string;
  pressed: boolean;
  onToggle: () => void;
  fullWidth?: boolean;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={pressed}
      onClick={onToggle}
      className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[11px] font-medium whitespace-nowrap transition-colors hover:bg-white/10 ${FOCUS_RING} ${
        fullWidth ? "w-full justify-start" : ""
      } ${pressed ? "bg-white/[0.06] text-slate-50" : "text-slate-400"}`}
    >
      <span
        className={`size-1.5 shrink-0 rounded-full border ${
          pressed ? "border-cyan-300 bg-cyan-300" : "border-slate-500"
        }`}
      />
      {label}
    </button>
  );
}

interface LayerItemSpec {
  readonly label: string;
  readonly testId: string;
  readonly pressed: boolean;
  readonly onToggle: () => void;
}

/** Unmounts cleanly when switching to Pro mode so popover open state never leaks back into Showcase. */
function ShowcaseLayersPopover({ items }: { readonly items: readonly LayerItemSpec[] }) {
  const { t } = useTranslation();
  const [layersOpen, setLayersOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const activeLayerCount = items.filter((item) => item.pressed).length;

  useEffect(() => {
    if (!layersOpen || typeof window === "undefined") return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (triggerRef.current?.contains(target)) return;
      if (target.closest('[data-testid="layers-popover"]')) return;
      setLayersOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [layersOpen]);

  return (
    <div className="relative flex items-center">
      <button
        ref={triggerRef}
        type="button"
        data-testid="btn-layers-popover"
        aria-expanded={layersOpen}
        aria-haspopup="true"
        aria-label={t("controls.layersMenu")}
        onClick={() => setLayersOpen((open) => !open)}
        className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors ${FOCUS_RING} ${
          layersOpen
            ? "border-cyan-300/45 bg-cyan-400/18 text-cyan-100"
            : "border-white/10 bg-white/5 text-slate-200 hover:bg-white/10 hover:text-white"
        }`}
      >
        <svg
          viewBox="0 0 16 16"
          className="size-3.5 shrink-0 fill-none stroke-current"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8 2.5 2.5 5.5 8 8.5l5.5-3L8 2.5Z" />
          <path d="M2.5 8.5 8 11.5l5.5-3" />
          <path d="M2.5 11.5 8 14.5l5.5-3" />
        </svg>
        <span>{t("controls.layers")}</span>
        <span className="rounded bg-white/10 px-1 py-0.2 font-mono text-[10px] tabular-nums text-cyan-200">
          {t("controls.layersActiveCount", {
            active: activeLayerCount,
            total: items.length,
          })}
        </span>
      </button>

      <ViewportPopover
        open={layersOpen}
        anchorRef={triggerRef}
        preferredSide="top"
        preferredAlign="end"
        offset={8}
        role="group"
        data-testid="layers-popover"
        onClose={() => setLayersOpen(false)}
        className="glass-surface-3 animate-panel-in w-64 rounded-xl p-2 text-slate-100 shadow-2xl"
      >
        <div className="mb-1.5 flex items-center justify-between px-1.5">
          <span className="text-[10px] font-semibold tracking-wide text-slate-400">
            {t("controls.layersMenu")}
          </span>
          <span className="font-mono text-[10px] tabular-nums text-cyan-200">
            {t("controls.layersActiveCount", {
              active: activeLayerCount,
              total: items.length,
            })}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1">
          {items.map((item) => (
            <LayerToggle
              key={item.testId}
              label={item.label}
              testId={item.testId}
              pressed={item.pressed}
              onToggle={item.onToggle}
              fullWidth
            />
          ))}
        </div>
      </ViewportPopover>
    </div>
  );
}

/** Camera presets (including Cinematic) and adaptive 3D AR layer toggles (popover in Showcase, inline in Pro). */
export function ViewportControls() {
  const { t } = useTranslation();
  const viewMode = useAppStore((state) => state.viewMode);
  const cameraPreset = useAppStore((state) => state.cameraPreset);
  const setCameraPreset = useAppStore((state) => state.setCameraPreset);
  const layers = useAppStore((state) => state.layers);
  const setLayers = useAppStore((state) => state.setLayers);

  const layerItems: readonly LayerItemSpec[] = [
    {
      label: t("controls.airflow"),
      testId: "btn-toggle-airflow",
      pressed: layers.airflow,
      onToggle: () => setLayers({ airflow: !layers.airflow }),
    },
    {
      label: t("controls.forceVectors"),
      testId: "btn-toggle-force-vectors",
      pressed: layers.forceVectors,
      onToggle: () => setLayers({ forceVectors: !layers.forceVectors }),
    },
    {
      label: t("controls.bowArc"),
      testId: "btn-toggle-bow-arc",
      pressed: layers.bowArc,
      onToggle: () => setLayers({ bowArc: !layers.bowArc }),
    },
    {
      label: t("controls.track"),
      testId: "btn-toggle-track",
      pressed: layers.track,
      onToggle: () => setLayers({ track: !layers.track }),
    },
    {
      label: t("controls.laylines"),
      testId: "btn-toggle-laylines",
      pressed: layers.laylines,
      onToggle: () => setLayers({ laylines: !layers.laylines }),
    },
    {
      label: t("controls.course"),
      testId: "btn-toggle-course",
      pressed: layers.courseOverlay,
      onToggle: () => setLayers({ courseOverlay: !layers.courseOverlay }),
    },
  ];

  return (
    <>
      <div className="no-scrollbar max-w-full overflow-x-auto">
        <SegmentedControl
          label={t("controls.camera")}
          testIdPrefix="btn-cam"
          options={CAMERAS.map((value) => ({ value, label: t(`controls.${value}`) }))}
          value={cameraPreset}
          onChange={setCameraPreset}
          compact
        />
      </div>

      {viewMode === "pro" ? (
        <div role="group" aria-label={t("controls.layers")} className="flex flex-wrap gap-0.5">
          {layerItems.map((item) => (
            <LayerToggle
              key={item.testId}
              label={item.label}
              testId={item.testId}
              pressed={item.pressed}
              onToggle={item.onToggle}
            />
          ))}
        </div>
      ) : (
        <ShowcaseLayersPopover items={layerItems} />
      )}
    </>
  );
}
