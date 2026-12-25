import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import type { BoxSpec } from '../spec/types';
import { withAlpha } from '../color';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { toKey } from '../util/data';
import type { InteractionModel } from '../interaction/types';
import { computeStats, distributionGroups, distributionInteraction, quartileRows, type BoxStats, type DistributionGroup } from './distribution';
import { formatNumber, word } from '../format';

export { computeStats, type BoxStats } from './distribution';

export interface BoxGeom extends DistributionGroup {
  boxW: number;
  left: number;
  right: number;
  /** Vertical extent of the whiskers (px). */
  top: number;
  bottom: number;
  stats: BoxStats;
}

export interface BoxLayout {
  geoms: BoxGeom[];
  showOutliers: boolean;
}

/** One box as drawn: pixel-space whiskers, quartiles and outliers. */
export interface BoxMark {
  key: string;
  /** Category key (x) and series key, for hover focus subsets. */
  category: string;
  seriesKey?: string;
  color: string;
  cx: number;
  boxW: number;
  yQ1: number;
  yQ3: number;
  yMed: number;
  yLo: number;
  yHi: number;
  /** Outlier centers (px). */
  outliers: number[];
  /** Opacity: the highlight's dim, times any morph fade. */
  alpha: number;
  /** Observations summarized (render evidence). */
  count: number;
}

/** A box plot's resolved marks — what {@link paintBoxes} draws and update morphs tween. */
export interface BoxGeometry {
  kind: 'box';
  marks: BoxMark[];
  showOutliers: boolean;
}

/** Layouts by model: the draw and its interaction share one pass over the rows. */
const LAYOUTS = new WeakMap<CartesianModel, BoxLayout | null>();

/** Resolve per-category (and per-series) box geometry without drawing. */
export function computeBoxes(model: CartesianModel): BoxLayout | null {
  let layout = LAYOUTS.get(model);
  if (layout === undefined) LAYOUTS.set(model, (layout = resolveBoxes(model)));
  return layout;
}

function resolveBoxes(model: CartesianModel): BoxLayout | null {
  const spec = model.spec as BoxSpec;
  const whisker: 'tukey' | 'minMax' = spec.whisker === 'minMax' ? 'minMax' : 'tukey';
  const geoms = distributionGroups(model).map((group): BoxGeom => {
    const stats = computeStats(group.values, whisker)!;
    const boxW = Math.min(group.slot, 64);
    const ends = [model.y.pixel(stats.max), model.y.pixel(stats.min)];
    return {
      ...group,
      boxW,
      left: group.cx - boxW / 2,
      right: group.cx + boxW / 2,
      top: Math.min(...ends),
      bottom: Math.max(...ends),
      stats,
    };
  });
  return geoms.length ? { geoms, showOutliers: spec.outliers !== false && whisker === 'tukey' } : null;
}

function drawBoxWhiskers(ctx: CanvasRenderingContext2D, mark: BoxMark, top: number, bottom: number, capHalf: number): void {
  ctx.beginPath();
  ctx.moveTo(mark.cx, mark.yHi);
  ctx.lineTo(mark.cx, top);
  ctx.moveTo(mark.cx, bottom);
  ctx.lineTo(mark.cx, mark.yLo);
  ctx.moveTo(mark.cx - capHalf, mark.yHi);
  ctx.lineTo(mark.cx + capHalf, mark.yHi);
  ctx.moveTo(mark.cx - capHalf, mark.yLo);
  ctx.lineTo(mark.cx + capHalf, mark.yLo);
  ctx.stroke();
}

