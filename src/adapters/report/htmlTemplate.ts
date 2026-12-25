import type { CourseSpec, MissionScorecard, ReportLocalizer, SpeedUnit } from "@/contracts";
import type { VoyageAnalytics } from "@/domain";
import { escapeHtml, formatClock, formatDistance, formatSpeed } from "./formatters";

export interface ScorecardTemplateModel {
  readonly localizer: ReportLocalizer;
  readonly scorecard: MissionScorecard;
  readonly missionTitle: string;
  readonly vesselName: string;
  readonly courseName: string;
  readonly trackName: string;
  readonly completedAtText: string;
  readonly accent: string;
  readonly gradeLabel: string;
  readonly statusLabel: string;
  readonly meanSog: string;
  readonly maxSog: string;
  readonly meanPolar: string;
  readonly polarCoverage: string;
  readonly maxHeel: string;
  readonly maneuversCount: string;
  readonly trackSvg: string;
  readonly polarSvg: string;
  readonly analytics: VoyageAnalytics | null;
  readonly course: CourseSpec | null | undefined;
  readonly speedUnit: SpeedUnit;
}

function renderDimensionsHtml(scorecard: MissionScorecard, localizer: ReportLocalizer): string {
  return scorecard.dimensions
    .map((dim) => {
      const pct = Math.max(0, Math.min(100, dim.score));
      return `
        <div class="dim-row">
          <div class="dim-head">
            <span>${escapeHtml(localizer.resolveDimensionLabel(dim.labelKey))} <small>(${dim.weightPct.toFixed(0)}%)</small></span>
            <span class="mono">${dim.score.toFixed(1)} / 100 · +${dim.weightedPoints.toFixed(1)}</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
        </div>`;
    })
    .join("");
}

function renderObjectivesHtml(scorecard: MissionScorecard, localizer: ReportLocalizer): string {
  const s = localizer.strings;
  return scorecard.objectives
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
          <span class="obj-label">${escapeHtml(localizer.resolveObjectiveLabel(obj.labelKey))}${escapeHtml(progressText)}</span>
          <span class="obj-req">${escapeHtml(obj.required ? s.required : s.optional)}</span>
        </li>`;
    })
    .join("");
}

function renderManeuversTableHtml(
  analytics: VoyageAnalytics | null,
  localizer: ReportLocalizer,
  speedUnit: SpeedUnit,
): string {
  const s = localizer.strings;
  const maneuvers = analytics?.maneuvers ?? [];
  if (maneuvers.length === 0) {
    return `<p class="muted">${escapeHtml(s.noManeuvers)}</p>`;
  }
  return `<table>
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
                    : localizer.formatSeconds(m.recoverySec, 1);
                return `<tr>
                  <td class="mono">${escapeHtml(formatClock(m.timestampSec))}</td>
                  <td>${escapeHtml(kindLabel)}</td>
                  <td>${escapeHtml(fromLabel)} → ${escapeHtml(toLabel)}</td>
                  <td class="mono">${escapeHtml(formatSpeed(m.preSpeedMps, speedUnit, localizer))}</td>
                  <td class="mono">${escapeHtml(formatSpeed(m.minSpeedMps, speedUnit, localizer))}</td>
                  <td class="mono">${m.speedLossPct.toFixed(1)}%</td>
                  <td class="mono">${escapeHtml(recoveryLabel)}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>`;
}

function renderPenaltiesTableHtml(
  scorecard: MissionScorecard,
  course: CourseSpec | null | undefined,
  localizer: ReportLocalizer,
): string {
  const s = localizer.strings;
  if (scorecard.penalties.length === 0) {
    return `<p class="muted">${escapeHtml(s.noPenalties)}</p>`;
  }
  return `<table>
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
                const label = localizer.resolvePenaltyLabel(p.kind);
                const resolvedTarget = localizer.resolveCollisionTargetLabel(
                  p.kind,
                  p.targetId ?? "",
                  course ?? null,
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
}

export function renderScorecardDocument(model: ScorecardTemplateModel): string {
  const { localizer, scorecard, accent } = model;
  const s = localizer.strings;
  const units = localizer.units;
  const dimensionRows = renderDimensionsHtml(scorecard, localizer);
  const objectiveRows = renderObjectivesHtml(scorecard, localizer);
  const maneuverTable = renderManeuversTableHtml(model.analytics, localizer, model.speedUnit);
  const penaltyTable = renderPenaltiesTableHtml(scorecard, model.course, localizer);

  return `<!doctype html>
<html lang="${localizer.locale}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(s.titlePrefix)} — ${escapeHtml(model.missionTitle)}</title>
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
        <h1>${escapeHtml(model.missionTitle)}</h1>
        <div class="meta-line">
          <span><strong>${escapeHtml(s.vessel)}${escapeHtml(units.colon)}</strong>${escapeHtml(model.vesselName)}</span>
          <span><strong>${escapeHtml(s.course)}${escapeHtml(units.colon)}</strong>${escapeHtml(model.courseName)}</span>
          <span><strong>${escapeHtml(s.completedAt)}${escapeHtml(units.colon)}</strong><span class="mono">${escapeHtml(model.completedAtText)}</span></span>
          <span><strong>${escapeHtml(s.track)}${escapeHtml(units.colon)}</strong>${escapeHtml(model.trackName)}</span>
        </div>
      </div>
      <div class="score-card">
        <div class="score-num">${scorecard.totalScore.toFixed(1)}</div>
        <div class="grade-pill">${escapeHtml(model.gradeLabel)}${model.gradeLabel === model.statusLabel ? "" : ` · ${escapeHtml(model.statusLabel)}`}</div>
        <div class="score-sub mono">${escapeHtml(s.baseScore)} ${scorecard.baseScore.toFixed(1)} / ${escapeHtml(s.penaltiesDeducted)} -${scorecard.totalPenaltyPoints.toFixed(1)}</div>
      </div>
    </header>

    <section>
      <h2>${escapeHtml(s.kpiSection)}</h2>
      <div class="kpi-grid">
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.duration)}</div><div class="kpi-value">${escapeHtml(localizer.formatDuration(scorecard.durationSec))}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.distance)}</div><div class="kpi-value">${escapeHtml(formatDistance(scorecard.distanceM, localizer))}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.meanSog)}</div><div class="kpi-value">${escapeHtml(model.meanSog)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.maxSog)}</div><div class="kpi-value">${escapeHtml(model.maxSog)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.meanPolar)}</div><div class="kpi-value">${escapeHtml(model.meanPolar)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.polarCoverage)}</div><div class="kpi-value">${escapeHtml(model.polarCoverage)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.maxHeel)}</div><div class="kpi-value">${escapeHtml(model.maxHeel)}</div></div>
        <div class="kpi"><div class="kpi-label">${escapeHtml(s.maneuversCount)}</div><div class="kpi-value">${escapeHtml(model.maneuversCount)}</div></div>
      </div>
    </section>

    <section class="two-col">
      <div>
        <h2>${escapeHtml(s.trackSection)}</h2>
        ${model.trackSvg}
      </div>
      <div>
        <h2>${escapeHtml(s.polarSection)}</h2>
        ${model.polarSvg}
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
