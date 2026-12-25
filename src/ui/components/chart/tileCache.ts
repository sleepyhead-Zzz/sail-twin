import { DEG_TO_RAD, type GeoCoord } from "@/contracts";
import { createGeoProjector } from "@/domain";
import { worldToChartCanvas, type ChartViewport } from "./projection";

export const MAX_TILE_CACHE = 48;
const projector = createGeoProjector();

export interface TileCacheEntry {
  readonly base: HTMLImageElement;
  readonly seamark: HTMLImageElement;
  baseReady: boolean;
  seamarkReady: boolean;
  failed: boolean;
}

/** Converts WGS84 coordinates into slippy-map XYZ tile coordinates (OpenSeaMap / OSM). */
export function geoToTileCoords(
  latDeg: number,
  lonDeg: number,
  zoom: number,
): { readonly x: number; readonly y: number; readonly z: number } {
  const n = 2 ** zoom;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, latDeg));
  const latRad = clampedLat * DEG_TO_RAD;
  const x = Math.floor(((lonDeg + 180) / 360) * n);
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { x: ((x % n) + n) % n, y: Math.max(0, Math.min(n - 1, y)), z: zoom };
}

function tileToGeoTopLeft(x: number, y: number, zoom: number): GeoCoord {
  const n = 2 ** zoom;
  const lonDeg = (x / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  return { latDeg: latRad / DEG_TO_RAD, lonDeg };
}

/** Evicts failed tile cache entries so re-enabling SeaMap after regaining connectivity retries them. */
export function evictFailedTiles<T extends { readonly failed: boolean }>(
  cache: Map<string, T>,
): number {
  let removed = 0;
  for (const [key, entry] of cache) {
    if (entry.failed) {
      cache.delete(key);
      removed++;
    }
  }
  return removed;
}

/** Detaches all tile image callbacks and clears cached Image references on unmount. */
export function clearTileCache(cache: Map<string, TileCacheEntry>): void {
  for (const entry of cache.values()) {
    entry.base.onload = null;
    entry.base.onerror = null;
    entry.seamark.onload = null;
    entry.seamark.onerror = null;
  }
  cache.clear();
}

/** Draws OpenSeaMap / OSM tiles with an unmount cancellation guard on every async Image callback. */
export function drawSeaMapTiles(
  ctx: CanvasRenderingContext2D,
  viewport: ChartViewport,
  originGeo: GeoCoord,
  cache: Map<string, TileCacheEntry>,
  isCancelled: () => boolean,
  onTileReady: () => void,
  onTileFailed: () => void,
): void {
  if (typeof Image === "undefined") return;
  const ref = { originGeo, cosLat0: Math.cos(originGeo.latDeg * DEG_TO_RAD) };
  const centerGeo = projector.localToGeo({ x: viewport.centerX, y: 0, z: viewport.centerZ }, ref);
  const zoom = Math.max(12, Math.min(17, Math.round(14 + Math.log2(viewport.pixelsPerMeter))));
  const centerTile = geoToTileCoords(centerGeo.latDeg, centerGeo.lonDeg, zoom);

  ctx.save();
  ctx.globalAlpha = 0.36;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const tx = centerTile.x + dx;
      const ty = centerTile.y + dy;
      const key = `${zoom}/${tx}/${ty}`;
      let entry = cache.get(key);
      if (entry?.failed) {
        cache.delete(key);
        entry = undefined;
      }
      if (!entry) {
        if (cache.size >= MAX_TILE_CACHE) {
          const firstKey = cache.keys().next().value;
          if (firstKey !== undefined) {
            const evicted = cache.get(firstKey);
            if (evicted) {
              evicted.base.onload = null;
              evicted.base.onerror = null;
              evicted.seamark.onload = null;
              evicted.seamark.onerror = null;
            }
            cache.delete(firstKey);
          }
        }
        const base = new Image();
        base.crossOrigin = "anonymous";
        const seamark = new Image();
        seamark.crossOrigin = "anonymous";
        const nextEntry: TileCacheEntry = {
          base,
          seamark,
          baseReady: false,
          seamarkReady: false,
          failed: false,
        };
        base.onload = () => {
          if (isCancelled()) return;
          nextEntry.baseReady = true;
          onTileReady();
        };
        base.onerror = () => {
          if (isCancelled()) return;
          nextEntry.failed = true;
          onTileFailed();
        };
        seamark.onload = () => {
          if (isCancelled()) return;
          nextEntry.seamarkReady = true;
          onTileReady();
        };
        seamark.onerror = () => {
          if (isCancelled()) return;
          // Seamarks are optional overlays; ignore missing transparent tiles cleanly.
          nextEntry.seamarkReady = false;
        };
        base.src = `https://tile.openstreetmap.org/${zoom}/${tx}/${ty}.png`;
        seamark.src = `https://tiles.openseamap.org/seamark/${zoom}/${tx}/${ty}.png`;
        cache.set(key, nextEntry);
        entry = nextEntry;
      }

      if (entry.baseReady || entry.seamarkReady) {
        const nw = projector.geoToLocal(tileToGeoTopLeft(tx, ty, zoom), ref);
        const se = projector.geoToLocal(tileToGeoTopLeft(tx + 1, ty + 1, zoom), ref);
        const pNW = worldToChartCanvas(nw.x, nw.z, viewport);
        const pSE = worldToChartCanvas(se.x, se.z, viewport);
        const tileW = Math.hypot(pSE.x - pNW.x, pSE.y - pNW.y) / Math.SQRT2;
        ctx.save();
        ctx.translate((pNW.x + pSE.x) / 2, (pNW.y + pSE.y) / 2);
        ctx.rotate(viewport.rotationRad);
        if (entry.baseReady) ctx.drawImage(entry.base, -tileW / 2, -tileW / 2, tileW, tileW);
        if (entry.seamarkReady) {
          ctx.globalAlpha = 0.85;
          ctx.drawImage(entry.seamark, -tileW / 2, -tileW / 2, tileW, tileW);
          ctx.globalAlpha = 0.36;
        }
        ctx.restore();
      }
    }
  }
  ctx.restore();
}
