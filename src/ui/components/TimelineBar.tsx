import { useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { CanonicalTelemetryFrame, PlaybackSpeed } from "@/contracts";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatClock } from "../format";
import { FOCUS_RING, SegmentedControl, ViewportControls } from "./controls";

const SPEEDS: readonly { value: PlaybackSpeed; label: string }[] = [
  { value: 0.5, label: "0.5x" },
  { value: 1, label: "1x" },
  { value: 2, label: "2x" },
  { value: 4, label: "4x" },
];

interface Scrub {
  readonly timeSec: number;
  /** Snapshot on screen when the seek was issued; superseded once telemetry catches up. */
  readonly issuedAt: CanonicalTelemetryFrame;
}

export function TimelineBar() {
  const { t } = useTranslation();
  const playback = useAppStore((state) => state.playback);
  const setPlayback = useAppStore((state) => state.setPlayback);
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
      aria-label={t("timeline.region")}
      data-testid="timeline-bar"
      className="pointer-events-auto w-full max-w-3xl rounded-xl border border-white/10 bg-slate-950/72 px-4 py-3 text-slate-100 shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-center gap-4">
        <button
          type="button"
          data-testid="btn-play-pause"
          aria-label={t(isPlaying ? "timeline.pause" : "timeline.play")}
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
          aria-label={t("timeline.position")}
          aria-valuetext={t("timeline.positionValue", {
            time: formatClock(timeSec),
            duration: formatClock(durationSec),
          })}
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
          label={t("timeline.speed")}
          testIdPrefix="btn-speed"
          options={SPEEDS}
          value={speed}
          onChange={(value) => setPlayback({ speed: value })}
        />
        <ViewportControls />
      </div>
    </div>
  );
}
