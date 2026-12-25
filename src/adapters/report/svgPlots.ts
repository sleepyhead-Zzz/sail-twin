import {
  RAD_TO_DEG,
  type CourseSpec,
  type MissionScorecard,
  type ReportLocalizer,
  type SpeedUnit,
  type TelemetryDataset,
} from "@/contracts";
import {
  computeOptimalVmgAngles,
  getVesselProfile,
  samplePolarSpeedMps,
  type VoyageAnalytics,
} from "@/domain";
import { convertSpeed, escapeHtml, formatSpeed } from "./formatters";

export function renderTrackSvg(
  dataset: TelemetryDataset | null,
  analytics: VoyageAnalytics | null,
  course: CourseSpec | null | undefined,
  localizer: ReportLocalizer,
): string {
  const { strings, units } = localizer;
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
      const label = localizer.resolveMarkLabel(mark);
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

export function renderPolarSvg(
  scorecard: MissionScorecard,
  analytics: VoyageAnalytics | null,
  localizer: ReportLocalizer,
  speedUnit: SpeedUnit,
): string {
  const { strings, units } = localizer;
  const vessel = getVesselProfile(scorecard.vesselProfileId);
  const speedUnitLabel = units.speed[speedUnit];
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
    `<text x="10" y="${H - 8}" fill="#94a3b8" font-size="8.5" font-family="ui-monospace,monospace">${escapeHtml(strings.twsLabel)} ${escapeHtml(formatSpeed(refTws, speedUnit, localizer))}</text>`,
    `</svg>`,
  );

  return parts.join("");
}
