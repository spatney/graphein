/**
 * Derived trendlines for cartesian charts — a curve of best fit overlaid on a
 * scatter, line, or area plot via `spec.trendline`.
 *
 * The model has already fitted the curves (see runtime/trends.ts); this strokes
 * each one across its x-extent, over its shaded confidence interval if it has
 * one. Marks land on the marks canvas; optional labels live in the HTML overlay
 * (or are painted to canvas when headless), mirroring how `annotations` render.
 */

import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import type { TrendlineConfig } from '../spec/types';
import type { Point, Rect } from '../types';
import { resolveTrendline, trendsOf, type Trend } from '../runtime/trends';
import { parseColor, rgbaToCss } from '../color';
import { lttbRun } from '../decimate';
import { area, type AreaPoint } from '../shape';
import { fontString, measureText } from '../render/text';
import { blendByKey, CHROME_VISIBLE, chromeEntrance, chromeMorph, revealAt, stashChrome, visibleItems } from '../render/chromeMotion';
import { crisp } from '../util/math';
import { morphedModel } from '../axes/morph';
import { addOverlayText } from './chrome';
import { spreadCenters } from './labelLayout';
import { contrastTarget, knownBackdrop, toneForContrast } from './legibility';
import { lerp, mixColor, switchAt } from './morphFrame';
import { formatNumber, word } from '../format';

/**
 * Defaults that make a fit read as a derived overlay rather than another data
 * series: a lighter dashed stroke, slightly translucent.
 */
const DEFAULT_STROKE_WIDTH = 1.5;
const DEFAULT_STROKE_DASH = [6, 4];
const DEFAULT_OPACITY = 0.85;
/** Opacity of a shaded confidence interval. */
const BAND_OPACITY = 0.14;

/** R² badge geometry: a knockout pill in the plot background behind the text. */
const LABEL_PAD_X = 4;
const LABEL_PAD_Y = 1;
const LABEL_GAP = 6;
const TRENDLINES = 'trendlines';
/** Stash name of the R² badges (an entrance fades them in place; see chromeMotion's fadeChrome). */
export const TREND_LABELS = 'trendlines:labels';

/** A fitted curve as drawn, keyed by its group so a morph can carry it to the new fit. */
interface TrendPath {
  key: string;
  color: string;
  points: Point[];
  /** Edges of the confidence interval, aligned to `points`. */
  band?: AreaPoint[];
  alpha: number;
  /** Stroke style, kept so a line whose trendline was switched off can still fade out. */
  width: number;
  dash: number[];
  opacity: number;
}

const TEXT_CONTRAST_MIN = 4.5;

/** The `trendline` option with its styling defaults, or null when the chart has none. */
function trendStyle(model: CartesianModel): Required<Pick<TrendlineConfig, 'label' | 'strokeWidth' | 'strokeDash'>> & { opacity: number } | null {
  const value = (model.spec as { trendline?: boolean | TrendlineConfig }).trendline;
  if (!value) return null;
  const config = typeof value === 'object' ? value : {};
  return {
    label: config.label ?? false,
    strokeWidth: config.strokeWidth ?? DEFAULT_STROKE_WIDTH,
    strokeDash: config.strokeDash ?? DEFAULT_STROKE_DASH,
    opacity: config.color === undefined ? DEFAULT_OPACITY : 1,
  };
}

/** Each curve in pixels, without the points its scales can't place. */
function trendPaths(model: CartesianModel): TrendPath[] {
  const style = trendStyle(model);
  const xScale = model.x.continuous;
  if (!style || !xScale) return [];
  const out: TrendPath[] = [];
  for (const { key, color, curve } of trendsOf(model)) {
    // A straight fit bends on a log axis, so its two ends don't describe it there.
    const { x, y } = curve.x.length === 2 && bends(model) ? subdivided(curve) : curve;
    const points: Point[] = [];
    const band: AreaPoint[] = [];
    for (let i = 0; i < x.length; i++) {
      const at = { x: xScale.map(x[i]), y: model.y.scale.map(y[i]) };
      if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) continue;
      points.push(at);
      if (curve.lo && curve.hi) band.push({ x: at.x, y0: model.y.scale.map(curve.lo[i]), y1: model.y.scale.map(curve.hi[i]) });
    }
    if (points.length < 2) continue;
    out.push({
      key,
      color,
      points: points.length > model.plot.width * 2 ? lttbRun(points, Math.ceil(model.plot.width), (p) => p.x, (p) => p.y) : points,
      ...(band.length ? { band } : {}),
      alpha: 1,
      width: style.strokeWidth,
      dash: style.strokeDash,
      opacity: style.opacity,
    });
  }
  return out;
}

