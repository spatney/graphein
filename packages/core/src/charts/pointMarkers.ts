import type { ThemeTokens } from '../theme';
import type { Point, Rect } from '../types';

export interface CanvasMarkerGeometry {
  markerR: number;
  markerSW: number;
}

export interface CanvasMarkerSeries<T> {
  series: { color: string };
  alpha: number;
  markers: T[];
}

/**
 * Clip for point markers: the plot plus their radius, so one sitting on an edge
 * is drawn whole. Pair with {@link inPlot}, which leaves out points beyond it.
 */
export function clipMarkers(ctx: CanvasRenderingContext2D, plot: Rect, geometry: CanvasMarkerGeometry): void {
  const reach = geometry.markerR + geometry.markerSW;
  ctx.beginPath();
  ctx.rect(plot.x - reach, plot.y - reach, plot.width + reach * 2, plot.height + reach * 2);
  ctx.clip();
}

export function inPlot(plot: Rect, x: number, y: number): boolean {
  return x >= plot.x - 0.5 && x <= plot.x + plot.width + 0.5 && y >= plot.y - 0.5 && y <= plot.y + plot.height + 0.5;
}

/** Top of a point annotation's label: above the marker, or `below` it, unless that side runs out of the plot. */
export function pointLabelTop(plot: Rect, y: number, gap: number, height: number, below: boolean): number {
  const over = y - gap - height;
  const under = y + gap;
  if (below) return under + height <= plot.y + plot.height ? under : over;
  return over >= plot.y ? over : under;
}

export function drawSeriesMarkers<T>(
  ctx: CanvasRenderingContext2D,
  tokens: ThemeTokens,
  seriesItems: readonly CanvasMarkerSeries<T>[],
  geometry: CanvasMarkerGeometry,
  plot: Rect,
  pointOf: (point: T) => Point,
): void {
  for (const { series, markers, alpha } of seriesItems) {
    ctx.fillStyle = series.color;
    ctx.strokeStyle = tokens.color.background;
    ctx.lineWidth = geometry.markerSW;
    ctx.globalAlpha = alpha;
    for (const marker of markers) {
      const point = pointOf(marker);
      if (!inPlot(plot, point.x, point.y)) continue;
      ctx.beginPath();
      ctx.arc(point.x, point.y, geometry.markerR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

export function drawMatchedPointMarkers(
  ctx: CanvasRenderingContext2D,
  tokens: ThemeTokens,
  seriesItems: ReadonlyArray<{ series: { color: string }; mode: string; matchPoints: Point[] }>,
  geometry: CanvasMarkerGeometry,
  plot: Rect,
): void {
  for (const { series, mode, matchPoints } of seriesItems) {
    if (mode !== 'partial') continue;
    ctx.fillStyle = series.color;
    ctx.strokeStyle = tokens.color.background;
    ctx.lineWidth = geometry.markerSW;
    ctx.globalAlpha = 1;
    for (const p of matchPoints) {
      if (!inPlot(plot, p.x, p.y)) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, geometry.markerR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}
