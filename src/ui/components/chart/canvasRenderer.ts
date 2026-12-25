import type {
  AppLocale,
  AppMode,
  CanonicalTelemetryFrame,
  CourseSpec,
  HarborObstacleSpec,
  TelemetryDataset,
  VesselProfile,
} from "@/contracts";
import {
  computeLaylines,
  computeOptimalVmgAngles,
  shouldRenderHarborObstacles,
  type VoyageAnalytics,
} from "@/domain";
import { multiVesselChannel, telemetryChannel } from "@/store";
import { formatMeters } from "../../format";
import { SHARED_UNIT_LABELS, resolveMarkLabel } from "../../i18n/sharedLabels";
import { CHART_PALETTE } from "../../palette";
import {
  clampCanvasLabelPosition,
  colorForTrackValue,
  pickScaleBarMeters,
  worldToChartCanvas,
  type ChartOverlayDataset,
  type ChartTrackColorMode,
  type ChartViewport,
} from "./projection";
import { drawSeaMapTiles, type TileCacheEntry } from "./tileCache";

function drawHarborObstacle(
  ctx: CanvasRenderingContext2D,
  obstacle: HarborObstacleSpec,
  vp: ChartViewport,
) {
  const center = worldToChartCanvas(obstacle.x, obstacle.z, vp);
  const wPx = Math.max(3, obstacle.halfWidthM * 2 * vp.pixelsPerMeter);
  const lPx = Math.max(3, obstacle.halfLengthM * 2 * vp.pixelsPerMeter);
  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.rotate(obstacle.yawRad + vp.rotationRad);
  if (obstacle.kind === "channel-post") {
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(3, wPx * 0.5), 0, Math.PI * 2);
    ctx.fillStyle =
      obstacle.beaconColor === "red"
        ? CHART_PALETTE.beaconRed
        : obstacle.beaconColor === "green"
          ? CHART_PALETTE.beaconGreen
          : CHART_PALETTE.beaconWhite;
    ctx.fill();
  } else {
    ctx.fillStyle =
      obstacle.kind === "breakwater" ? CHART_PALETTE.breakwaterFill : CHART_PALETTE.pierFill;
    ctx.strokeStyle = CHART_PALETTE.obstacleStroke;
    ctx.lineWidth = 1;
    ctx.fillRect(-wPx / 2, -lPx / 2, wPx, lPx);
    ctx.strokeRect(-wPx / 2, -lPx / 2, wPx, lPx);
  }
  ctx.restore();
}

function drawBoatGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  headingRad: number,
  fillStyle: string = CHART_PALETTE.primaryBoat,
  alpha = 1,
) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(headingRad);
  ctx.beginPath();
  ctx.moveTo(0, -10);
  ctx.quadraticCurveTo(5.5, -3, 4.5, 8);
  ctx.lineTo(-4.5, 8);
  ctx.quadraticCurveTo(-5.5, -3, 0, -10);
  ctx.closePath();
  ctx.fillStyle = fillStyle;
  ctx.strokeStyle = CHART_PALETTE.boatStroke;
  ctx.lineWidth = 1.5;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawWindCompassArrow(
  ctx: CanvasRenderingContext2D,
  width: number,
  trueWindDirRad: number,
  rotationRad: number,
  northLabel: string,
) {
  const cx = width - 24;
  const cy = 24;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.arc(0, 0, 15, 0, Math.PI * 2);
  ctx.fillStyle = CHART_PALETTE.compassBg;
  ctx.strokeStyle = CHART_PALETTE.compassBorder;
  ctx.lineWidth = 1;
  ctx.fill();
  ctx.stroke();

  ctx.save();
  ctx.rotate(rotationRad);
  ctx.fillStyle = CHART_PALETTE.labelText;
  ctx.font = "600 8px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.fillText(northLabel, 0, -6.5);
  ctx.restore();

  ctx.rotate(trueWindDirRad + rotationRad);
  ctx.beginPath();
  ctx.moveTo(0, -12);
  ctx.lineTo(4, -5);
  ctx.lineTo(-4, -5);
  ctx.closePath();
  ctx.fillStyle = CHART_PALETTE.windArrow;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0, -5);
  ctx.lineTo(0, 10);
  ctx.strokeStyle = CHART_PALETTE.windShaft;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

export interface ChartRenderContext {
  readonly ctx: CanvasRenderingContext2D;
  readonly viewport: ChartViewport;
  readonly activeDataset: TelemetryDataset | null;
  readonly activeCourse: CourseSpec;
  readonly analytics: VoyageAnalytics | null;
  readonly overlayDatasets: readonly ChartOverlayDataset[];
  readonly colorMode: ChartTrackColorMode;
  readonly frame: CanonicalTelemetryFrame;
  readonly locale: AppLocale;
  readonly mode: AppMode;
  readonly showLaylines: boolean;
  readonly tileOverlayEnabled: boolean;
  readonly tilesOffline: boolean;
  readonly tileCache: Map<string, TileCacheEntry>;
  readonly isCancelled: () => boolean;
  readonly onTileReady: () => void;
  readonly onTileFailed: () => void;
  readonly vessel: VesselProfile;
}