function bends(model: CartesianModel): boolean {
  const { x, y } = model.spec.encoding;
  return [x.scale?.type, y.scale?.type].some((type) => type !== undefined && type !== 'linear' && type !== 'time');
}

function subdivided({ x, y }: { x: Float64Array; y: Float64Array }): { x: number[]; y: number[] } {
  const steps = Array.from({ length: 65 }, (_, i) => i / 64);
  return { x: steps.map((t) => lerp(x[0], x[1], t)), y: steps.map((t) => lerp(y[0], y[1], t)) };
}

/** `points` re-spaced to `count`, so curves of different resolution can be blended. */
function resampled<T extends object>(points: readonly T[], count: number): T[] {
  if (points.length === count) return [...points];
  return Array.from({ length: count }, (_, i) => {
    const at = (i * (points.length - 1)) / Math.max(1, count - 1);
    const from = points[Math.floor(at)];
    const to = points[Math.ceil(at)];
    return blended(from, to, at - Math.floor(at));
  });
}

function blended<T extends object>(from: T, to: T, t: number): T {
  return Object.fromEntries(
    Object.entries(to).map(([key, value]) => [key, lerp((from as Record<string, number>)[key], value as number, t)]),
  ) as T;
}

function blendPath(a: TrendPath, b: TrendPath, t: number): TrendPath {
  const mix = <T extends object>(from: readonly T[], to: readonly T[]): T[] => {
    const start = resampled(from, to.length);
    return to.map((point, i) => blended(start[i], point, t));
  };
  return {
    ...b,
    points: mix(a.points, b.points),
    ...(a.band && b.band ? { band: mix(a.band, b.band) } : {}),
    color: mixColor(a.color, b.color, t),
  };
}

/** Round caps would swallow the gaps of a dash pattern; keep them for solid lines and zero-length "dot" dashes. */
function capFor(dash: readonly number[]): CanvasLineCap {
  const dashed = dash.some((n) => n > 0) && !dash.some((n) => n === 0);
  return dashed ? 'butt' : 'round';
}

/**
 * Stroke the fitted curve(s) on the marks canvas, clipped to the plot. Call after
 * the chart's data marks so the trendline sits on top. No-op unless the spec
 * opts in via `trendline` and the x-axis is continuous/temporal. While a morph
 * is drawing, each group's curve glides to its new fit (ones that appear or go
 * away fade); during an entrance they draw on once the marks are mostly in.
 */
export function drawTrendlines(surface: Surface, model: CartesianModel): void {
  const paths = trendPaths(model);
  const morph = chromeMorph<TrendPath[]>(surface, TRENDLINES);
  if (morph) {
    const drawn = visibleItems(blendByKey(morph.from, paths, morph.t, (a, b) => blendPath(a, b, morph.t)));
    stashChrome(surface, TRENDLINES, drawn);
    paintTrendPaths(surface.marks.ctx, morphedModel(surface, model).plot, drawn);
    return;
  }
  const entrance = chromeEntrance(surface);
  const reveal = entrance == null ? 1 : revealAt(entrance, 0.45, 1);
  // Mid-entrance, record how far the lines have drawn on, so an interrupting update fades on from there.
  stashChrome(surface, TRENDLINES, reveal < 1 ? paths.map((path) => ({ ...path, alpha: reveal })) : paths);
  // Entering trendlines draw on from the left.
  if (reveal > 0) paintTrendPaths(surface.marks.ctx, { ...model.plot, width: model.plot.width * reveal }, paths);
}

