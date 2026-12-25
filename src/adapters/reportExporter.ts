import {
  MPS_TO_KNOTS,
  RAD_TO_DEG,
  SHARED_DIMENSION_LABELS,
  SHARED_MISSION_TITLES,
  SHARED_OBJECTIVE_LABELS,
  SHARED_PENALTY_LABELS,
  SHARED_REPORT_STRINGS,
  SHARED_UNIT_LABELS,
  normalizeLocale,
  resolveCollisionTargetLabel,
  resolveCourseName,
  resolveCourseNameById,
  resolveDatasetDisplayName,
  resolveGradeLabel,
  resolveMarkLabel,
  resolveVesselName,
  type AppLocale,
  type CourseSpec,
  type MissionScorecard,
  type SharedReportStrings,
  type SpeedUnit,
  type TelemetryDataset,
} from "@/contracts";
import {
  computeOptimalVmgAngles,
  getVesselProfile,
  samplePolarSpeedMps,
  type VoyageAnalytics,
} from "@/domain";

export interface ExportScorecardHtmlOptions {
  readonly course?: CourseSpec | null;
  readonly missionTitle?: string;
  readonly speedUnit?: SpeedUnit;
}

/** Escapes text for safe embedding inside HTML elements and quoted attributes. */
export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

function formatSeconds(sec: number, locale: AppLocale, fractionDigits = 1): string {
  const unit = SHARED_UNIT_LABELS[locale].seconds;
  if (!Number.isFinite(sec) || sec <= 0) {
    return locale === "zh-CN" ? `0 ${unit}` : `0${unit}`;
  }
  const formatted = sec.toFixed(fractionDigits);
  return locale === "zh-CN" ? `${formatted} ${unit}` : `${formatted}${unit}`;
}

function formatDurationKpi(sec: number, locale: AppLocale): string {
  const unit = SHARED_UNIT_LABELS[locale].seconds;
  if (!Number.isFinite(sec) || sec <= 0) {
    return locale === "zh-CN" ? `0 ${unit}` : `0${unit}`;
  }
  const total = Math.round(sec);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  if (mins === 0) {
    return locale === "zh-CN" ? `${rem} ${unit}` : `${rem}${unit}`;
  }
  return locale === "zh-CN"
    ? `${mins} 分 ${String(rem).padStart(2, "0")} ${unit}`
    : `${mins}m ${String(rem).padStart(2, "0")}${unit}`;
}

function formatDistance(meters: number, locale: AppLocale): string {
  const units = SHARED_UNIT_LABELS[locale];
  if (!Number.isFinite(meters) || meters <= 0) return `0 ${units.distanceM}`;
  const nm = meters / 1852;
  return meters >= 1000
    ? `${meters.toFixed(0)} ${units.distanceM} (${nm.toFixed(2)} ${units.distanceNm})`
    : `${meters.toFixed(1)} ${units.distanceM}`;
}

function convertSpeed(mps: number, speedUnit: SpeedUnit): number {
  switch (speedUnit) {
    case "knots":
      return mps * MPS_TO_KNOTS;
    case "mps":
      return mps;
    case "kmh":
      return mps * 3.6;
  }
}

function formatSpeed(mps: number, speedUnit: SpeedUnit, locale: AppLocale): string {
  if (!Number.isFinite(mps)) return "—";
  const unit = SHARED_UNIT_LABELS[locale].speed[speedUnit];
  return `${convertSpeed(mps, speedUnit).toFixed(1)} ${unit}`;
}

function formatCompletedAtUtc(completedAtMs: number, locale: AppLocale): string {
  const formatted = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(completedAtMs));
  return `${formatted} UTC`;
}

