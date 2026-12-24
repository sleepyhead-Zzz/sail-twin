import type { ReactNode } from "react";
import { RAD_TO_DEG, type CanonicalTelemetryFrame } from "@/contracts";
import { telemetryChannel, useAppStore, useThrottledTelemetry } from "@/store";
import {
  formatBearing,
  formatClock,
  formatKnots,
  formatSidedDeg,
  formatSignedDeg,
  type BoatSide,
} from "../format";

const HEEL_LABEL: Record<BoatSide, string> = { port: "PORT", starboard: "STBD", center: "LEVEL" };
const SIDE_LETTER: Record<BoatSide, string> = { port: "P", starboard: "S", center: "" };

const COMPASS_TICKS = Array.from({ length: 36 }, (_, i) => i * 10);
const CARDINALS = [
  { label: "N", deg: 0 },
  { label: "E", deg: 90 },
  { label: "S", deg: 180 },
  { label: "W", deg: 270 },
];

const HEEL_LIMIT_DEG = 45;
const HEEL_TICKS = [-45, -30, -15, 0, 15, 30, 45];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-white/10 px-4 py-3">
      <h2 className="mb-2 text-[11px] font-medium text-slate-400">{title}</h2>
      {children}
    </section>
  );
}

function Unit({ children }: { children: ReactNode }) {
  return <span className="ml-1 text-xs text-slate-400">{children}</span>;
}

/** Heading-up card: the bow stays at 12 o'clock, so wind ticks read relative to the boat. */
function CompassRose({ frame }: { frame: CanonicalTelemetryFrame }) {
  const headingDeg = frame.headingRad * RAD_TO_DEG;
  const trueWindDeg = frame.trueWindDirRad * RAD_TO_DEG - headingDeg;
  const apparentWindDeg = frame.apparentWindAngleRad * RAD_TO_DEG;
  return (
    <svg viewBox="-50 -50 100 100" className="size-28 shrink-0" aria-hidden="true">
      <circle r="47" className="fill-slate-900/60 stroke-white/15" strokeWidth="1" />
      <g transform={`rotate(${-headingDeg})`}>
        {COMPASS_TICKS.map((deg) => (
          <line
            key={deg}
            y1="-36"
            y2={deg % 30 === 0 ? "-31.5" : "-34"}
            transform={`rotate(${deg})`}
            className={deg % 30 === 0 ? "stroke-slate-300" : "stroke-slate-600"}
            strokeWidth="1"
          />
        ))}
        {CARDINALS.map(({ label, deg }) => (
          <text
            key={label}
            y="-21"
            transform={`rotate(${deg})`}
            textAnchor="middle"
            className={deg === 0 ? "fill-slate-50" : "fill-slate-400"}
            fontSize="9"
            fontWeight="600"
          >
            {label}
          </text>
        ))}
      </g>
      <path d="M0 -14 C5 -7 6 2 4.5 12 H-4.5 C-6 2 -5 -7 0 -14 Z" className="fill-emerald-300" />
      <path
        d="M-4.5 -46 H4.5 L0 -37.5 Z"
        transform={`rotate(${trueWindDeg})`}
        className="fill-cyan-300"
      />
      <path
        d="M-4.5 -46 H4.5 L0 -37.5 Z"
        transform={`rotate(${apparentWindDeg})`}
        className="fill-amber-300"
      />
    </svg>
  );
}

/** Seen from astern: the needle is the mast, leaning right when heeled to starboard. */
function Clinometer({ rollRad }: { rollRad: number }) {
  const needleDeg = Math.max(-HEEL_LIMIT_DEG, Math.min(HEEL_LIMIT_DEG, rollRad * RAD_TO_DEG));
  return (
    <svg viewBox="-40 -50 80 54" className="h-16 w-24 shrink-0" aria-hidden="true">
      <path
        d="M-32.53 -32.53 A46 46 0 0 1 32.53 -32.53"
        className="fill-none stroke-white/20"
        strokeWidth="1"
      />
      {HEEL_TICKS.map((deg) => (
        <line
          key={deg}
          y1="-46"
          y2={deg === 0 ? "-38" : "-41"}
          transform={`rotate(${deg})`}
          className={deg === 0 ? "stroke-slate-200" : "stroke-slate-500"}
          strokeWidth="1"
        />
      ))}
      <g transform={`rotate(${needleDeg})`}>
        <line y2="-37" className="stroke-emerald-300" strokeWidth="2" strokeLinecap="round" />
        <path d="M-11 -3 H11 C9 2 5 3.5 0 3.5 C-5 3.5 -9 2 -11 -3 Z" className="fill-emerald-300" />
      </g>
    </svg>
  );
}