function paintTrendPaths(ctx: CanvasRenderingContext2D, clip: Rect, paths: readonly TrendPath[]): void {
  if (paths.length === 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  for (const { band, color, alpha } of paths) {
    if (!band) continue;
    ctx.globalAlpha = BAND_OPACITY * Math.min(1, alpha);
    ctx.fillStyle = color;
    ctx.beginPath();
    area()(band, ctx);
    ctx.fill();
  }
  for (const { points, color, alpha, width, dash, opacity } of paths) {
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.lineCap = capFor(dash);
    ctx.globalAlpha = opacity * Math.min(1, alpha);
    ctx.strokeStyle = color;
    ctx.beginPath();
    // Snapping keeps a level line sharp; on a curve it would show as steps.
    const snap = points.length === 2 ? crisp : (y: number) => y;
    points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, snap(p.y)) : ctx.lineTo(p.x, snap(p.y))));
    ctx.stroke();
  }
  ctx.restore();
}

interface TrendLabel {
  /** The fit's group, so a morph can carry the badge to its new place. */
  key: string;
  text: string;
  color: string;
  /** Badge centre. */
  cx: number;
  cy: number;
  /** Badge footprint (text plus pill padding). */
  width: number;
  height: number;
  alpha: number;
}

/** What a badge says: how well the curve fits, or for a moving average what it averages. */
function trendText(model: CartesianModel, trend: Trend): string {
  const { method, window } = resolveTrendline(model.spec)!;
  return method === 'movingAverage' ? word('{n}-point average', { n: window }) : `R\u00B2=${formatNumber(trend.curve.r2, '.2f')}`;
}

/**
 * Place one badge per fit near its line end: past the end when there is room,
 * otherwise just inside it on the side away from the incoming line, so the badge
 * never sits on its own trendline.
 */
function placeTrendLabel(
  model: CartesianModel,
  { key, points }: TrendPath,
  text: string,
  font: string,
  size: number,
  color: string,
): TrendLabel {
  const { plot } = model;
  const { x: x1, y: y1 } = points[points.length - 1];
  const width = measureText(text, font).width + LABEL_PAD_X * 2;
  const height = Math.max(size + LABEL_PAD_Y * 2, size * 1.2);
  const right = plot.x + plot.width;
  let cx: number;
  let cy: number;
  if (x1 + LABEL_GAP + width <= right) {
    cx = x1 + LABEL_GAP + width / 2;
    cy = y1;
  } else {
    cx = x1 - LABEL_GAP - width / 2;
    // Judge the slope over the stretch the badge covers; earlier bends don't matter to it.
    const before = [...points].reverse().find((p) => p.x <= x1 - width) ?? points[0];
    cy = y1 - before.y > 0.5 ? y1 + 3 + height / 2 : y1 - 3 - height / 2;
  }
  const clampTo = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
  cx = clampTo(cx, plot.x + width / 2, right - width / 2);
  cy = clampTo(cy, plot.y + height / 2, plot.y + plot.height - height / 2);
  return { key, text, color, cx, cy, width, height, alpha: 1 };
}

/**
 * Stack badges that share horizontal space so none overlap: clusters of
 * horizontally overlapping badges are spread vertically within the plot, and a
 * cluster taller than the plot keeps only what fits.
 */
