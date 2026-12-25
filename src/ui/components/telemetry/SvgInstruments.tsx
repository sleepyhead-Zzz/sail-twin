import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  RAD_TO_DEG,
  type AppLocale,
  type CanonicalTelemetryFrame,
  type SpeedUnit,
  type TelemetryFieldKey,
} from "@/contracts";
import { formatSidedDeg, formatSpeed, getCompassCardinals, speedUnitLabel } from "../../format";
import { DerivedBadge } from "../DerivedBadge";
import { FOCUS_RING } from "../controls";

const COMPASS_TICKS = Array.from({ length: 36 }, (_, i) => i * 10);
const HEEL_LIMIT_DEG = 45;
const HEEL_TICKS = [-45, -30, -15, 0, 15, 30, 45];

export function HudSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-white/10 px-4 py-3">
      <h2 className="mb-2 text-[11px] font-medium text-slate-400">{title}</h2>
      {children}
    </section>
  );
}

export function HudUnit({ children }: { children: ReactNode }) {
  return <span className="ml-1 text-xs text-slate-400">{children}</span>;
}

/** Heading-up card: the bow stays at 12 o'clock, so wind and wave ticks read relative to the boat. */
export function CompassRose({
  frame,
  waveDirRad,
  locale,
  compact = false,
}: {
  frame: CanonicalTelemetryFrame;
  waveDirRad: number;
  locale: AppLocale;
  compact?: boolean;
}) {
  const headingDeg = frame.headingRad * RAD_TO_DEG;
  const trueWindDeg = frame.trueWindDirRad * RAD_TO_DEG - headingDeg;
  const apparentWindDeg = frame.apparentWindAngleRad * RAD_TO_DEG;
  const waveDeg = waveDirRad * RAD_TO_DEG - headingDeg;
  const cardinals = getCompassCardinals(locale);
  return (
    <svg
      viewBox="-50 -50 100 100"
      className={compact ? "size-20 shrink-0" : "size-28 shrink-0"}
      aria-hidden="true"
    >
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
        {cardinals.map(({ label, deg }) => (
          <text
            key={deg}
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
        className="fill-amber-500"
      />
      <path
        d="M-4.5 -46 H4.5 L0 -37.5 Z"
        transform={`rotate(${apparentWindDeg})`}
        className="fill-sky-400"
      />
      <path
        data-testid="compass-wave-marker"
        d="M-6.5 -43.5 L0 -36.5 L6.5 -43.5"
        transform={`rotate(${waveDeg})`}
        className="fill-none stroke-teal-400"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Seen from astern: the needle is the mast, leaning right when heeled to starboard. */
export function Clinometer({ rollRad, compact = false }: { rollRad: number; compact?: boolean }) {
  const needleDeg = Math.max(-HEEL_LIMIT_DEG, Math.min(HEEL_LIMIT_DEG, rollRad * RAD_TO_DEG));
  return (
    <svg
      viewBox="-40 -50 80 54"
      className={compact ? "h-11 w-16 shrink-0" : "h-16 w-24 shrink-0"}
      aria-hidden="true"
    >
      <path
        d="M-32.53 -32.53 A46 46 0 0 1 32.53 -32.53"
        className="fill-none stroke-white/20"
        strokeWidth="1.2"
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
        <line y2="-37" className="stroke-emerald-300" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M-11 -3 H11 C9 2 5 3.5 0 3.5 C-5 3.5 -9 2 -11 -3 Z" className="fill-emerald-300" />
      </g>
    </svg>
  );
}

/** Magnitude and side of a boat-frame angle, such as 32° P. */
export function SidedAngle({ rad, fractionDigits }: { rad: number; fractionDigits?: number }) {
  const { t } = useTranslation();
  const { magnitude, side } = formatSidedDeg(rad, fractionDigits);
  return (
    <>
      {magnitude}°<HudUnit>{side === "center" ? "" : t(`side.${side}Short`)}</HudUnit>
    </>
  );
}

/** A small field name with its provenance beside it. */
export function FieldLabel({ label, field }: { label: ReactNode; field: TelemetryFieldKey }) {
  return (
    <dt className="flex items-baseline gap-1.5 text-xs text-slate-300">
      {label}
      <DerivedBadge field={field} />
    </dt>
  );
}

export function WindRow({
  label,
  swatchClass,
  speedMps,
  speedUnit,
  locale,
  speedField,
  directionField,
  children,
}: {
  label: string;
  swatchClass: string;
  speedMps: number;
  speedUnit: SpeedUnit;
  locale: AppLocale;
  speedField: TelemetryFieldKey;
  directionField: TelemetryFieldKey;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[1fr_auto_4.5rem] items-baseline gap-x-2">
      <dt className="flex items-center gap-2 text-xs text-slate-300">
        <span className={`size-2 rounded-full ${swatchClass}`} />
        {label}
      </dt>
      <dd className="flex flex-col items-end font-mono text-base leading-5">
        <span>
          {formatSpeed(speedMps, speedUnit)}
          <HudUnit>{speedUnitLabel(speedUnit, locale)}</HudUnit>
        </span>
        <DerivedBadge field={speedField} />
      </dd>
      <dd className="flex flex-col items-end font-mono text-base leading-5">
        <span>{children}</span>
        <DerivedBadge field={directionField} />
      </dd>
    </div>
  );
}

export function MobileHudCollapseButton({ onClick }: { onClick?: (() => void) | undefined }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-testid="btn-collapse-mobile-hud"
      aria-label={t("hud.collapseMobile")}
      onClick={onClick}
      className={`grid size-6 cursor-pointer place-items-center rounded-md text-slate-300 transition-colors hover:bg-white/10 hover:text-white ${FOCUS_RING}`}
    >
      <svg
        viewBox="0 0 16 16"
        className="size-3.5 fill-none stroke-current"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4.5 9.5 8 6l3.5 3.5" />
      </svg>
    </button>
  );
}

export function RigReadout({
  label,
  angleRad,
  field,
}: {
  label: string;
  angleRad: number;
  field: TelemetryFieldKey;
}) {
  return (
    <div>
      <dt className="text-xs text-slate-300">{label}</dt>
      <dd className="flex flex-col items-start font-mono text-base leading-5 whitespace-nowrap">
        <span>
          <SidedAngle rad={angleRad} />
        </span>
        <DerivedBadge field={field} />
      </dd>
    </div>
  );
}