function WindRow({
  label,
  swatchClass,
  speedMps,
  children,
}: {
  label: string;
  swatchClass: string;
  speedMps: number;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[1fr_auto_4.5rem] items-baseline gap-x-2">
      <dt className="flex items-center gap-2 text-xs text-slate-300">
        <span className={`size-2 rounded-full ${swatchClass}`} />
        {label}
      </dt>
      <dd className="font-mono text-base">
        {formatKnots(speedMps)}
        <Unit>kn</Unit>
      </dd>
      <dd className="text-right font-mono text-base">{children}</dd>
    </div>
  );
}

function RigReadout({ label, angleRad }: { label: string; angleRad: number }) {
  const { magnitude, side } = formatSidedDeg(angleRad);
  return (
    <div>
      <dt className="text-xs text-slate-300">{label}</dt>
      <dd className="font-mono text-base whitespace-nowrap">
        {magnitude}°<Unit>{SIDE_LETTER[side]}</Unit>
      </dd>
    </div>
  );
}

export function TelemetryHud() {
  const visible = useAppStore((state) => state.layers.hud);
  const frame = useThrottledTelemetry(telemetryChannel, 12);
  const heel = formatSidedDeg(frame.rollRad);
  const awa = formatSidedDeg(frame.apparentWindAngleRad, 0);

  return (
    <aside
      data-testid="hud-panel"
      aria-label="Telemetry"
      inert={!visible}
      className={`w-72 rounded-xl border border-white/10 bg-slate-950/72 text-slate-100 shadow-2xl backdrop-blur-md transition-[opacity,translate,visibility] duration-200 ease-out motion-reduce:transition-none ${
        visible ? "" : "invisible -translate-x-3 opacity-0"
      }`}
    >
      <header className="flex items-baseline justify-between px-4 py-2.5">
        <span className="text-xs font-medium text-slate-300">Telemetry</span>
        <span data-testid="hud-time" className="font-mono text-xs text-slate-300">
          {formatClock(frame.timestampSec)}
        </span>
      </header>

      <Section title="Navigation">
        <div className="flex items-center justify-between">
          <dl className="space-y-2">
            <div data-testid="hud-speed">
              <dt className="text-xs text-slate-300">Speed (SOG)</dt>
              <dd className="font-mono text-3xl leading-tight font-medium">
                {formatKnots(frame.sogMps)}
                <Unit>kn</Unit>
              </dd>
              <dd className="font-mono text-xs text-slate-400">{frame.sogMps.toFixed(2)} m/s</dd>
            </div>
            <div data-testid="hud-heading">
              <dt className="text-xs text-slate-300">Heading</dt>
              <dd className="font-mono text-2xl leading-tight font-medium">
                {formatBearing(frame.headingRad)}°
              </dd>
            </div>
          </dl>
          <CompassRose frame={frame} />
        </div>
      </Section>

      <Section title="Attitude">
        <div className="flex items-center justify-between">
          <dl className="flex gap-5">
            <div data-testid="hud-roll">
              <dt className="text-xs text-slate-300">Heel</dt>
              <dd className="font-mono text-xl leading-tight">{heel.magnitude}°</dd>
              <dd className="font-mono text-xs text-slate-400">{HEEL_LABEL[heel.side]}</dd>
            </div>
            <div data-testid="hud-pitch">
              <dt className="text-xs text-slate-300">Pitch</dt>
              <dd className="font-mono text-xl leading-tight">
                {formatSignedDeg(frame.pitchRad)}°
              </dd>
            </div>
          </dl>
          <Clinometer rollRad={frame.rollRad} />
        </div>
      </Section>

      <Section title="Wind">
        <dl className="space-y-1" data-testid="hud-wind">
          <WindRow label="True" swatchClass="bg-cyan-300" speedMps={frame.trueWindSpeedMps}>
            {formatBearing(frame.trueWindDirRad)}°
          </WindRow>
          <WindRow
            label="Apparent"
            swatchClass="bg-amber-300"
            speedMps={frame.apparentWindSpeedMps}
          >
            {awa.magnitude}°<Unit>{SIDE_LETTER[awa.side]}</Unit>
          </WindRow>
        </dl>
      </Section>

      <Section title="Rig and helm">
        <dl className="grid grid-cols-3 gap-2" data-testid="hud-rig">
          <RigReadout label="Main" angleRad={frame.mainSailAngleRad} />
          <RigReadout label="Jib" angleRad={frame.jibSailAngleRad} />
          <RigReadout label="Rudder" angleRad={frame.rudderAngleRad} />
        </dl>
      </Section>
    </aside>
  );
}
