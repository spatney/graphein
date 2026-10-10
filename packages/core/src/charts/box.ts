import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import type { BoxSpec } from '../spec/types';
import type { Datum } from '../types';
import { withAlpha } from '../color';
import { formatValue } from '../format';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { accessor, toKey, toNumber } from '../util/data';
import { quantileSorted } from '../util/math';
import type { InteractionModel, TooltipRow } from '../interaction/types';

export interface BoxStats {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  outliers: number[];
  count: number;
}

export interface BoxGeom {
  key: string;
  title: string;
  color: string;
  /** Raw x-category value backing this box (for selection identity). */
  xValue: unknown;
  /** Raw series value, or undefined for single-series box plots. */
  seriesValue: unknown;
  cx: number;
  boxW: number;
  left: number;
  right: number;
  /** Vertical hit extent (whisker top to whisker bottom in px). */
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

/** Type-7 (linear interpolation) quantile of a pre-sorted ascending array. */
export function computeStats(values: number[], whisker: 'tukey' | 'minMax'): BoxStats | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const q1 = quantileSorted(sorted, 0.25);
  const median = quantileSorted(sorted, 0.5);
  const q3 = quantileSorted(sorted, 0.75);
  const dataMin = sorted[0];
  const dataMax = sorted[sorted.length - 1];
  const outliers: number[] = [];
  let lo = dataMin;
  let hi = dataMax;

  if (whisker === 'tukey') {
    const iqr = q3 - q1;
    const fenceLo = q1 - 1.5 * iqr;
    const fenceHi = q3 + 1.5 * iqr;
    let wLo = Infinity;
    let wHi = -Infinity;
    for (const v of sorted) {
      if (v < fenceLo || v > fenceHi) {
        outliers.push(v);
        continue;
      }
      if (v < wLo) wLo = v;
      if (v > wHi) wHi = v;
    }
    lo = wLo === Infinity ? q1 : wLo;
    hi = wHi === -Infinity ? q3 : wHi;
  }

  return { min: lo, q1, median, q3, max: hi, outliers, count: sorted.length };
}