export function renderTacticalChartCanvas(params: ChartRenderContext): void {
  const {
    ctx,
    viewport,
    activeDataset,
    activeCourse,
    analytics,
    overlayDatasets,
    colorMode,
    frame,
    locale,
    mode,
    showLaylines,
    tileOverlayEnabled,
    tilesOffline,
    tileCache,
    isCancelled,
    onTileReady,
    onTileFailed,
    vessel,
  } = params;
  const { width, height, pixelsPerMeter } = viewport;

  ctx.fillStyle = CHART_PALETTE.background;
  ctx.fillRect(0, 0, width, height);

  const originGeo = activeDataset?.meta.originGeo ?? null;
  if (tileOverlayEnabled && !tilesOffline && originGeo) {
    drawSeaMapTiles(ctx, viewport, originGeo, tileCache, isCancelled, onTileReady, onTileFailed);
  }

  // Vector nautical grid (always crisp offline).
  const gridMeters = pickScaleBarMeters(pixelsPerMeter, 56);
  const minWorldX =
    Math.floor((viewport.centerX - width / pixelsPerMeter) / gridMeters) * gridMeters;
  const maxWorldX =
    Math.ceil((viewport.centerX + width / pixelsPerMeter) / gridMeters) * gridMeters;
  const minWorldZ =
    Math.floor((viewport.centerZ - height / pixelsPerMeter) / gridMeters) * gridMeters;
  const maxWorldZ =
    Math.ceil((viewport.centerZ + height / pixelsPerMeter) / gridMeters) * gridMeters;

  ctx.strokeStyle = CHART_PALETTE.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = minWorldX; x <= maxWorldX; x += gridMeters) {
    const a = worldToChartCanvas(x, minWorldZ, viewport);
    const b = worldToChartCanvas(x, maxWorldZ, viewport);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  for (let z = minWorldZ; z <= maxWorldZ; z += gridMeters) {
    const a = worldToChartCanvas(minWorldX, z, viewport);
    const b = worldToChartCanvas(maxWorldX, z, viewport);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  ctx.stroke();

  if (activeCourse.boundary && activeCourse.boundary.radiusM > 0) {
    const { centerX: cx, centerZ: cz, radiusM } = activeCourse.boundary;
    const bc = worldToChartCanvas(cx, cz, viewport);
    ctx.save();
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = CHART_PALETTE.boundaryStroke;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(bc.x, bc.y, radiusM * pixelsPerMeter, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  const drawGateLine = (
    gate: NonNullable<CourseSpec["startGate"]>,
    strokeStyle: string,
    dash: [number, number],
  ) => {
    const pA = worldToChartCanvas(gate.port.x, gate.port.z, viewport);
    const pB = worldToChartCanvas(gate.starboard.x, gate.starboard.z, viewport);
    ctx.save();
    ctx.setLineDash(dash);
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pA.x, pA.y);
    ctx.lineTo(pB.x, pB.y);
    ctx.stroke();
    ctx.restore();
  };

  if (activeCourse.startGate) {
    drawGateLine(activeCourse.startGate, CHART_PALETTE.startGateStroke, [4, 3]);
  }
  if (activeCourse.finishGate && activeCourse.finishGate !== activeCourse.startGate) {
    drawGateLine(activeCourse.finishGate, CHART_PALETTE.finishGateStroke, [3, 3]);
  }

  if (
    shouldRenderHarborObstacles({
      mode,
      course: activeCourse,
      activeDatasetMeta: activeDataset?.meta ?? null,
    })
  ) {
    for (const obstacle of activeCourse.obstacles) {
      drawHarborObstacle(ctx, obstacle, viewport);
    }
  }

  for (const overlay of overlayDatasets) {
    const stride = Math.max(1, Math.floor(overlay.frames.length / 320));
    ctx.save();
    ctx.strokeStyle = overlay.color;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (let i = 0; i < overlay.frames.length; i += stride) {
      const f = overlay.frames[i]!;
      const pt = worldToChartCanvas(f.x, f.z, viewport);
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  if (showLaylines && activeCourse.marks.length > 0) {
    const optimal = computeOptimalVmgAngles(vessel, frame.trueWindSpeedMps);
    const laylineLen = Math.max(120, Math.min(400, (width / pixelsPerMeter) * 0.9));
    for (const mark of activeCourse.marks) {
      const twa = mark.role === "leeward" ? optimal.downwindTwaRad : optimal.upwindTwaRad;
      const pair = computeLaylines(
        { x: mark.anchorX, z: mark.anchorZ },
        frame.trueWindDirRad,
        twa,
        laylineLen,
      );
      const fromPt = worldToChartCanvas(pair.mark.x, pair.mark.z, viewport);
      const portTo = worldToChartCanvas(pair.port.to.x, pair.port.to.z, viewport);
      const stbdTo = worldToChartCanvas(pair.starboard.to.x, pair.starboard.to.z, viewport);

      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = CHART_PALETTE.laylinePort;
      ctx.beginPath();
      ctx.moveTo(fromPt.x, fromPt.y);
      ctx.lineTo(portTo.x, portTo.y);
      ctx.stroke();

      ctx.strokeStyle = CHART_PALETTE.laylineStarboard;
      ctx.beginPath();
      ctx.moveTo(fromPt.x, fromPt.y);
      ctx.lineTo(stbdTo.x, stbdTo.y);
      ctx.stroke();
      ctx.restore();
    }
  }

  if (mode === "replay" && analytics && analytics.points.length > 1) {
    const pts = analytics.points;
    const stride = Math.max(1, Math.floor(pts.length / 450));
    ctx.lineWidth = 2.25;
    ctx.lineCap = "round";
    for (let i = stride; i < pts.length; i += stride) {
      const prev = pts[i - stride]!;
      const curr = pts[i]!;
      const a = worldToChartCanvas(prev.x, prev.z, viewport);
      const b = worldToChartCanvas(curr.x, curr.z, viewport);
      ctx.strokeStyle = colorForTrackValue(curr, colorMode);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    for (const m of analytics.maneuvers) {
      const mp = worldToChartCanvas(m.worldX, m.worldZ, viewport);
      ctx.fillStyle = m.kind === "tack" ? CHART_PALETTE.tackMarker : CHART_PALETTE.gybeMarker;
      ctx.beginPath();
      ctx.moveTo(mp.x, mp.y - 3.5);
      ctx.lineTo(mp.x + 3.5, mp.y);
      ctx.lineTo(mp.x, mp.y + 3.5);
      ctx.lineTo(mp.x - 3.5, mp.y);
      ctx.closePath();
      ctx.fill();
    }
  } else {
    ctx.strokeStyle = CHART_PALETTE.liveTrail;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    telemetryChannel.forEachHistory((h: CanonicalTelemetryFrame) => {
      const pt = worldToChartCanvas(h.x, h.z, viewport);
      if (!started) {
        ctx.moveTo(pt.x, pt.y);
        started = true;
      } else {
        ctx.lineTo(pt.x, pt.y);
      }
    });
    if (started) ctx.stroke();
  }

  for (const mark of activeCourse.marks) {
    const mp = worldToChartCanvas(mark.anchorX, mark.anchorZ, viewport);
    ctx.beginPath();
    ctx.arc(mp.x, mp.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = mark.color ?? CHART_PALETTE.defaultMark;
    ctx.strokeStyle = CHART_PALETTE.boatStroke;
    ctx.lineWidth = 1.5;
    ctx.fill();
    ctx.stroke();

    if (mp.x < -12 || mp.x > width + 12 || mp.y < -12 || mp.y > height + 12) continue;
    const markLabel = resolveMarkLabel(mark, locale);
    ctx.fillStyle = CHART_PALETTE.labelText;
    ctx.font = "500 9px ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "left";
    const measuredW = ctx.measureText ? ctx.measureText(markLabel).width : markLabel.length * 5.5;
    const labelPos = clampCanvasLabelPosition(mp.x, mp.y, measuredW, width, height);
    ctx.fillText(markLabel, labelPos.x, labelPos.y);
  }

  multiVesselChannel.forEachActive((slot) => {
    const gp = worldToChartCanvas(slot.pose.x, slot.pose.z, viewport);
    drawBoatGlyph(
      ctx,
      gp.x,
      gp.y,
      slot.pose.headingRad + viewport.rotationRad,
      slot.color,
      slot.isGhost ? 0.65 : 0.9,
    );
  });

  const boatPt = worldToChartCanvas(frame.x, frame.z, viewport);
  const velEnd = worldToChartCanvas(frame.x + frame.vx * 3, frame.z + frame.vz * 3, viewport);
  ctx.strokeStyle = CHART_PALETTE.velocityVector;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(boatPt.x, boatPt.y);
  ctx.lineTo(velEnd.x, velEnd.y);
  ctx.stroke();

  drawBoatGlyph(ctx, boatPt.x, boatPt.y, frame.headingRad + viewport.rotationRad);
  drawWindCompassArrow(
    ctx,
    width,
    frame.trueWindDirRad,
    viewport.rotationRad,
    SHARED_UNIT_LABELS[locale].cardinals.N,
  );

  const barM = pickScaleBarMeters(pixelsPerMeter);
  const barPx = barM * pixelsPerMeter;
  const bx = 10;
  const by = height - 10;
  ctx.strokeStyle = CHART_PALETTE.scaleBar;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(bx, by - 4);
  ctx.lineTo(bx, by);
  ctx.lineTo(bx + barPx, by);
  ctx.lineTo(bx + barPx, by - 4);
  ctx.stroke();
  ctx.fillStyle = CHART_PALETTE.scaleText;
  ctx.font = "500 9px ui-monospace, monospace";
  ctx.fillText(formatMeters(barM, locale), bx + 2, by - 6);
}
