import type { ThemeTokens } from '../theme';
import type { Point } from '../types';

export interface CanvasMarkerGeometry {
  markerR: number;
  markerSW: number;
}

export interface CanvasMarkerSeries<T> {
  series: { color: string };
  alpha: number;
  markers: T[];
}

export function drawSeriesMarkers<T>(
  ctx: CanvasRenderingContext2D,
  tokens: ThemeTokens,
  seriesItems: readonly CanvasMarkerSeries<T>[],
  geometry: CanvasMarkerGeometry,
  pointOf: (point: T) => Point,
  skipInvalid: boolean,
  resetAfterSeries = true,
): void {
  for (const { series, markers, alpha } of seriesItems) {
    ctx.fillStyle = series.color;
    ctx.strokeStyle = tokens.color.background;
    ctx.lineWidth = geometry.markerSW;
    ctx.globalAlpha = alpha;
    for (const marker of markers) {
      const point = pointOf(marker);
      if (skipInvalid && (Number.isNaN(point.x) || Number.isNaN(point.y))) continue;
      ctx.beginPath();
      ctx.arc(point.x, point.y, geometry.markerR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (resetAfterSeries) ctx.globalAlpha = 1;
  }
}

export function drawMatchedPointMarkers(
  ctx: CanvasRenderingContext2D,
  tokens: ThemeTokens,
  seriesItems: ReadonlyArray<{ series: { color: string }; mode: string; matchPoints: Point[] }>,
  geometry: CanvasMarkerGeometry,
): void {
  for (const { series, mode, matchPoints } of seriesItems) {
    if (mode !== 'partial') continue;
    ctx.fillStyle = series.color;
    ctx.strokeStyle = tokens.color.background;
    ctx.lineWidth = geometry.markerSW;
    ctx.globalAlpha = 1;
    for (const p of matchPoints) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, geometry.markerR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