/** Resolve per-category (and per-series) box geometry without drawing. */
export function computeBoxes(model: CartesianModel): BoxLayout | null {
  const spec = model.spec as BoxSpec;
  if (model.x.kind !== 'band' || model.x.bandwidth <= 0 || model.series.length === 0) return null;

  const whisker: 'tukey' | 'minMax' = spec.whisker === 'minMax' ? 'minMax' : 'tukey';
  const showOutliers = spec.outliers !== false && whisker === 'tukey';
  const readX = accessor(model.x.field);
  const readY = accessor(model.y.field ?? '');
  const seriesCount = model.series.length;
  const bandWidth = model.x.bandwidth;
  const subWidth = bandWidth / seriesCount;
  const gap = seriesCount > 1 ? Math.min(8, subWidth * 0.18) : 0;
  const boxW = Math.max(3, Math.min(subWidth - gap, 64));
  const grouped = seriesCount > 1;
  const yPix = (v: number): number => model.y.pixel(v);
  const geoms: BoxGeom[] = [];

  model.series.forEach((series, seriesIndex) => {
    const groups = new Map<string, { value: unknown; vals: number[] }>();
    for (const row of series.rows) {
      const xv = readX(row);
      const y = toNumber(readY(row));
      if (!Number.isFinite(y)) continue;
      const k = toKey(xv);
      let g = groups.get(k);
      if (!g) {
        g = { value: xv, vals: [] };
        groups.set(k, g);
      }
      g.vals.push(y);
    }

    for (const [k, g] of groups) {
      const cxRaw = model.x.pixel(g.value);
      if (cxRaw == null) continue;
      const stats = computeStats(g.vals, whisker);
      if (!stats) continue;
      const cx = cxRaw - bandWidth / 2 + (seriesIndex + 0.5) * subWidth;
      geoms.push({
        key: grouped ? `${k}\u0000${series.key}` : k,
        title: grouped ? `${k} · ${series.label}` : k,
        color: series.color,
        xValue: g.value,
        seriesValue: grouped ? series.value : undefined,
        cx,
        boxW,
        left: cx - boxW / 2,
        right: cx + boxW / 2,
        top: Math.min(yPix(stats.max), yPix(stats.min)),
        bottom: Math.max(yPix(stats.max), yPix(stats.min)),
        stats,
      });
    }
  });

  return geoms.length ? { geoms, showOutliers } : null;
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

/** Build the synthetic row a box represents, for emphasis/selection matching. */
function boxProbe(model: CartesianModel, geom: BoxGeom): Datum {
  const probe: Datum = { [model.x.field]: geom.xValue };
  if (model.seriesField) probe[model.seriesField] = geom.seriesValue;
  return probe;
}

function hitsBoxGeom(
  model: CartesianModel,
  geom: BoxGeom,
  showOutliers: boolean,
  px: number,
  py: number,
): boolean {
  const inWhiskerExtent =
    px >= geom.left - 4 && px <= geom.right + 4 && py >= geom.top - 6 && py <= geom.bottom + 6;
  if (inWhiskerExtent) return true;
  if (!showOutliers || geom.stats.outliers.length === 0) return false;
  return geom.stats.outliers.some(
    (o) => Math.abs(px - geom.cx) <= 6 && Math.abs(py - model.y.pixel(o)) <= 6,
  );
}

/** Resolve the boxes' pixel geometry (including highlight dimming) without drawing. */
export function layoutBoxes(model: CartesianModel): BoxGeometry | null {
  const layout = computeBoxes(model);
  if (!layout) return null;
  const emphasis = model.emphasis ?? null;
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
    alpha: emphasis ? (emphasis.match(boxProbe(model, geom)) ? 1 : emphasis.dim) : 1,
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
  const spec = model.spec as BoxSpec;
  const tt = spec.tooltip;
  if (tt === false || (tt && typeof tt === 'object' && tt.show === false)) return;
  const layout = computeBoxes(model);
  if (!layout) return;
  const { geoms, showOutliers } = layout;
  const fmt = (v: number): string => formatValue(v, spec.encoding.y.format);

  return {
    region: model.plot,
    hitTest: (px, py) => {
      const hit = geoms.find((g) => hitsBoxGeom(model, g, showOutliers, px, py));
      if (!hit) return null;
      const s = hit.stats;
      const rows: TooltipRow[] = [
        { label: 'Max', value: fmt(s.max) },
        { swatch: hit.color, label: 'Q3', value: fmt(s.q3) },
        { label: 'Median', value: fmt(s.median) },
        { swatch: hit.color, label: 'Q1', value: fmt(s.q1) },
        { label: 'Min', value: fmt(s.min) },
        { label: 'n', value: String(s.count), muted: true },
      ];
      if (showOutliers && s.outliers.length) {
        rows.push({ label: 'Outliers', value: String(s.outliers.length), muted: true });
      }
      return {
        key: hit.key,
        anchorX: hit.cx,
        anchorY: hit.top,
        content: { title: hit.title, rows },
        draw: (ictx) => {
          const top = Math.min(model.y.pixel(hit.stats.q1), model.y.pixel(hit.stats.q3));
          const h = Math.max(
            1,
            Math.abs(model.y.pixel(hit.stats.q1) - model.y.pixel(hit.stats.q3)),
          );
          ictx.save();
          ictx.strokeStyle = hit.color;
          ictx.lineWidth = 2;
          ictx.beginPath();
          roundedRect(ictx, hit.left, top, hit.boxW, h, Math.min(3, hit.boxW / 4));
          ictx.stroke();
          ictx.restore();
        },
      };
    },
    pick: (px, py) => {
      const hit = geoms.find((g) => hitsBoxGeom(model, g, showOutliers, px, py));
      if (!hit) return null;
      if (model.series.length > 1 && model.seriesField && hit.seriesValue !== undefined) {
        return {
          kind: 'point',
          fields: [model.x.field, model.seriesField],
          tuples: [[hit.xValue, hit.seriesValue]],
        };
      }
      return { kind: 'point', fields: [model.x.field], tuples: [[hit.xValue]] };
    },
  };
}
