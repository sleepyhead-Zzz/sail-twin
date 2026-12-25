import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { normalizeLocale, type CollisionEvent } from "@/contracts";
import { collisionChannel, useAppStore, type CollisionChannel } from "@/store";
import { formatSpeedWithUnit } from "../format";
import { resolveCollisionTargetLabel } from "../i18n/sharedLabels";
import { FOCUS_RING } from "./controls";

const COLLISION_POLL_HZ = 12;
const COLLISION_TOAST_MS = 4500;

interface CollisionSnapshot {
  readonly event: CollisionEvent;
  readonly revision: number;
  readonly totalCount: number;
}

function readCollisionSnapshot(channel: CollisionChannel): CollisionSnapshot | null {
  const latest = channel.getLatest();
  if (latest === null) return null;
  return {
    event: { ...latest },
    revision: channel.revision,
    totalCount: channel.totalCount,
  };
}

/** Polls collisionChannel at 12Hz, updating React state only when a new collision revision arrives. */
function useLatestCollision(channel: CollisionChannel, hz = COLLISION_POLL_HZ) {
  const lastRef = useRef({ channel, revision: channel.revision });
  const [snapshot, setSnapshot] = useState<CollisionSnapshot | null>(() =>
    readCollisionSnapshot(channel),
  );
  const [dismissedRevision, setDismissedRevision] = useState(-1);

  useEffect(() => {
    function syncCollision() {
      if (lastRef.current.channel === channel && lastRef.current.revision === channel.revision) {
        return;
      }
      lastRef.current.channel = channel;
      lastRef.current.revision = channel.revision;
      setSnapshot(readCollisionSnapshot(channel));
    }

    syncCollision();
    const interval = setInterval(syncCollision, 1000 / hz);
    return () => clearInterval(interval);
  }, [channel, hz]);

  const activeRevision =
    snapshot !== null && snapshot.revision !== dismissedRevision ? snapshot.revision : null;

  useEffect(() => {
    if (activeRevision === null) return;
    const timer = setTimeout(() => {
      setDismissedRevision(activeRevision);
    }, COLLISION_TOAST_MS);
    return () => clearTimeout(timer);
  }, [activeRevision]);

  return {
    collision: activeRevision !== null ? snapshot : null,
    dismiss: () => {
      if (snapshot !== null) setDismissedRevision(snapshot.revision);
    },
  };
}

/**
 * Independent 12Hz collision alert toast mounted in HudRoot's FloatingStatusStack (`z-25`).
 * Remains visible even when TelemetryHud is hidden (`layers.hud === false`) or scrolled.
 */
export function CollisionNotice({
  channel = collisionChannel,
}: {
  readonly channel?: CollisionChannel;
}) {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const mode = useAppStore((state) => state.mode);
  const activeCourse = useAppStore((state) => state.activeCourse);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const { collision, dismiss } = useLatestCollision(channel);

  if (collision === null || (mode !== "simulation" && mode !== "training")) {
    return null;
  }

  const { event, totalCount } = collision;
  const targetLabel = resolveCollisionTargetLabel(event.kind, event.targetId, activeCourse, locale);

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="collision-indicator"
      data-collision-kind={event.kind}
      className="animate-panel-in pointer-events-auto flex w-72 max-w-[calc(100vw-2rem)] items-start gap-2 rounded-xl border border-amber-400/45 bg-slate-950/88 px-3 py-2 text-xs text-amber-100 shadow-xl backdrop-blur-md"
    >
      <svg
        viewBox="0 0 16 16"
        className="mt-0.5 size-3.5 shrink-0 fill-amber-300"
        aria-hidden="true"
      >
        <path d="M8 1.5 15 14H1L8 1.5zm-.8 4.2v3.8h1.6V5.7H7.2zm0 5v1.6h1.6v-1.6H7.2z" />
      </svg>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-medium text-amber-100">{t(`collisionKind.${event.kind}`)}</span>
          <span className="font-mono text-[11px] tabular-nums text-amber-200">
            {t("hud.collisionImpact", {
              speed: formatSpeedWithUnit(event.impactSpeedMps, speedUnit, 1, locale),
            })}
          </span>
        </div>
        <div className="mt-0.5 flex items-baseline justify-between gap-2 text-[11px] text-amber-200/80">
          <span className="truncate">{targetLabel}</span>
          {totalCount > 1 && <span className="shrink-0 font-mono tabular-nums">×{totalCount}</span>}
        </div>
      </div>
      <button
        type="button"
        aria-label={t("hud.collisionDismiss")}
        onClick={dismiss}
        className={`grid size-5 shrink-0 cursor-pointer place-items-center rounded text-amber-200/80 transition-colors hover:bg-amber-400/20 hover:text-amber-50 ${FOCUS_RING}`}
      >
        <svg viewBox="0 0 16 16" className="size-3 stroke-current" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
