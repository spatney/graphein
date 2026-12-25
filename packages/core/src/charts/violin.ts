/**
 * Violin plot — one mirrored kernel density per category (and series), with the
 * quartiles drawn inside.
 *
 * Densities are estimated in pixels along the value axis: a log axis smooths in
 * log space, and every violin encloses the same area on screen, so widths compare
 * across categories. Observations are first counted into a fine grid, which makes
 * a violin of 500k rows as cheap to smooth as one of 500.
 */

import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import type { ViolinSpec } from '../spec/types';
import type { InteractionModel } from '../interaction/types';
import { withAlpha } from '../color';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { toKey } from '../util/data';
import { computeStats, distributionGroups, distributionInteraction, quartileRows, type BoxStats, type DistributionGroup } from './distribution';

/** Spacing of the density's samples along the value axis (px). */
const STEP = 2;
/** Violins stop widening here, however much room their category has (px). */
const MAX_WIDTH = 160;
/** Distributions spanning fewer pixels than this have no readable shape; they draw as a level. */
const MIN_SPAN = 4;
/** Most observations one violin dots in; beyond this they merge into a solid mass. */
const MAX_POINTS = 1000;
const POINT_RADIUS = 1.6;

/** One violin as drawn, in pixels. */
export interface ViolinMark {
  key: string;
  /** Category key (x) and series key, for hover focus subsets. */
  category: string;
  seriesKey?: string;
  color: string;
  cx: number;
  top: number;
  bottom: number;
  /** Half-widths at evenly spaced levels from `top` to `bottom`. */
  profile: number[];
  yQ1: number;
  yMed: number;
  yQ3: number;
  yLo: number;
  yHi: number;
  /** Width of the inner quartile box; 0 where the violin is too narrow for one. */
  boxW: number;
  /** Observation dots, as offsets from the center. */
  points: { dx: number; y: number }[];
  pointAlpha: number;
  /** Opacity: the highlight's dim, times any morph fade. */
  alpha: number;
  /** Observations summarized (render evidence). */
  count: number;
}

/** A violin plot's resolved marks — what {@link paintViolins} draws and update morphs tween. */
export interface ViolinGeometry {
  kind: 'violin';
  marks: ViolinMark[];
  inner: 'box' | 'quartiles' | 'none';
}

interface Violin {
  group: DistributionGroup;
  stats: BoxStats;
  mark: ViolinMark;
}

/** Silverman's rule of thumb: wide enough to hide sampling noise, narrow enough to keep real peaks. */
function silverman(levels: Float64Array, iqr: number): number {
  let mean = 0;
  for (const y of levels) mean += y / levels.length;
  let variance = 0;
  for (const y of levels) variance += (y - mean) ** 2 / levels.length;
  const deviation = Math.sqrt(variance);
  return 0.9 * (iqr > 0 ? Math.min(deviation, iqr / 1.34) : deviation) * levels.length ** -0.2;
}

/** Gaussian kernel density of `levels`, sampled evenly over [lo, hi] and scaled to enclose an area of 1. */
function density(levels: Float64Array, lo: number, hi: number, bandwidth: number): number[] {
  const cells = Math.ceil((hi - lo) / STEP);
  const step = (hi - lo) / cells;
  const counts = new Float64Array(cells + 1);
  for (const y of levels) {
    // Split each observation between its two nearest samples, by distance.
    const at = (y - lo) / step;
    const i = Math.min(cells - 1, Math.floor(at));
    counts[i] += i + 1 - at;
    counts[i + 1] += at - i;
  }
  const reach = Math.min(cells, Math.ceil((3.5 * bandwidth) / step));
  const kernel = Array.from({ length: reach + 1 }, (_, k) => Math.exp(-0.5 * ((k * step) / bandwidth) ** 2));
  const profile = Array.from(counts, (count, i) => {
    let sum = count * kernel[0];
    for (let k = 1; k <= reach; k++) sum += kernel[k] * ((counts[i - k] ?? 0) + (counts[i + k] ?? 0));
    return sum;
  });
  const area = step * (profile.reduce((sum, d) => sum + d, 0) - (profile[0] + profile[cells]) / 2);
  return profile.map((d) => d / area);
}