function drawBoxBody(ctx: CanvasRenderingContext2D, mark: BoxMark, top: number, height: number): void {
  const left = mark.cx - mark.boxW / 2;
  ctx.beginPath();
  roundedRect(ctx, left, top, mark.boxW, height, Math.min(3, mark.boxW / 4));
  ctx.fillStyle = withAlpha(mark.color, 0.16);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(left, mark.yMed);
  ctx.lineTo(mark.cx + mark.boxW / 2, mark.yMed);
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawBoxOutliers(ctx: CanvasRenderingContext2D, mark: BoxMark): void {
  ctx.fillStyle = withAlpha(mark.color, 0.6);
  for (const y of mark.outliers) {
    ctx.beginPath();
    ctx.arc(mark.cx, y, 1.9, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawOneBoxSketch(pen: RoughPen, mark: BoxMark, showOutliers: boolean, top: number, bottom: number, h: number, capHalf: number): void {
  const { cx, boxW, color } = mark;
  const left = cx - boxW / 2;
  pen.polyline([{ x: cx, y: mark.yHi }, { x: cx, y: top }], { stroke: color });
  pen.polyline([{ x: cx, y: bottom }, { x: cx, y: mark.yLo }], { stroke: color });
  pen.polyline([{ x: cx - capHalf, y: mark.yHi }, { x: cx + capHalf, y: mark.yHi }], { stroke: color });
  pen.polyline([{ x: cx - capHalf, y: mark.yLo }, { x: cx + capHalf, y: mark.yLo }], { stroke: color });
  pen.rect(left, top, boxW, h, {
    stroke: color,
    fill: color,
    fillStyle: 'solid',
    fillAlpha: 0.16,
  });
  pen.polyline([{ x: left, y: mark.yMed }, { x: cx + boxW / 2, y: mark.yMed }], { stroke: color, strokeWidth: 2 });
  if (showOutliers && mark.outliers.length) {
    for (const y of mark.outliers) {
      pen.circle(cx, y, 1.9, { fill: withAlpha(color, 0.6) });
    }
  }
}

function drawOneBox(ctx: CanvasRenderingContext2D, mark: BoxMark, showOutliers: boolean, pen: RoughPen | null): void {
  const capHalf = mark.boxW * 0.28;
  const top = Math.min(mark.yQ1, mark.yQ3);
  const bottom = Math.max(mark.yQ1, mark.yQ3);
  const h = Math.max(1, bottom - top);

  if (pen) {
    drawOneBoxSketch(pen, mark, showOutliers, top, bottom, h, capHalf);
    return;
  }

  ctx.save();
  ctx.strokeStyle = mark.color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';

  drawBoxWhiskers(ctx, mark, top, bottom, capHalf);
  drawBoxBody(ctx, mark, top, h);

  if (showOutliers && mark.outliers.length) {
    drawBoxOutliers(ctx, mark);
  }

  ctx.restore();
}

/** Resolve the boxes' pixel geometry (including highlight dimming) without drawing. */
export function layoutBoxes(model: CartesianModel): BoxGeometry | null {
  const layout = computeBoxes(model);
  if (!layout) return null;
  const y = (v: number): number => model.y.pixel(v);
  const marks = layout.geoms.map((geom): BoxMark => ({
    key: geom.key,
    category: toKey(geom.xValue),
    seriesKey: geom.seriesValue === undefined ? undefined : toKey(geom.seriesValue),
    color: geom.color,
    cx: geom.cx,
    boxW: geom.boxW,
    yQ1: y(geom.stats.q1),
    yQ3: y(geom.stats.q3),
    yMed: y(geom.stats.median),
    yLo: y(geom.stats.min),
    yHi: y(geom.stats.max),
    outliers: geom.stats.outliers.map(y),
    alpha: geom.alpha,
    count: geom.stats.count,
  }));
  return { kind: 'box', marks, showOutliers: layout.showOutliers };
}

/** Paint box geometry (clipped to the plot), recording evidence for each box and outlier. */
export function paintBoxes(surface: Surface, model: CartesianModel, geometry: BoxGeometry): void {
  const ctx = surface.marks.ctx;
  const { plot } = model;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y - 2, plot.width, plot.height + 4);
  ctx.clip();
  for (const mark of geometry.marks) {
    const alpha = mark.alpha;
    const prev = ctx.globalAlpha;
    if (alpha !== 1) ctx.globalAlpha = alpha;
    drawOneBox(ctx, mark, geometry.showOutliers, pen);
    const top = Math.min(mark.yHi, mark.yLo);
    surface.evidence?.mark(
      'box',
      mark.cx - mark.boxW / 2,
      top - 1,
      mark.boxW,
      Math.max(1, Math.max(mark.yHi, mark.yLo) - top) + 2,
      mark.color,
      alpha,
      plot,
      1,
      undefined,
      alpha < 1,
    );
    if (geometry.showOutliers)
      for (const y of mark.outliers) {
        surface.evidence?.mark(
          'point',
          mark.cx - 1.9,
          y - 1.9,
          3.8,
          3.8,
          mark.color,
          alpha * 0.6,
          plot,
          1,
          undefined,
          alpha < 1,
        );
      }
    if (alpha !== 1) ctx.globalAlpha = prev;
  }
  ctx.restore();
}

export function drawBox(surface: Surface, model: CartesianModel): void {
  surface.evidence?.begin('aggregate');
  surface.evidence?.data(0, 'aggregate');
  const geometry = layoutBoxes(model);
  model.geometry = geometry ?? undefined;
  if (!geometry) return;
  surface.evidence?.data(
    geometry.marks.reduce((n, mark) => n + mark.count, 0),
    'aggregate',
  );
  paintBoxes(surface, model, geometry);
}

/** Box-plot interaction (the runtime uses this instead of the generic cartesian one). */
export function buildBoxInteraction(model: CartesianModel): InteractionModel | void {
  const layout = computeBoxes(model);
  if (!layout) return;
  const { geoms, showOutliers } = layout;
  const format = model.spec.encoding.y.format;
  return distributionInteraction(model, geoms.map((geom) => {
    const { stats, left, right, top, bottom, boxW, cx } = geom;
    const outliers = showOutliers ? stats.outliers.map((v) => model.y.pixel(v)) : [];
    const reach = [top, bottom, ...(outliers.length ? [outliers[0], outliers[outliers.length - 1]] : [])];
    const highest = Math.min(...reach);
    return {
      group: geom,
      top,
      bounds: { x: left - 2, y: highest - 4, width: boxW + 4, height: Math.max(...reach) - highest + 8 },
      hit: (px, py) =>
        (px >= left - 4 && px <= right + 4 && py >= top - 6 && py <= bottom + 6) ||
        outliers.some((y) => Math.abs(px - cx) <= 6 && Math.abs(py - y) <= 6),
      rows: () => [
        ...quartileRows(stats, stats, geom.color, format),
        ...(outliers.length ? [{ label: word('Outliers'), value: formatNumber(outliers.length, ','), muted: true }] : []),
      ],
      outline: (ctx) => {
        const q1 = model.y.pixel(stats.q1);
        const q3 = model.y.pixel(stats.q3);
        ctx.save();
        ctx.strokeStyle = geom.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        roundedRect(ctx, left, Math.min(q1, q3), boxW, Math.max(1, Math.abs(q1 - q3)), Math.min(3, boxW / 4));
        ctx.stroke();
        ctx.restore();
      },
    };
  }));
}