function formatLabelKey(key: string): string {
  const leaf = key.includes(".") ? key.slice(key.lastIndexOf(".") + 1) : key;
  return leaf
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replaceAll(/[-_]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

function resolveDimensionLabel(labelKey: string, locale: AppLocale): string {
  const leaf = labelKey.includes(".") ? labelKey.slice(labelKey.lastIndexOf(".") + 1) : labelKey;
  const dims = SHARED_DIMENSION_LABELS[locale] as Readonly<Record<string, string>>;
  return dims[leaf] ?? formatLabelKey(labelKey);
}

function resolveObjectiveLabel(labelKey: string, locale: AppLocale): string {
  const leaf = labelKey.includes(".") ? labelKey.slice(labelKey.lastIndexOf(".") + 1) : labelKey;
  const objs = SHARED_OBJECTIVE_LABELS[locale] as Readonly<Record<string, string>>;
  return objs[leaf] ?? formatLabelKey(labelKey);
}

function gradeAccentColor(grade: MissionScorecard["grade"]): string {
  switch (grade) {
    case "S":
      return "#0ea5e9";
    case "A":
      return "#10b981";
    case "B":
      return "#22c55e";
    case "C":
      return "#f59e0b";
    case "D":
      return "#f97316";
    case "Incomplete":
      return "#ef4444";
  }
}

function renderTrackSvg(
  dataset: TelemetryDataset | null,
  analytics: VoyageAnalytics | null,
  course: CourseSpec | null | undefined,
  strings: SharedReportStrings,
  locale: AppLocale,
): string {
  const units = SHARED_UNIT_LABELS[locale];
  const frames = dataset?.frames ?? [];
  const hasCourse =
    course !== null &&
    course !== undefined &&
    (course.marks.length > 0 ||
      course.obstacles.length > 0 ||
      course.startGate !== undefined ||
      course.finishGate !== undefined);

  if (frames.length === 0 && !hasCourse) {
    return `<div class="empty-box">${escapeHtml(strings.noTrackData)}</div>`;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const includePoint = (x: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  for (const f of frames) includePoint(f.x, f.z);
  if (course) {
    for (const m of course.marks) includePoint(m.anchorX, m.anchorZ);
    for (const o of course.obstacles) {
      const r = Math.hypot(o.halfWidthM, o.halfLengthM);
      includePoint(o.x - r, o.z - r);
      includePoint(o.x + r, o.z + r);
    }
    if (course.startGate) {
      includePoint(course.startGate.port.x, course.startGate.port.z);
      includePoint(course.startGate.starboard.x, course.startGate.starboard.z);
    }
    if (course.finishGate) {
      includePoint(course.finishGate.port.x, course.finishGate.port.z);
      includePoint(course.finishGate.starboard.x, course.finishGate.starboard.z);
    }
  }

  if (!Number.isFinite(minX)) {
    minX = -50;
    maxX = 50;
    minZ = -50;
    maxZ = 50;
  }

  const W = 380;
  const H = 260;
  const PAD = 26;
  const spanX = Math.max(20, maxX - minX);
  const spanZ = Math.max(20, maxZ - minZ);
  const scale = Math.min((W - 2 * PAD) / spanX, (H - 2 * PAD) / spanZ);
  const midX = (minX + maxX) / 2;
  const midZ = (minZ + maxZ) / 2;

  const sx = (x: number) => W / 2 + (x - midX) * scale;
  const sy = (z: number) => H / 2 + (z - midZ) * scale;

  const parts: string[] = [
    `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="${escapeHtml(strings.trackSection)}">`,
    `<rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="#0f172a"/>`,
  ];

  // Subtle nautical grid
  for (let i = 1; i < 6; i++) {
    const gx = (W / 6) * i;
    parts.push(
      `<line x1="${gx.toFixed(1)}" y1="0" x2="${gx.toFixed(1)}" y2="${H}" stroke="#1e293b" stroke-width="1"/>`,
    );
  }
  for (let i = 1; i < 4; i++) {
    const gy = (H / 4) * i;
    parts.push(
      `<line x1="0" y1="${gy.toFixed(1)}" x2="${W}" y2="${gy.toFixed(1)}" stroke="#1e293b" stroke-width="1"/>`,
    );
  }

  // Harbor obstacles
  if (course) {
    for (const obs of course.obstacles) {
      const cx = sx(obs.x);
      const cy = sy(obs.z);
      const rw = Math.max(3, obs.halfWidthM * 2 * scale);
      const rh = Math.max(3, obs.halfLengthM * 2 * scale);
      const deg = (obs.yawRad * RAD_TO_DEG).toFixed(1);
      const fill =
        obs.kind === "breakwater" ? "#64748b" : obs.kind === "dock" ? "#b45309" : "#94a3b8";
      parts.push(
        `<rect x="${(cx - rw / 2).toFixed(1)}" y="${(cy - rh / 2).toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" fill="${fill}" stroke="#cbd5e1" stroke-width="0.8" transform="rotate(${deg} ${cx.toFixed(1)} ${cy.toFixed(1)})"/>`,
      );
    }

    const drawGate = (gate: NonNullable<CourseSpec["startGate"]>, color: string) => {
      parts.push(
        `<line x1="${sx(gate.port.x).toFixed(1)}" y1="${sy(gate.port.z).toFixed(1)}" x2="${sx(gate.starboard.x).toFixed(1)}" y2="${sy(gate.starboard.z).toFixed(1)}" stroke="${color}" stroke-width="2" stroke-dasharray="4 3"/>`,
      );
    };
    if (course.startGate) drawGate(course.startGate, "#22c55e");
    if (course.finishGate) drawGate(course.finishGate, "#38bdf8");

    for (const mark of course.marks) {
      const mx = sx(mark.anchorX);
      const my = sy(mark.anchorZ);
      const color = mark.color ?? "#f97316";
      const label = resolveMarkLabel(mark, locale);
      parts.push(
        `<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="4.5" fill="${escapeHtml(color)}" stroke="#ffffff" stroke-width="1.2"/>`,
        `<text x="${(mx + 7).toFixed(1)}" y="${(my + 3).toFixed(1)}" fill="#e2e8f0" font-size="9" font-family="ui-monospace,monospace">${escapeHtml(label)}</text>`,
      );
    }
  }

  // Track polyline (downsampled to <= 320 vertices for compact offline HTML)
  if (frames.length > 0) {
    const stride = Math.max(1, Math.ceil(frames.length / 320));
    const coords: string[] = [];
    for (let i = 0; i < frames.length; i += stride) {
      const f = frames[i]!;
      coords.push(`${sx(f.x).toFixed(1)},${sy(f.z).toFixed(1)}`);
    }
    const last = frames[frames.length - 1]!;
    coords.push(`${sx(last.x).toFixed(1)},${sy(last.z).toFixed(1)}`);
    parts.push(
      `<polyline points="${coords.join(" ")}" fill="none" stroke="#38bdf8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
    const first = frames[0]!;
    parts.push(
      `<circle cx="${sx(first.x).toFixed(1)}" cy="${sy(first.z).toFixed(1)}" r="4" fill="#22c55e" stroke="#0f172a" stroke-width="1.2"/>`,
      `<circle cx="${sx(last.x).toFixed(1)}" cy="${sy(last.z).toFixed(1)}" r="4" fill="#f43f5e" stroke="#0f172a" stroke-width="1.2"/>`,
    );
  }

  // Maneuver markers
  if (analytics) {
    for (const m of analytics.maneuvers) {
      const mx = sx(m.worldX);
      const my = sy(m.worldZ);
      const color = m.kind === "tack" ? "#facc15" : "#c084fc";
      parts.push(
        `<polygon points="${mx.toFixed(1)},${(my - 4).toFixed(1)} ${(mx + 4).toFixed(1)},${my.toFixed(1)} ${mx.toFixed(1)},${(my + 4).toFixed(1)} ${(mx - 4).toFixed(1)},${my.toFixed(1)}" fill="${color}" stroke="#0f172a" stroke-width="0.8"/>`,
      );
    }
  }

  // North arrow
  parts.push(
    `<g transform="translate(${W - 22}, 22)">`,
    `<line x1="0" y1="10" x2="0" y2="-8" stroke="#94a3b8" stroke-width="1.4"/>`,
    `<polygon points="0,-11 -3.5,-4 3.5,-4" fill="#38bdf8"/>`,
    `<text x="0" y="20" text-anchor="middle" fill="#94a3b8" font-size="9" font-family="ui-monospace,monospace">${escapeHtml(units.cardinals.N)}</text>`,
    `</g>`,
  );

  // Scale bar
  const approxMeters = 60 / scale;
  const niceMeters =
    approxMeters >= 500
      ? 500
      : approxMeters >= 200
        ? 200
        : approxMeters >= 100
          ? 100
          : approxMeters >= 50
            ? 50
            : approxMeters >= 20
              ? 20
              : 10;
  const barPx = niceMeters * scale;
  parts.push(
    `<line x1="14" y1="${H - 14}" x2="${(14 + barPx).toFixed(1)}" y2="${H - 14}" stroke="#e2e8f0" stroke-width="2"/>`,
    `<text x="14" y="${H - 19}" fill="#cbd5e1" font-size="9" font-family="ui-monospace,monospace">${niceMeters} ${escapeHtml(units.distanceM)}</text>`,
    `</svg>`,
  );

  return parts.join("");
}

function renderPolarSvg(
  scorecard: MissionScorecard,
  analytics: VoyageAnalytics | null,
  strings: SharedReportStrings,
  locale: AppLocale,
  speedUnit: SpeedUnit,
): string {
  const vessel = getVesselProfile(scorecard.vesselProfileId);
  const speedUnitLabel = SHARED_UNIT_LABELS[locale].speed[speedUnit];
  const points = analytics?.points ?? [];
  const meanTws =
    points.length > 0 ? points.reduce((acc, p) => acc + p.twsMps, 0) / points.length : 7.5;
  const refTws = Math.max(
    3,
    Math.min(20, Number.isFinite(meanTws) && meanTws >= 0.5 ? meanTws : 7.5),
  );

  const W = 280;
  const H = 260;
  const cx = W / 2;
  const cy = H / 2;
  const R = 98;

  let maxSpeed = 2;
  for (let deg = 0; deg <= 180; deg += 5) {
    const s = samplePolarSpeedMps(vessel, refTws, (deg * Math.PI) / 180);
    if (s > maxSpeed) maxSpeed = s;
  }
  for (const p of points) {
    if (p.sogMps > maxSpeed) maxSpeed = p.sogMps;
  }
  const ringMax = Math.ceil(maxSpeed * 1.15);

  const px = (twaRad: number, speedMps: number) =>
    cx + (Math.min(speedMps, ringMax) / ringMax) * R * Math.sin(twaRad);
  const py = (twaRad: number, speedMps: number) =>
    cy - (Math.min(speedMps, ringMax) / ringMax) * R * Math.cos(twaRad);

  const parts: string[] = [
    `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="${escapeHtml(strings.polarSection)}">`,
    `<rect x="0" y="0" width="${W}" height="${H}" rx="8" fill="#0f172a"/>`,
  ];

  // Concentric rings
  for (let r = 1; r <= 3; r++) {
    const radius = (R * r) / 3;
    const ringSpeed = convertSpeed((ringMax * r) / 3, speedUnit);
    parts.push(
      `<circle cx="${cx}" cy="${cy}" r="${radius.toFixed(1)}" fill="none" stroke="#1e293b" stroke-width="1"/>`,
      `<text x="${(cx + 3).toFixed(1)}" y="${(cy - radius + 10).toFixed(1)}" fill="#64748b" font-size="8" font-family="ui-monospace,monospace">${ringSpeed.toFixed(1)} ${escapeHtml(speedUnitLabel)}</text>`,
    );
  }

  // Angle spokes
  for (const deg of [0, 45, 90, 135, 180, -135, -90, -45]) {
    const rad = (deg * Math.PI) / 180;
    const x2 = cx + R * Math.sin(rad);
    const y2 = cy - R * Math.cos(rad);
    parts.push(
      `<line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#1e293b" stroke-width="1"/>`,
    );
    if (deg >= 0) {
      const lx = cx + (R + 13) * Math.sin(rad);
      const ly = cy - (R + 13) * Math.cos(rad) + 3;
      parts.push(
        `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" fill="#94a3b8" font-size="8" font-family="ui-monospace,monospace">${deg}°</text>`,
      );
    }
  }

  // Theoretical polar envelope (both starboard + and port -)
  const stbdCurve: string[] = [];
  const portCurve: string[] = [];
  for (let deg = 0; deg <= 180; deg += 4) {
    const rad = (deg * Math.PI) / 180;
    const spd = samplePolarSpeedMps(vessel, refTws, rad);
    stbdCurve.push(`${px(rad, spd).toFixed(1)},${py(rad, spd).toFixed(1)}`);
    portCurve.push(`${px(-rad, spd).toFixed(1)},${py(-rad, spd).toFixed(1)}`);
  }
  parts.push(
    `<polyline points="${stbdCurve.join(" ")}" fill="none" stroke="#38bdf8" stroke-width="1.8"/>`,
    `<polyline points="${portCurve.join(" ")}" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-dasharray="4 2"/>`,
  );

  // Optimal VMG ticks
  const opt = computeOptimalVmgAngles(vessel, refTws);
  for (const sign of [1, -1]) {
    const ux = px(sign * opt.upwindTwaRad, opt.upwindTargetSpeedMps);
    const uy = py(sign * opt.upwindTwaRad, opt.upwindTargetSpeedMps);
    const dx = px(sign * opt.downwindTwaRad, opt.downwindTargetSpeedMps);
    const dy = py(sign * opt.downwindTwaRad, opt.downwindTargetSpeedMps);
    parts.push(
      `<circle cx="${ux.toFixed(1)}" cy="${uy.toFixed(1)}" r="3" fill="#10b981"/>`,
      `<circle cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="3" fill="#f59e0b"/>`,
    );
  }

  // Sailed scatter dots (downsampled <= 160 points)
  if (points.length > 0) {
    const stride = Math.max(1, Math.ceil(points.length / 160));
    for (let i = 0; i < points.length; i += stride) {
      const p = points[i]!;
      const dotX = px(p.twaRad, p.sogMps);
      const dotY = py(p.twaRad, p.sogMps);
      const color =
        p.polarEfficiencyPct === null
          ? "#64748b"
          : p.polarEfficiencyPct >= 90
            ? "#22c55e"
            : p.polarEfficiencyPct >= 75
              ? "#f59e0b"
              : "#f43f5e";
      parts.push(
        `<circle cx="${dotX.toFixed(1)}" cy="${dotY.toFixed(1)}" r="2" fill="${color}" fill-opacity="0.75"/>`,
      );
    }
  } else {
    parts.push(
      `<text x="${cx}" y="${H - 10}" text-anchor="middle" fill="#64748b" font-size="9">${escapeHtml(strings.noPolarData)}</text>`,
    );
  }

  parts.push(
    `<text x="10" y="${H - 8}" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${escapeHtml(strings.twsLabel)} ${escapeHtml(formatSpeed(refTws, speedUnit, locale))}</text>`,
    `</svg>`,
  );

  return parts.join("");
}

/**
 * Generates a completely self-contained, offline, printable HTML5 assessment report with inline
 * CSS (`@media print` A4 rules), inline SVG 2D track & polar envelope plots, KPI cards,
 * dimension breakdown bars, and maneuver/penalty tables. Contains zero external URLs or scripts.
 */
export function exportScorecardHtml(
  scorecard: MissionScorecard,
  dataset: TelemetryDataset | null,
  analytics: VoyageAnalytics | null,
  locale: string = "en",
  options: ExportScorecardHtmlOptions = {},
): string {
  const loc = normalizeLocale(locale);
  const speedUnit: SpeedUnit = options.speedUnit ?? "knots";
  const s = SHARED_REPORT_STRINGS[loc];
  const units = SHARED_UNIT_LABELS[loc];

  const vesselName = resolveVesselName(scorecard.vesselProfileId, loc);
  const missionTitle =
    options.missionTitle ?? SHARED_MISSION_TITLES[loc][scorecard.missionId] ?? scorecard.missionId;
  const courseName = options.course
    ? resolveCourseName(options.course, loc)
    : resolveCourseNameById(scorecard.courseId, loc);
  const trackName = dataset ? resolveDatasetDisplayName(dataset.meta, loc) : "—";
  const completedAtText = formatCompletedAtUtc(scorecard.completedAtMs, loc);
  const accent = gradeAccentColor(scorecard.grade);
  const gradeLabel = resolveGradeLabel(scorecard.grade, loc);
  const statusLabel = scorecard.completionStatus === "completed" ? s.completed : s.incomplete;

  const meanSog =
    analytics?.summary.empty === false
      ? formatSpeed(analytics.summary.meanSogMps, speedUnit, loc)
      : "—";
  const maxSog =
    analytics?.summary.empty === false
      ? formatSpeed(analytics.summary.maxSogMps, speedUnit, loc)
      : "—";
  const meanPolar =
    scorecard.meanPolarEfficiencyPct !== null
      ? `${scorecard.meanPolarEfficiencyPct.toFixed(1)}%`
      : "—";
  const polarCoverage = `${(scorecard.validPolarRatio * 100).toFixed(0)}%`;
  const maxHeel = `${(scorecard.maxAbsRollRad * RAD_TO_DEG).toFixed(1)}°`;
  const maneuversCount = analytics
    ? `${analytics.summary.tackCount} / ${analytics.summary.gybeCount}`
    : "0 / 0";

  const dimensionRows = scorecard.dimensions
    .map((dim) => {
      const pct = Math.max(0, Math.min(100, dim.score));
      return `
        <div class="dim-row">
          <div class="dim-head">
            <span>${escapeHtml(resolveDimensionLabel(dim.labelKey, loc))} <small>(${dim.weightPct.toFixed(0)}%)</small></span>
            <span class="mono">${dim.score.toFixed(1)} / 100 · +${dim.weightedPoints.toFixed(1)}</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
        </div>`;
    })
    .join("");

  const objectiveRows = scorecard.objectives
    .map((obj) => {
      const badgeClass = obj.completed ? "badge-pass" : "badge-miss";
      const badgeText = obj.completed ? s.pass : s.miss;
      const progressText =
        obj.currentValue !== undefined && obj.targetValue !== undefined
          ? ` (${obj.currentValue.toFixed(1)} / ${obj.targetValue.toFixed(1)})`
          : "";
      return `
        <li class="obj-item">
          <span class="badge ${badgeClass}">${escapeHtml(badgeText)}</span>
          <span class="obj-label">${escapeHtml(resolveObjectiveLabel(obj.labelKey, loc))}${escapeHtml(progressText)}</span>
          <span class="obj-req">${escapeHtml(obj.required ? s.required : s.optional)}</span>
        </li>`;
    })
    .join("");

  const maneuvers = analytics?.maneuvers ?? [];
  const maneuverTable =
    maneuvers.length === 0
      ? `<p class="muted">${escapeHtml(s.noManeuvers)}</p>`
      : `<table>
          <thead>
            <tr>
              <th>${escapeHtml(s.colTime)}</th>
              <th>${escapeHtml(s.colKind)}</th>
              <th>${escapeHtml(s.colTransition)}</th>
              <th>${escapeHtml(s.colPreSpeed)}</th>
              <th>${escapeHtml(s.colMinSpeed)}</th>
              <th>${escapeHtml(s.colLoss)}</th>
              <th>${escapeHtml(s.colRecovery)}</th>
            </tr>
          </thead>
          <tbody>
            ${maneuvers
              .map((m) => {
                const kindLabel = m.kind === "tack" ? s.tack : s.gybe;
                const fromLabel = m.fromTack === "port" ? s.port : s.starboard;
                const toLabel = m.toTack === "port" ? s.port : s.starboard;
                const recoveryLabel =
                  m.status === "pending" || m.recoverySec === null
                    ? s.pending
                    : formatSeconds(m.recoverySec, loc, 1);
                return `<tr>
                  <td class="mono">${escapeHtml(formatClock(m.timestampSec))}</td>
                  <td>${escapeHtml(kindLabel)}</td>
                  <td>${escapeHtml(fromLabel)} → ${escapeHtml(toLabel)}</td>
                  <td class="mono">${escapeHtml(formatSpeed(m.preSpeedMps, speedUnit, loc))}</td>
                  <td class="mono">${escapeHtml(formatSpeed(m.minSpeedMps, speedUnit, loc))}</td>
                  <td class="mono">${m.speedLossPct.toFixed(1)}%</td>
                  <td class="mono">${escapeHtml(recoveryLabel)}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>`;

  const penaltyTable =
    scorecard.penalties.length === 0
      ? `<p class="muted">${escapeHtml(s.noPenalties)}</p>`
      : `<table>
          <thead>
            <tr>
              <th>${escapeHtml(s.colTime)}</th>
              <th>${escapeHtml(s.colKind)}</th>
              <th>${escapeHtml(s.colTarget)}</th>
              <th>${escapeHtml(s.colPoints)}</th>
            </tr>
          </thead>
          <tbody>
            ${scorecard.penalties
              .map((p) => {
                const label = SHARED_PENALTY_LABELS[loc][p.kind] ?? p.kind;
                const resolvedTarget = resolveCollisionTargetLabel(
                  p.kind,
                  p.targetId ?? "",
                  options.course ?? null,
                  loc,
                );
                const targetLabel = resolvedTarget || "—";
                return `<tr>
                  <td class="mono">${escapeHtml(formatClock(p.timestampSec))}</td>
                  <td>${escapeHtml(label)}</td>
                  <td>${escapeHtml(targetLabel)}</td>
                  <td class="mono penalty-pts">-${Math.abs(p.points).toFixed(1)}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>`;

  const trackSvg = renderTrackSvg(dataset, analytics, options.course, s, loc);
  const polarSvg = renderPolarSvg(scorecard, analytics, s, loc, speedUnit);

  return `<!doctype html>
<html lang="${loc}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(s.titlePrefix)} — ${escapeHtml(missionTitle)}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: #020617;
      color: #e2e8f0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      line-height: 1.5;
    }
    .page {
      max-width: 920px;
      margin: 0 auto;
      background: #0f172a;
      border: 1px solid #1e293b;
      border-radius: 14px;
      padding: 24px 28px;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 20px;
      border-bottom: 1px solid #1e293b;
      padding-bottom: 16px;
      margin-bottom: 18px;
    }
    .eyebrow {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: #38bdf8;
      font-weight: 600;
    }
    h1 { margin: 4px 0 6px; font-size: 22px; color: #f8fafc; }
    .meta-line { color: #94a3b8; font-size: 12px; display: flex; flex-wrap: wrap; gap: 14px; }
    .score-card {
      text-align: right;
      min-width: 170px;
      background: #020617;
      border: 1px solid ${accent};
      border-radius: 12px;
      padding: 12px 16px;
    }
    .score-num {
      font-size: 32px;
      font-weight: 700;
      color: #f8fafc;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      line-height: 1.1;
    }
    .grade-pill {
      display: inline-block;
      margin-top: 6px;
      padding: 2px 10px;
      border-radius: 999px;
      background: ${accent};
      color: #020617;
      font-weight: 700;
      font-size: 12px;
    }
    .score-sub { margin-top: 6px; font-size: 11px; color: #94a3b8; }
    h2 {
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #94a3b8;
      margin: 20px 0 10px;
      border-bottom: 1px solid #1e293b;
      padding-bottom: 5px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    .kpi {
      background: #020617;
      border: 1px solid #1e293b;
      border-radius: 8px;
      padding: 10px 12px;
    }
    .kpi-label { font-size: 11px; color: #94a3b8; }
    .kpi-value {
      margin-top: 3px;
      font-size: 16px;
      font-weight: 600;
      color: #f8fafc;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    .two-col {
      display: grid;
      grid-template-columns: 1.3fr 1fr;
      gap: 16px;
      align-items: start;
    }
    .chart-svg { width: 100%; height: auto; display: block; border: 1px solid #1e293b; border-radius: 8px; }
    .dim-row { margin-bottom: 10px; }
    .dim-head { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px; }
    .dim-head small { color: #94a3b8; }
    .bar-track { height: 7px; border-radius: 999px; background: #1e293b; overflow: hidden; }
    .bar-fill { height: 100%; background: #38bdf8; border-radius: 999px; }
    .obj-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; }
    .obj-item {
      display: flex;
      align-items: center;
      gap: 8px;
      background: #020617;
      border: 1px solid #1e293b;
      border-radius: 6px;
      padding: 6px 10px;
    }
    .obj-label { flex: 1; }
    .obj-req { font-size: 11px; color: #94a3b8; }
    .badge {
      font-size: 10px;
      font-weight: 700;
      padding: 2px 6px;
      border-radius: 4px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    .badge-pass { background: #064e3b; color: #6ee7b7; }
    .badge-miss { background: #7f1d1d; color: #fca5a5; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { padding: 7px 9px; border-bottom: 1px solid #1e293b; text-align: left; }
    th { color: #94a3b8; font-weight: 600; background: #020617; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
    .penalty-pts { color: #f87171; font-weight: 600; }
    .muted { color: #94a3b8; font-style: italic; margin: 6px 0; }
    .empty-box {
      padding: 24px;
      text-align: center;
      color: #94a3b8;
      border: 1px dashed #334155;
      border-radius: 8px;
    }
    footer {
      margin-top: 22px;
      padding-top: 10px;
      border-top: 1px solid #1e293b;
      font-size: 11px;
      color: #64748b;
      display: flex;
      justify-content: space-between;
    }
    @page { size: A4; margin: 12mm; }
    @media print {
      :root { color-scheme: light; }
      body { background: #ffffff; color: #0f172a; padding: 0; }
      .page { background: #ffffff; border: none; padding: 0; max-width: none; }
      h1 { color: #0f172a; }
      h2 { color: #334155; border-bottom-color: #cbd5e1; }
      .kpi, .obj-item, .score-card { background: #f8fafc; border-color: #cbd5e1; }
      .score-num, .kpi-value { color: #0f172a; }
      .meta-line, .kpi-label, .score-sub, .muted { color: #475569; }
      th { background: #f1f5f9; color: #334155; }
      th, td { border-bottom-color: #cbd5e1; }
      .bar-track { background: #e2e8f0; }
      .two-col, table { break-inside: avoid; }
    }
  </style>
</head>
<body>
  <main class="page">
    <header class="header">
      <div>
        <div class="eyebrow">${escapeHtml(s.titlePrefix)} · ${escapeHtml(s.subtitle)}</div>
        <h1>${escapeHtml(missionTitle)}</h1>
        <div class="meta-line">
          <span><strong>${escapeHtml(s.vessel)}${escapeHtml(units.colon)}</strong>${escapeHtml(vesselName)}</span>
          <span><strong>${escapeHtml(s.course)}${escapeHtml(units.colon)}</strong>${escapeHtml(courseName)}</span>
          <span><strong>${escapeHtml(s.completedAt)}${escapeHtml(units.colon)}</strong><span class="mono">${escapeHtml(completedAtText)}</span></span>
          <span><strong>${escapeHtml(s.track)}${escapeHtml(units.colon)}</strong>${escapeHtml(trackName)}</span>
        </div>
      </div>
      <div class="score-card">
        <div class="score-num">${scorecard.totalScore.toFixed(1)}</div>
        <div class="grade-pill">${escapeHtml(gradeLabel)}${gradeLabel === statusLabel ? "" : ` · ${escapeHtml(statusLabel)}`}</div>
        <div class="score-sub mono">${escapeHtml(s.baseScore)} ${scorecard.baseScore.toFixed(1)} / ${escapeHtml(s.penaltiesDeducted)} -${scorecard.totalPenaltyPoints.toFixed(1)}</div>
      </div>
    </header>

    <section>
      <h2>${escapeHtml(s.kpiSection)}</h2>
      <div class="kpi-grid">
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.duration)}</div><div class="kpi-value">${escapeHtml(formatDurationKpi(scorecard.durationSec, loc))}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.distance)}</div><div class="kpi-value">${escapeHtml(formatDistance(scorecard.distanceM, loc))}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.meanSog)}</div><div class="kpi-value">${escapeHtml(meanSog)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.maxSog)}</div><div class="kpi-value">${escapeHtml(maxSog)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.meanPolar)}</div><div class="kpi-value">${escapeHtml(meanPolar)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.polarCoverage)}</div><div class="kpi-value">${escapeHtml(polarCoverage)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.maxHeel)}</div><div class="kpi-value">${escapeHtml(maxHeel)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.maneuversCount)}</div><div class="kpi-value">${escapeHtml(maneuversCount)}</div></div>
      </div>
    </section>

    <section class="two-col">
      <div>
        <h2>${escapeHtml(s.trackSection)}</h2>
        ${trackSvg}
      </div>
      <div>
        <h2>${escapeHtml(s.polarSection)}</h2>
        ${polarSvg}
      </div>
    </section>

    <section class="two-col">
      <div>
        <h2>${escapeHtml(s.dimensionsSection)}</h2>
        ${dimensionRows}
      </div>
      <div>
        <h2>${escapeHtml(s.objectivesSection)}</h2>
        <ul class="obj-list">${objectiveRows}</ul>
      </div>
    </section>

    <section>
      <h2>${escapeHtml(s.maneuversSection)}</h2>
      ${maneuverTable}
    </section>

    <section>
      <h2>${escapeHtml(s.penaltiesSection)}</h2>
      ${penaltyTable}
    </section>

    <footer>
      <span>${escapeHtml(s.footerNote)}</span>
      <span class="mono">ID: ${escapeHtml(scorecard.id)}</span>
    </footer>
  </main>
</body>
</html>
`;
}

export interface ScorecardExportPayload {
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly scorecard: MissionScorecard;
}

/** Exports a `MissionScorecard` as a versioned JSON document with finite-number validation. */
export function exportScorecardJson(scorecard: MissionScorecard): string {
  const payload: ScorecardExportPayload = {
    schemaVersion: 1,
    exportedAt: new Date(scorecard.completedAtMs).toISOString(),
    scorecard,
  };
  return JSON.stringify(
    payload,
    (key, value: unknown) => {
      if (typeof value === "number" && !Number.isFinite(value)) {
        throw new Error(`Nonfinite scorecard value at ${key}`);
      }
      return value;
    },
    2,
  );
}