/** The profile's half-width at pixel level `y`. */
function halfWidthAt(mark: Pick<ViolinMark, 'top' | 'bottom' | 'profile'>, y: number): number {
  const { top, bottom, profile } = mark;
  const at = bottom > top ? ((y - top) / (bottom - top)) * (profile.length - 1) : 0;
  const i = Math.max(0, Math.min(profile.length - 1, Math.floor(at)));
  const next = profile[Math.min(profile.length - 1, i + 1)];
  return profile[i] + (next - profile[i]) * Math.max(0, Math.min(1, at - i));
}

/**
 * Dots spread across the violin's own width at their level. The golden-ratio
 * sequence scatters neighbours evenly without a random generator, so a redraw
 * puts every dot back where it was.
 */
function scatterPoints(levels: Float64Array, mark: Pick<ViolinMark, 'top' | 'bottom' | 'profile'>): ViolinMark['points'] {
  const stride = Math.max(1, levels.length / MAX_POINTS);
  const points: ViolinMark['points'] = [];
  for (let i = 0; i < levels.length; i += stride) {
    const y = levels[Math.floor(i)];
    const spread = ((points.length * 0.6180339887) % 1) * 2 - 1;
    points.push({ dx: spread * Math.max(0, halfWidthAt(mark, y) - POINT_RADIUS - 1), y });
  }
  return points;
}

/** Layouts by model: the draw and its interaction share one density estimate. */
const LAYOUTS = new WeakMap<CartesianModel, Violin[]>();

function violinsOf(model: CartesianModel): Violin[] {
  let violins = LAYOUTS.get(model);
  if (!violins) LAYOUTS.set(model, (violins = resolveViolins(model)));
  return violins;
}

