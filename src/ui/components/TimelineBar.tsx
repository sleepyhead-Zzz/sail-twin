import { useState, type CSSProperties } from "react";
import type { CameraPreset, CanonicalTelemetryFrame, PlaybackSpeed } from "@/contracts";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatClock } from "../format";

const SPEEDS: readonly { value: PlaybackSpeed; label: string }[] = [
  { value: 0.5, label: "0.5x" },
  { value: 1, label: "1x" },
  { value: 2, label: "2x" },
  { value: 4, label: "4x" },
];
const CAMERAS: readonly { value: CameraPreset; label: string }[] = [
  { value: "chase", label: "Chase" },
  { value: "stern", label: "Stern" },
  { value: "overview", label: "Overview" },
];

const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 focus-visible:ring-offset-0";

function SegmentedControl<T extends string | number>({
  label,
  testIdPrefix,
  options,
  value,
  onChange,
}: {
  label: string;
  testIdPrefix: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex rounded-lg bg-white/5 p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          data-testid={`${testIdPrefix}-${option.value}`}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors ${FOCUS_RING} ${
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

interface Scrub {
  readonly timeSec: number;
  /** Snapshot on screen when the seek was issued; superseded once telemetry catches up. */
  readonly issuedAt: CanonicalTelemetryFrame;
}

export function TimelineBar() {
  const playback = useAppStore((state) => state.playback);
  const setPlayback = useAppStore((state) => state.setPlayback);
  const cameraPreset = useAppStore((state) => state.cameraPreset);
  const setCameraPreset = useAppStore((state) => state.setCameraPreset);
  const layers = useAppStore((state) => state.layers);
  const setLayers = useAppStore((state) => state.setLayers);
  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const [dragging, setDragging] = useState(false);
  const [scrub, setScrub] = useState<Scrub | null>(null);

  const { durationSec, isPlaying, speed } = playback;
  const scrubTimeSec =
    scrub !== null && (dragging || scrub.issuedAt === frame) ? scrub.timeSec : null;
  const sourceTimeSec = scrubTimeSec ?? (isPlaying ? frame.timestampSec : playback.timeSec);
  const timeSec = Math.min(durationSec, Math.max(0, sourceTimeSec));
  const progressPct = durationSec > 0 ? (timeSec / durationSec) * 100 : 0;

  function togglePlayback() {
    if (isPlaying) {
      // The replay driver never writes to the store, so pausing snapshots its clock here.
      setPlayback({ isPlaying: false, timeSec: telemetryChannel.getLiveFrame().timestampSec });
    } else if (playback.timeSec >= durationSec) {
      setPlayback({ isPlaying: true, timeSec: 0 });
    } else {
      setPlayback({ isPlaying: true });
    }
  }

  function seekTo(nextTimeSec: number) {
    setScrub({ timeSec: nextTimeSec, issuedAt: frame });
    // The driver seeks on a changed playback.timeSec, which goes stale while playing. Returning to
    // the last seek target (e.g. Home at launch) must still register, so shift it imperceptibly.
    const nudgeSec = nextTimeSec < durationSec ? 1e-6 : -1e-6;
    setPlayback({
      timeSec: nextTimeSec === playback.timeSec ? nextTimeSec + nudgeSec : nextTimeSec,
    });
  }

  function endDrag() {
    setDragging(false);
    setScrub(null);
  }

  return (
    <div
      role="region"
      aria-label="Playback controls"
      data-testid="timeline-bar"
      className="pointer-events-auto w-full max-w-3xl rounded-xl border border-white/10 bg-slate-950/72 px-4 py-3 text-slate-100 shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-center gap-4">
        <button
          type="button"
          data-testid="btn-play-pause"
          aria-label={isPlaying ? "Pause" : "Play"}
          disabled={durationSec === 0}
          onClick={togglePlayback}
          className={`grid size-9 shrink-0 cursor-pointer place-items-center rounded-full bg-slate-100 text-slate-950 transition-colors hover:bg-white disabled:cursor-default disabled:opacity-40 ${FOCUS_RING}`}
        >
          <svg viewBox="0 0 16 16" className="size-4 fill-current" aria-hidden="true">
            <path d={isPlaying ? "M3.5 2.5h3v11h-3z M9.5 2.5h3v11h-3z" : "M4.5 2.2v11.6L13.5 8z"} />
          </svg>
        </button>
        <input
          type="range"
          data-testid="timeline-scrubber"
          aria-label="Playback position"
          aria-valuetext={`${formatClock(timeSec)} of ${formatClock(durationSec)}`}
          min={0}
          max={durationSec}
          step="any"
          value={timeSec}
          disabled={durationSec === 0}
          onChange={(event) => seekTo(event.currentTarget.valueAsNumber)}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            setDragging(true);
          }}
          onLostPointerCapture={endDrag}
          className="timeline-range min-w-0 flex-1"
          style={{ "--progress": `${progressPct}%` } as CSSProperties}
        />
        <span
          data-testid="timeline-time"
          className="shrink-0 font-mono text-xs whitespace-nowrap text-slate-400"
        >
          <span className="text-slate-100">{formatClock(timeSec)}</span> /{" "}
          {formatClock(durationSec)}
        </span>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <SegmentedControl
          label="Playback speed"
          testIdPrefix="btn-speed"
          options={SPEEDS}
          value={speed}
          onChange={(value) => setPlayback({ speed: value })}
        />
        <SegmentedControl
          label="Camera"
          testIdPrefix="btn-cam"
          options={CAMERAS}
          value={cameraPreset}
          onChange={setCameraPreset}
        />
        <div role="group" aria-label="Layers" className="flex gap-1">
          <LayerToggle
            label="Track"
            testId="btn-toggle-track"
            pressed={layers.track}
            onToggle={() => setLayers({ track: !layers.track })}
          />
          <LayerToggle
            label="HUD"
            testId="btn-toggle-hud"
            pressed={layers.hud}
            onToggle={() => setLayers({ hud: !layers.hud })}
          />
        </div>
      </div>
    </div>
  );
}
