import { useTranslation } from "react-i18next";
import { RAD_TO_DEG, normalizeLocale, type CanonicalTelemetryFrame } from "@/contracts";
import { telemetryChannel, useAppStore } from "@/store";
import {
  convertSpeedFromMps,
  formatSidedDeg,
  formatSignedDeg,
  formatSpeedWithUnit,
} from "../format";

const MAX_POINTS = 64;
/** Short histories enter from the right edge instead of being stretched to the full width. */
const MIN_WINDOW_SEC = 10;
/** Longer than one clamped 4x replay step, so only seeks and loops restart the curve. */
const SEEK_GAP_SEC = 0.6;
const WIDTH = 128;
const HEIGHT = 24;
const INSET = 3;

type Sample = Pick<CanonicalTelemetryFrame, "timestampSec" | "sogMps" | "rollRad" | "pitchRad">;

/** The current continuous stretch of telemetry history, thinned to a drawable length. */
function readTrend(): readonly Sample[] {
  let samples: Sample[] = [];
  let lastSec = 0;
  telemetryChannel.forEachHistory(({ timestampSec, sogMps, rollRad, pitchRad }) => {
    const step = timestampSec - lastSec;
    if (step < 0 || step > SEEK_GAP_SEC) samples = [];
    lastSec = timestampSec;
    samples.push({ timestampSec, sogMps, rollRad, pitchRad });
  });
  const stride = Math.ceil(samples.length / MAX_POINTS);
  // Counting back from the newest sample keeps the end of the curve on the live reading.
  return samples.filter((_, i) => (samples.length - 1 - i) % stride === 0);
}

interface Scale {
  readonly min: number;
  readonly max: number;
}

function speedScale(knots: readonly number[]): Scale {
  if (knots.length === 0) return { min: 0, max: 1 };
  const min = Math.min(...knots);
  const max = Math.max(...knots);
  const margin = Math.max(0, 1 - (max - min)) / 2;
  return { min: min - margin, max: max + margin };
}

function attitudeScale(degrees: readonly number[]): Scale {
  const max = Math.max(5, ...degrees.map(Math.abs));
  return { min: -max, max };
}

function Trend({
  id,
  label,
  valueText,
  times,
  values,
  scale: { min, max },
  zeroLine = false,
}: {
  id: string;
  label: string;
  valueText: string;
  times: readonly number[];
  values: readonly number[];
  scale: Scale;
  zeroLine?: boolean;
}) {
  const endSec = times.at(-1) ?? 0;
  const windowSec = Math.max(MIN_WINDOW_SEC, endSec - (times[0] ?? 0));
  const toX = (sec: number) => WIDTH - INSET - ((endSec - sec) / windowSec) * (WIDTH - 2 * INSET);
  const toY = (value: number) =>
    HEIGHT - INSET - ((value - min) / (max - min)) * (HEIGHT - 2 * INSET);
  const points = values.map((value, i) => `${toX(times[i]!).toFixed(1)},${toY(value).toFixed(1)}`);
  const last = values.at(-1);
  return (
    <div
      data-testid={`sparkline-${id}`}
      className="grid grid-cols-[2.25rem_1fr_3.5rem] items-center gap-x-2"
    >
      <dt className="text-xs text-slate-300">{label}</dt>
      <dd>
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="block h-6 w-full" aria-hidden="true">
          {zeroLine && (
            <line
              x1={INSET}
              x2={WIDTH - INSET}
              y1={HEIGHT / 2}
              y2={HEIGHT / 2}
              className="stroke-white/25"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
          )}
          <polyline
            points={points.join(" ")}
            className="fill-none stroke-cyan-300"
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {last !== undefined && (
            <circle cx={WIDTH - INSET} cy={toY(last)} r="2.25" className="fill-cyan-300" />
          )}
        </svg>
      </dd>
      <dd className="text-right font-mono text-xs whitespace-nowrap text-slate-300">{valueText}</dd>
    </div>
  );
}

/** Redrawn by its parent's throttled telemetry tick, so curves and readings stay in step. */
export function Sparklines({ frame }: { frame: CanonicalTelemetryFrame }) {
  const { t, i18n } = useTranslation();
  const locale = normalizeLocale(i18n.language);
  const speedUnit = useAppStore((state) => state.speedUnit);
  const { magnitude, side } = formatSidedDeg(frame.rollRad);
  const samples = readTrend();
  const times = samples.map(({ timestampSec }) => timestampSec);
  const speed = samples.map(({ sogMps }) => convertSpeedFromMps(sogMps, speedUnit));
  const heel = samples.map(({ rollRad }) => rollRad * RAD_TO_DEG);
  const pitch = samples.map(({ pitchRad }) => pitchRad * RAD_TO_DEG);
  return (
    <dl className="space-y-1" data-testid="hud-trends">
      <Trend
        id="sog"
        label={t("hud.trendSpeed")}
        valueText={formatSpeedWithUnit(frame.sogMps, speedUnit, 1, locale)}
        times={times}
        values={speed}
        scale={speedScale(speed)}
      />
      <Trend
        id="heel"
        label={t("hud.heel")}
        valueText={side === "center" ? `${magnitude}°` : `${magnitude}° ${t(`side.${side}Short`)}`}
        times={times}
        values={heel}
        scale={attitudeScale(heel)}
        zeroLine
      />
      <Trend
        id="pitch"
        label={t("hud.pitch")}
        valueText={`${formatSignedDeg(frame.pitchRad)}°`}
        times={times}
        values={pitch}
        scale={attitudeScale(pitch)}
        zeroLine
      />
    </dl>
  );
}