function resolveViolins(model: CartesianModel): Violin[] {
  const spec = model.spec as ViolinSpec;
  const pixel = (v: number): number => model.y.pixel(v);
  const shaped = distributionGroups(model).flatMap((group) => {
    // A log axis has no place for values at or below zero.
    const values = group.values.filter((v) => Number.isFinite(pixel(v)));
    const stats = computeStats(values, 'tukey');
    if (!stats) return [];
    const levels = Float64Array.from(values, pixel);
    let top = Infinity;
    let bottom = -Infinity;
    for (const y of levels) {
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    let shape: number[] | null = null;
    if (bottom - top >= MIN_SPAN) {
      const requested = spec.bandwidth !== undefined ? Math.abs(pixel(stats.median + spec.bandwidth) - pixel(stats.median)) : NaN;
      const bandwidth = Number.isFinite(requested) ? requested : silverman(levels, Math.abs(pixel(stats.q3) - pixel(stats.q1)));
      shape = density(levels, top, bottom, Math.max(STEP / 2, bandwidth));
    }
    return [{ group, stats, levels, top, bottom, shape }];
  });
  // One scale for the whole chart: the tallest peak fills its slot, the rest follow.
  let peak = 0;
  for (const { shape } of shaped) for (const d of shape ?? []) peak = Math.max(peak, d);

  return shaped.map(({ group, stats, levels, top, bottom, shape }): Violin => {
    const half = Math.min(group.slot, MAX_WIDTH) / 2;
    const profile = shape ? shape.map((d) => (d / peak) * half) : [half * 0.6, half * 0.6];
    const widest = profile.reduce((max, w) => Math.max(max, w), 0);
    const outline = { top, bottom, profile };
    return {
      group,
      stats,
      mark: {
        key: group.key,
        category: toKey(group.xValue),
        seriesKey: group.seriesValue === undefined ? undefined : toKey(group.seriesValue),
        color: group.color,
        cx: group.cx,
        ...outline,
        yQ1: pixel(stats.q1),
        yMed: pixel(stats.median),
        yQ3: pixel(stats.q3),
        yLo: pixel(stats.min),
        yHi: pixel(stats.max),
        boxW: shape && widest >= 4 ? Math.min(10, Math.max(3, widest * 0.24)) : 0,
        points: spec.points ? scatterPoints(levels, outline) : [],
        pointAlpha: 1,
        alpha: group.alpha,
        count: stats.count,
      },
    };
  });
}

/** Resolve the violins' pixel geometry (including highlight dimming) without drawing. */
export function layoutViolins(model: CartesianModel): ViolinGeometry | null {
  const violins = violinsOf(model);
  if (violins.length === 0) return null;
  return { kind: 'violin', marks: violins.map(({ mark }) => mark), inner: (model.spec as ViolinSpec).inner ?? 'box' };
}

function levelOf(mark: ViolinMark, i: number): number {
  return mark.top + ((mark.bottom - mark.top) * i) / (mark.profile.length - 1);
}

function traceViolin(ctx: CanvasRenderingContext2D, mark: ViolinMark): void {
  const { cx, profile } = mark;
  ctx.beginPath();
  ctx.moveTo(cx - profile[0], mark.top);
  for (let i = 1; i < profile.length; i++) ctx.lineTo(cx - profile[i], levelOf(mark, i));
  for (let i = profile.length - 1; i >= 0; i--) ctx.lineTo(cx + profile[i], levelOf(mark, i));
  ctx.closePath();
}

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

/** The quartile box, median dot and whisker line down the violin's spine. */
function drawInnerBox(ctx: CanvasRenderingContext2D, mark: ViolinMark, background: string): void {
  const { cx, boxW } = mark;
  if (boxW <= 0) return;
  line(ctx, cx, mark.yHi, cx, mark.yLo);
  const top = Math.min(mark.yQ1, mark.yQ3);
  const height = Math.max(1, Math.abs(mark.yQ1 - mark.yQ3));
  ctx.fillStyle = mark.color;
  ctx.beginPath();
  roundedRect(ctx, cx - boxW / 2, top, boxW, height, Math.min(2, boxW / 3, height / 2));
  ctx.fill();
  ctx.fillStyle = background;
  ctx.beginPath();
  ctx.arc(cx, mark.yMed, Math.max(1, Math.min(boxW * 0.3, height * 0.35)), 0, Math.PI * 2);
  ctx.fill();
}

/** Lines across the violin at its quartiles, the median solid. */
function drawQuartiles(ctx: CanvasRenderingContext2D, mark: ViolinMark): void {
  for (const y of [mark.yQ1, mark.yMed, mark.yQ3]) {
    const half = halfWidthAt(mark, y);
    ctx.setLineDash(y === mark.yMed ? [] : [3, 3]);
    ctx.lineWidth = y === mark.yMed ? 2 : 1.25;
    line(ctx, mark.cx - half, y, mark.cx + half, y);
  }
  ctx.setLineDash([]);
}

function drawPoints(ctx: CanvasRenderingContext2D, mark: ViolinMark): void {
  if (mark.points.length === 0) return;
  ctx.fillStyle = withAlpha(mark.color, 0.55 * mark.pointAlpha);
  for (const { dx, y } of mark.points) {
    ctx.beginPath();
    ctx.arc(mark.cx + dx, y, POINT_RADIUS, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawViolinMark(ctx: CanvasRenderingContext2D, mark: ViolinMark, inner: ViolinGeometry['inner'], background: string): void {
  ctx.save();
  ctx.strokeStyle = mark.color;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (mark.profile.length === 2) {
    ctx.lineWidth = 2;
    line(ctx, mark.cx - mark.profile[0], mark.yMed, mark.cx + mark.profile[0], mark.yMed);
    drawPoints(ctx, mark);
    ctx.restore();
    return;
  }
  traceViolin(ctx, mark);
  ctx.fillStyle = withAlpha(mark.color, 0.2);
  ctx.fill();
  ctx.stroke();
  drawPoints(ctx, mark);
  if (inner === 'box') drawInnerBox(ctx, mark, background);
  else if (inner === 'quartiles') drawQuartiles(ctx, mark);
  ctx.restore();
}

function drawViolinSketch(pen: RoughPen, mark: ViolinMark, inner: ViolinGeometry['inner']): void {
  const { cx, color, profile } = mark;
  if (profile.length === 2) {
    pen.polyline([{ x: cx - profile[0], y: mark.yMed }, { x: cx + profile[0], y: mark.yMed }], { stroke: color, strokeWidth: 2 });
    return;
  }
  // Wobble needs segments long enough to bow; every sample would read as noise.
  const stride = Math.max(1, Math.round(12 / STEP));
  const side = profile.map((_, i) => i).filter((i) => i % stride === 0 || i === profile.length - 1);
  pen.polygon([
    ...side.map((i) => ({ x: cx - profile[i], y: levelOf(mark, i) })),
    ...side.reverse().map((i) => ({ x: cx + profile[i], y: levelOf(mark, i) })),
  ], { stroke: color, fill: color, fillStyle: 'solid', fillAlpha: 0.2 });
  for (const { dx, y } of mark.points) pen.circle(cx + dx, y, POINT_RADIUS, { fill: withAlpha(color, 0.55 * mark.pointAlpha) });
  if (inner === 'none') return;
  const half = halfWidthAt(mark, mark.yMed);
  if (inner === 'box') {
    pen.polyline([{ x: cx, y: mark.yHi }, { x: cx, y: mark.yLo }], { stroke: color });
    pen.rect(cx - mark.boxW / 2, Math.min(mark.yQ1, mark.yQ3), mark.boxW, Math.max(1, Math.abs(mark.yQ1 - mark.yQ3)), { stroke: color, fill: color, fillStyle: 'solid', fillAlpha: 0.5 });
  }
  const reach = inner === 'box' ? Math.max(mark.boxW, 4) : half;
  pen.polyline([{ x: cx - reach, y: mark.yMed }, { x: cx + reach, y: mark.yMed }], { stroke: color, strokeWidth: 2 });
}

/** Paint violin geometry (clipped to the plot), recording evidence for each violin and its dots. */
export function paintViolins(surface: Surface, model: CartesianModel, geometry: ViolinGeometry): void {
  const ctx = surface.marks.ctx;
  const { plot } = model;
  const background = model.spec.background ?? model.tokens.color.background;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y - 2, plot.width, plot.height + 4);
  ctx.clip();
  for (const mark of geometry.marks) {
    const { alpha, points } = mark;
    const previous = ctx.globalAlpha;
    if (alpha !== 1) ctx.globalAlpha = previous * alpha;
    if (pen) drawViolinSketch(pen, mark, geometry.inner);
    else drawViolinMark(ctx, mark, geometry.inner, background);
    if (alpha !== 1) ctx.globalAlpha = previous;

    const half = mark.profile.reduce((max, w) => Math.max(max, w), 0);
    const height = mark.bottom - mark.top;
    surface.evidence?.mark('violin', mark.cx - half, mark.top - 1, half * 2, height + 2, mark.color, alpha, plot, 1, undefined, alpha < 1);
    if (points.length > 0) {
      surface.evidence?.mark('point', mark.cx - half, mark.top, half * 2, Math.max(1, height), mark.color, alpha * 0.55, plot, points.length, undefined, alpha < 1);
    }
  }
  ctx.restore();
}

export function drawViolin(surface: Surface, model: CartesianModel): void {
  surface.evidence?.begin('aggregate');
  const geometry = layoutViolins(model);
  model.geometry = geometry ?? undefined;
  surface.evidence?.data(geometry?.marks.reduce((n, mark) => n + mark.count, 0) ?? 0, 'aggregate');
  if (geometry) paintViolins(surface, model, geometry);
}

/** Violin interaction: hover anywhere inside the shape for its quartiles, click to select the group. */
export function buildViolinInteraction(model: CartesianModel): InteractionModel | void {
  const format = model.spec.encoding.y.format;
  return distributionInteraction(model, violinsOf(model).map(({ group, stats, mark }) => {
    const half = mark.profile.reduce((max, w) => Math.max(max, w), 0);
    const { outliers } = stats;
    const range = {
      min: Math.min(stats.min, outliers[0] ?? Infinity),
      max: Math.max(stats.max, outliers[outliers.length - 1] ?? -Infinity),
    };
    return {
      group,
      top: mark.top,
      bounds: { x: mark.cx - half - 2, y: mark.top - 4, width: half * 2 + 4, height: mark.bottom - mark.top + 8 },
      hit: (px, py) => py >= mark.top - 6 && py <= mark.bottom + 6 && Math.abs(px - mark.cx) <= Math.max(8, halfWidthAt(mark, py) + 2),
      rows: () => quartileRows(stats, range, group.color, format),
      outline: (ctx) => {
        ctx.save();
        ctx.strokeStyle = mark.color;
        ctx.lineWidth = 2.5;
        traceViolin(ctx, mark);
        ctx.stroke();
        ctx.restore();
      },
    };
  }));
}