function decollide(labels: TrendLabel[], plot: Rect): { kept: TrendLabel[]; dropped: number } {
  const ordered = [...labels].sort((a, b) => a.cx - a.width / 2 - (b.cx - b.width / 2));
  const clusters: TrendLabel[][] = [];
  let reach = -Infinity;
  for (const label of ordered) {
    const left = label.cx - label.width / 2;
    const rightEdge = label.cx + label.width / 2;
    if (clusters.length && left < reach + 2) {
      clusters[clusters.length - 1].push(label);
      reach = Math.max(reach, rightEdge);
    } else {
      clusters.push([label]);
      reach = rightEdge;
    }
  }
  const kept: TrendLabel[] = [];
  let dropped = 0;
  for (const cluster of clusters) {
    const rowH = Math.max(...cluster.map((l) => l.height)) + 2;
    const capacity = Math.max(1, Math.floor((plot.height + 2) / rowH));
    const fits = cluster.slice(0, capacity);
    dropped += cluster.length - fits.length;
    const centers = spreadCenters(fits.map((l) => l.cy), rowH, plot.y + rowH / 2 - 1, plot.y + plot.height - rowH / 2 + 1);
    fits.forEach((l, i) => kept.push({ ...l, cy: centers[i] }));
  }
  return { kept, dropped };
}

/**
 * Add a badge for each fitted line to the HTML overlay (or paint them to
 * canvas when headless). Each sits on a knockout pill in the plot background,
 * in its series hue darkened/lightened just enough to read, and badges are
 * de-collided and recorded in the label ledger. Call after
 * `drawAnnotationLabels`. No-op unless `trendline.label` is set. Badges glide
 * with their lines during a morph; the returned elements (none when headless)
 * let an entrance hold them back until the lines have drawn on.
 */
export function drawTrendlineLabels(surface: Surface, model: CartesianModel): HTMLElement[] {
  const paths = trendStyle(model)?.label ? trendPaths(model) : [];
  const morph = chromeMorph<TrendLabel[]>(surface, TREND_LABELS);
  if (paths.length === 0 && !morph) {
    stashChrome(surface, TREND_LABELS, []);
    return [];
  }

  const { tokens, plot } = model;
  const f = tokens.font;
  const size = f.size.small;
  const font = fontString(size, f.family, f.weight.medium);
  const backdrop = knownBackdrop(surface, tokens);
  const pillBackground = backdrop ? rgbaToCss(backdrop) : tokens.dark ? '#000000' : '#ffffff';
  const pillColor = parseColor(pillBackground);

  let kept: TrendLabel[] = [];
  if (paths.length > 0) {
    const toward = contrastTarget(pillColor, tokens);
    const trends = new Map(trendsOf(model).map((trend) => [trend.key, trend]));
    const labels = paths.map((path) =>
      placeTrendLabel(model, path, trendText(model, trends.get(path.key)!), font, size, toneForContrast(path.color, toward, pillColor, TEXT_CONTRAST_MIN)),
    );
    const placed = decollide(labels, plot);
    kept = placed.kept;
    surface.labels?.omit({ role: 'annotation', reason: 'space', required: false, count: placed.dropped, path: '/trendline/label' });
  }
  const drawn = morph
    ? visibleItems(blendByKey(morph.from, kept, morph.t, (a, b) => ({
      ...b,
      cx: lerp(a.cx, b.cx, morph.t),
      cy: lerp(a.cy, b.cy, morph.t),
      text: switchAt(a.text, b.text, morph.t),
      color: mixColor(a.color, b.color, morph.t),
    })))
    : kept;

  const entrance = chromeEntrance(surface);
  const reveal = entrance == null ? 1 : revealAt(entrance, 0.8, 1);
  stashChrome(surface, TREND_LABELS, reveal < 1 ? drawn.map((label) => ({ ...label, alpha: label.alpha * reveal })) : drawn);
  const elements: HTMLElement[] = [];
  for (const label of drawn) {
    const opacity = label.alpha * reveal;
    if (!(opacity > CHROME_VISIBLE)) continue;
    const el = addOverlayText(surface, tokens, {
      left: label.cx,
      top: label.cy,
      text: label.text,
      color: label.color,
      size,
      weight: f.weight.medium,
      transform: 'translate(-50%,-50%)',
      pill: { background: pillBackground, radius: 3, padX: LABEL_PAD_X, padY: LABEL_PAD_Y },
      role: 'annotation',
      path: '/trendline/label',
      ...(opacity < 1 ? { opacity } : {}),
    });
    if (el) elements.push(el);
  }
  return elements;
}
