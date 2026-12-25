/** Centralized dark-maritime palette tokens shared across 2D charts, polar plots, and time-series. */
export const CHART_PALETTE = {
  background: "#071321",
  grid: "rgba(148, 163, 184, 0.12)",
  boundaryStroke: "rgba(251, 191, 36, 0.35)",
  startGateStroke: "rgba(250, 204, 21, 0.85)",
  finishGateStroke: "rgba(56, 189, 248, 0.85)",
  laylinePort: "rgba(248, 113, 113, 0.65)",
  laylineStarboard: "rgba(52, 211, 153, 0.65)",
  liveTrail: "rgba(34, 211, 238, 0.85)",
  velocityVector: "rgba(52, 211, 153, 0.65)",
  primaryBoat: "#34d399",
  ghostBoat: "#38bdf8",
  comparisonDefault: "#f59e0b",
  boatStroke: "#020617",
  defaultMark: "#f97316",
  tackMarker: "#fbbf24",
  gybeMarker: "#38bdf8",
  windArrow: "#f59e0b",
  windShaft: "rgba(245, 158, 11, 0.85)",
  compassBg: "rgba(2, 6, 23, 0.72)",
  compassBorder: "rgba(255, 255, 255, 0.16)",
  labelText: "rgba(226, 232, 240, 0.92)",
  scaleBar: "rgba(226, 232, 240, 0.78)",
  scaleText: "rgba(226, 232, 240, 0.85)",
  breakwaterFill: "rgba(100, 116, 139, 0.85)",
  pierFill: "rgba(180, 140, 96, 0.85)",
  obstacleStroke: "rgba(226, 232, 240, 0.45)",
  beaconRed: "#ef4444",
  beaconGreen: "#22c55e",
  beaconWhite: "#e2e8f0",
} as const;

export const TRACK_COLOR_SCALE = {
  peak: "#34d399",
  fast: "#22d3ee",
  medium: "#38bdf8",
  slow: "#f59e0b",
  muted: "#64748b",
  drift: "#94a3b8",
} as const;

export const ANALYTICS_CHANNEL_COLORS = {
  sog: "#22d3ee",
  polar: "#34d399",
  vmg: "#38bdf8",
  heel: "#fbbf24",
  tws: "#a78bfa",
  rudder: "#fb7185",
} as const;

export const POLAR_PALETTE = {
  noGoFill: "rgba(244, 63, 94, 0.22)",
  noGoStroke: "rgba(251, 113, 133, 0.55)",
  hoverRay: "rgba(226, 232, 240, 0.35)",
  scatterNull: "rgba(148, 163, 184, 0.35)",
  scatterPeak: "rgba(52, 211, 153, 0.72)",
  scatterGood: "rgba(34, 211, 238, 0.65)",
  scatterLow: "rgba(251, 191, 36, 0.68)",
} as const;
