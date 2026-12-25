import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { CanonicalTelemetryFrame, PlaybackSpeed } from "@/contracts";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import { formatClock } from "../format";
import { FOCUS_RING, SegmentedControl, ViewportControls } from "./controls";

const REPLAY_END_EPS_SEC = 1e-3;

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
  const mode = useAppStore((state) => state.mode);
  const activeDataset = useAppStore((state) => state.activeDataset);
  const playback = useAppStore((state) => state.playback);
  const setPlayback = useAppStore((state) => state.setPlayback);
  const seekPlayback = useAppStore((state) => state.seekPlayback);
  const setPlaybackLoop = useAppStore((state) => state.setPlaybackLoop);
  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const [dragging, setDragging] = useState(false);
  const [scrub, setScrub] = useState<Scrub | null>(null);
  const seekSnapshotRef = useRef({
    seekGeneration: playback.seekGeneration,
    channelVersion: -1,
  });

  const { durationSec, isPlaying, speed, loop } = playback;
  const scrubTimeSec =
    scrub !== null && (dragging || scrub.issuedAt === frame) ? scrub.timeSec : null;
  const sourceTimeSec = scrubTimeSec ?? (isPlaying ? frame.timestampSec : playback.timeSec);
  const timeSec = Math.min(durationSec, Math.max(0, sourceTimeSec));
  const progressPct = durationSec > 0 ? (timeSec / durationSec) * 100 : 0;

  // When non-looping replay reaches the end of the dataset, sync Play/Pause back to paused
  // strictly outside useFrame so the button reflects reality and one click restarts from 0.
  useEffect(() => {
    if (seekSnapshotRef.current.seekGeneration !== playback.seekGeneration) {
      seekSnapshotRef.current = {
        seekGeneration: playback.seekGeneration,
        channelVersion: telemetryChannel.version,
      };
    }
    if (mode !== "replay" || loop || !isPlaying || durationSec <= 0) return;
    const staleAfterSeek =
      playback.timeSec < durationSec - REPLAY_END_EPS_SEC &&
      telemetryChannel.version === seekSnapshotRef.current.channelVersion;
    if (staleAfterSeek) return;
    if (frame.timestampSec >= durationSec - REPLAY_END_EPS_SEC) {
      setPlayback({ isPlaying: false, timeSec: durationSec });
    }
  }, [
    mode,
    loop,
    isPlaying,
    durationSec,
    playback.seekGeneration,
    playback.timeSec,
    frame.timestampSec,
    setPlayback,
  ]);

  function restartFromBeginning() {
    const firstFrame = activeDataset?.frames[0];
    if (firstFrame) telemetryChannel.publishFrame(firstFrame);
    seekPlayback(0);
    setPlayback({ isPlaying: true });
  }

  function togglePlayback() {
    if (isPlaying) {
      const liveTimeSec = telemetryChannel.getLiveFrame().timestampSec;
      if (!loop && durationSec > 0 && liveTimeSec >= durationSec - REPLAY_END_EPS_SEC) {
        restartFromBeginning();
        return;
      }
      // The replay driver never writes to the store, so pausing snapshots its clock here.
      setPlayback({ isPlaying: false, timeSec: liveTimeSec });
    } else if (durationSec > 0 && playback.timeSec >= durationSec - REPLAY_END_EPS_SEC) {
      restartFromBeginning();
    } else {
      setPlayback({ isPlaying: true });
    }
  }

  function seekTo(nextTimeSec: number) {
    setScrub({ timeSec: nextTimeSec, issuedAt: frame });
    seekPlayback(nextTimeSec);
  }

  function endDrag() {
    setDragging(false);
    setScrub(null);
  }

  const loopLabel = t(loop ? "timeline.loopOn" : "timeline.loopOff");

  return (
    <div
      role="region"
      aria-label={t("timeline.region")}
      data-testid="timeline-bar"
      className="glass-surface-2 pointer-events-auto w-full max-w-4xl rounded-2xl px-2.5 py-2 text-slate-100 sm:px-3.5"
    >
      <div className="flex items-center gap-2 sm:gap-3.5">
        <button
          type="button"
          data-testid="btn-play-pause"
          aria-label={t(isPlaying ? "timeline.pause" : "timeline.play")}
          disabled={durationSec === 0}
          onClick={togglePlayback}
          className={`grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-slate-100 text-slate-950 transition-colors hover:bg-white disabled:cursor-default disabled:opacity-40 ${FOCUS_RING}`}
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
          className="shrink-0 font-mono text-xs tabular-nums whitespace-nowrap text-slate-400"
        >
          <span className="text-slate-100">{formatClock(timeSec)}</span> /{" "}
          {formatClock(durationSec)}
        </span>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 sm:mt-2 sm:gap-x-3">
        <div className="no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto sm:gap-2">
          <SegmentedControl
            label={t("timeline.speed")}
            testIdPrefix="btn-speed"
            options={SPEEDS}
            value={speed}
            onChange={(value) => setPlayback({ speed: value })}
          />
          <button
            type="button"
            data-testid="btn-toggle-loop"
            aria-pressed={loop}
            aria-label={loopLabel}
            title={loopLabel}
            onClick={() => setPlaybackLoop(!loop)}
            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${FOCUS_RING} ${
              loop
                ? "border-cyan-300/40 bg-cyan-300/15 text-cyan-100"
                : "border-white/10 bg-white/5 text-slate-400 hover:text-slate-100"
            }`}
          >
            <svg
              viewBox="0 0 16 16"
              className="size-3.5 fill-none stroke-current"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12.5 5.5H4.8a2.3 2.3 0 0 0-2.3 2.3v.4" />
              <path d="M10.5 3.5l2 2-2 2" />
              <path d="M3.5 10.5h7.7a2.3 2.3 0 0 0 2.3-2.3v-.4" />
              <path d="M5.5 12.5l-2-2 2-2" />
            </svg>
            <span>{t("timeline.loop")}</span>
          </button>
        </div>
        <ViewportControls />
      </div>
    </div>
  );
}
