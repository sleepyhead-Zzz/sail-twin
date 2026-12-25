import { useTranslation } from "react-i18next";
import type { CameraPreset } from "@/contracts";
import { useAppStore } from "@/store";

export const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 focus-visible:ring-offset-0";

const CAMERAS: readonly CameraPreset[] = ["chase", "stern", "cockpit", "overview"];

export function SegmentedControl<T extends string | number>({
  label,
  testIdPrefix,
  options,
  value,
  onChange,
  fullWidth = false,
}: {
  label: string;
  testIdPrefix: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  fullWidth?: boolean;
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
          className={`h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors ${FOCUS_RING} ${
            fullWidth ? "flex-1" : ""
          } ${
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
}: {
  label: string;
  testId: string;
  pressed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={pressed}
      onClick={onToggle}
      className={`flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-xs font-medium transition-colors hover:bg-white/5 ${FOCUS_RING} ${
        pressed ? "text-slate-50" : "text-slate-400"
      }`}
    >
      <span
        className={`size-2 rounded-full border ${
          pressed ? "border-cyan-300 bg-cyan-300" : "border-slate-500"
        }`}
      />
      {label}
    </button>
  );
}

/** Camera presets and layer toggles, shared by the bottom bars of both modes. */
export function ViewportControls() {
  const { t } = useTranslation();
  const cameraPreset = useAppStore((state) => state.cameraPreset);
  const setCameraPreset = useAppStore((state) => state.setCameraPreset);
  const layers = useAppStore((state) => state.layers);
  const setLayers = useAppStore((state) => state.setLayers);

  return (
    <>
      <SegmentedControl
        label={t("controls.camera")}
        testIdPrefix="btn-cam"
        options={CAMERAS.map((value) => ({ value, label: t(`controls.${value}`) }))}
        value={cameraPreset}
        onChange={setCameraPreset}
      />
      <div role="group" aria-label={t("controls.layers")} className="flex gap-1">
        <LayerToggle
          label={t("controls.track")}
          testId="btn-toggle-track"
          pressed={layers.track}
          onToggle={() => setLayers({ track: !layers.track })}
        />
        <LayerToggle
          label={t("controls.wind")}
          testId="btn-toggle-wind"
          pressed={layers.windVectors}
          onToggle={() => setLayers({ windVectors: !layers.windVectors })}
        />
        <LayerToggle
          label={t("controls.laylines")}
          testId="btn-toggle-laylines"
          pressed={layers.laylines}
          onToggle={() => setLayers({ laylines: !layers.laylines })}
        />
        <LayerToggle
          label={t("controls.course")}
          testId="btn-toggle-course"
          pressed={layers.courseOverlay}
          onToggle={() => setLayers({ courseOverlay: !layers.courseOverlay })}
        />
        <LayerToggle
          label={t("controls.hud")}
          testId="btn-toggle-hud"
          pressed={layers.hud}
          onToggle={() => setLayers({ hud: !layers.hud })}
        />
      </div>
    </>
  );
}
