/**
 * Derived trendlines for cartesian charts — a linear line of best fit overlaid
 * on a scatter, line, or area plot via `spec.trendline`.
 *
 * The regression is computed from the already-resolved `CartesianModel` series
 * (one fit per group, or a single overall fit), and the fitted line is stroked
 * across each group's x-extent. Marks land on the marks canvas; optional `R²`
 * labels live in the HTML overlay (or are painted to canvas when headless),
 * mirroring how `annotations` render. Pure presentation — no data reshaping.
 */

import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import type { TrendlineConfig } from '../spec/types';
import type { Rect } from '../types';
import { linearRegression, type RegressionFit } from '../analyze/regression';
import { parseColor, rgbaToCss } from '../color';
import { fontString, measureText } from '../render/text';
import { CHROME_VISIBLE, chromeEntrance, chromeMorph, revealAt, stashChrome, visibleItems } from '../render/chromeMotion';
import { accessor, toDate, toNumber } from '../util/data';
import { crisp } from '../util/math';
import { morphedModel } from '../axes/morph';
import { addOverlayText } from './chrome';
import { spreadCenters } from './labelLayout';
import { contrastTarget, knownBackdrop, toneForContrast } from './legibility';
import { lerp, mixColor, switchAt } from './morphFrame';

/**
 * Defaults that make a fit read as a derived overlay rather than another data
 * series: a lighter dashed stroke, slightly translucent.
 */
const DEFAULT_STROKE_WIDTH = 1.5;
const DEFAULT_STROKE_DASH = [6, 4];
const DEFAULT_OPACITY = 0.85;

/** R² badge geometry: a knockout pill in the plot background behind the text. */
const LABEL_PAD_X = 4;
const LABEL_PAD_Y = 1;
const LABEL_GAP = 6;
const TRENDLINES = 'trendlines';
/** Stash name of the R² badges (an entrance fades them in place; see chromeMotion's fadeChrome). */
export const TREND_LABELS = 'trendlines:labels';

/** A fitted line as drawn, keyed by its group so a morph can carry it to the new fit. */
interface TrendSegment {
  key: string;
  color: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  alpha: number;
  /** Stroke style, kept so a line whose trendline was switched off can still fade out. */
  width: number;
  dash: number[];
  opacity: number;
}

/**
 * Pair two frames' items by key: shared ones interpolate via `mix`, new ones
 * fade in where they land, and gone ones fade out where they were (first, so
 * they paint beneath).
 */
function blendByKey<T extends { key: string; alpha: number }>(from: readonly T[], to: readonly T[], t: number, mix: (a: T, b: T) => T): T[] {
  const before = new Map(from.map((item) => [item.key, item]));
  const now = new Set(to.map((item) => item.key));
  return [
    ...from.filter((item) => !now.has(item.key)).map((item) => ({ ...item, alpha: item.alpha * (1 - t) })),
    ...to.map((item) => {
      const prev = before.get(item.key);
      return prev ? { ...mix(prev, item), alpha: lerp(prev.alpha, item.alpha, t) } : { ...item, alpha: item.alpha * t };
    }),
  ];
}
const TEXT_CONTRAST_MIN = 4.5;

interface ResolvedTrendline {
  method: 'linear';
  /** undefined = auto (per-group when the chart splits into series). */
  groupBy: boolean | undefined;
  label: boolean;
  color: string | undefined;
  strokeWidth: number;
  strokeDash: number[];
  /** Stroke opacity: translucent by default, opaque for an explicit color. */
  opacity: number;
}

interface TrendGroup {
  /** The group's identity: its series key, or 'all' for a single overall fit. */
  key: string;
  color: string;
  fit: RegressionFit;
  xMin: number;
  xMax: number;
}

/** Resolve a `trendline` field (boolean | config) to a settled config, or null. */
function resolveTrendline(value: unknown): ResolvedTrendline | null {
  if (!value) return null;
  const cfg = (typeof value === 'object' ? value : {}) as TrendlineConfig;
  return {
    method: 'linear',
    groupBy: cfg.groupBy,
    label: cfg.label ?? false,
    color: cfg.color,
    strokeWidth: cfg.strokeWidth ?? DEFAULT_STROKE_WIDTH,
    strokeDash: cfg.strokeDash ?? DEFAULT_STROKE_DASH,
    opacity: cfg.color === undefined ? DEFAULT_OPACITY : 1,
  };
}

/** Coerce an x value to its numeric domain position (epoch ms for time scales). */
function xToNum(model: CartesianModel, value: unknown): number {
  if (model.x.kind === 'time') {
    const d = toDate(value);
    return d ? d.getTime() : NaN;
  }
  return toNumber(value);
}

/** Fit one regression per group (or a single overall fit) from the model rows. */
function trendGroups(model: CartesianModel, cfg: ResolvedTrendline): TrendGroup[] {
  const readX = accessor(model.x.field);
  const readY = accessor(model.y.field ?? '');
  const grouped = cfg.groupBy ?? model.series.length > 1;
  const muted = cfg.color ?? model.tokens.color.textMuted;

  const buckets = grouped
    ? model.series.map((s) => ({ key: s.key, color: cfg.color ?? s.color, rows: s.rows }))
    : [{ key: 'all', color: muted, rows: model.series.flatMap((s) => s.rows) }];

  const out: TrendGroup[] = [];
  for (const bucket of buckets) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const row of bucket.rows) {
      const xn = xToNum(model, readX(row));
      const yn = toNumber(readY(row));
      if (!Number.isFinite(xn) || !Number.isFinite(yn)) continue;
      xs.push(xn);
      ys.push(yn);
    }
    const fit = linearRegression(xs, ys);
    if (!fit) continue;
    out.push({ key: bucket.key, color: bucket.color, fit, xMin: Math.min(...xs), xMax: Math.max(...xs) });
  }
  return out;
}

/** The pixel segment of each group's fit, skipping fits the scales can't place. */
function trendSegments(model: CartesianModel, cfg: ResolvedTrendline, groups: readonly TrendGroup[]): TrendSegment[] {
  const out: TrendSegment[] = [];
  for (const g of groups) {
    const x0 = model.x.pixel(g.xMin);
    const x1 = model.x.pixel(g.xMax);
    const y0 = model.y.pixel(g.fit.predict(g.xMin));
    const y1 = model.y.pixel(g.fit.predict(g.xMax));
    if (
      x0 == null ||
      x1 == null ||
      !Number.isFinite(x0) ||
      !Number.isFinite(x1) ||
      !Number.isFinite(y0) ||
      !Number.isFinite(y1)
    ) {
      continue;
    }
    out.push({ key: g.key, color: g.color, x0, y0, x1, y1, alpha: 1, width: cfg.strokeWidth, dash: cfg.strokeDash, opacity: cfg.opacity });
  }
  return out;
}

/** Round caps would swallow the gaps of a dash pattern; keep them for solid lines and zero-length "dot" dashes. */
function capFor(dash: readonly number[]): CanvasLineCap {
  const dashed = dash.some((n) => n > 0) && !dash.some((n) => n === 0);
  return dashed ? 'butt' : 'round';
}

/**
 * Stroke the fitted line(s) on the marks canvas, clipped to the plot. Call after
 * the chart's data marks so the trendline sits on top. No-op unless the spec
 * opts in via `trendline` and the x-axis is continuous/temporal. While a morph
 * is drawing, each group's line glides to its new fit (lines that appear or go
 * away fade); during an entrance the lines draw on once the marks are mostly in.
 */
export function drawTrendlines(surface: Surface, model: CartesianModel): void {
  const cfg = resolveTrendline((model.spec as { trendline?: unknown }).trendline);
  const usable = !!cfg && model.x.kind !== 'band' && model.x.kind !== 'point';
  const groups = usable ? trendGroups(model, cfg) : [];
  const segments = cfg ? trendSegments(model, cfg, groups) : [];
  const morph = chromeMorph<TrendSegment[]>(surface, TRENDLINES);
  if (morph) {
    const drawn = visibleItems(blendByKey(morph.from, segments, morph.t, (a, b) => ({
      ...b,
      x0: lerp(a.x0, b.x0, morph.t),
      y0: lerp(a.y0, b.y0, morph.t),
      x1: lerp(a.x1, b.x1, morph.t),
      y1: lerp(a.y1, b.y1, morph.t),
      color: mixColor(a.color, b.color, morph.t),
    })));
    stashChrome(surface, TRENDLINES, drawn);
    paintTrendSegments(surface.marks.ctx, morphedModel(surface, model).plot, drawn);
    return;
  }
  const entrance = chromeEntrance(surface);
  const reveal = entrance == null ? 1 : revealAt(entrance, 0.45, 1);
  // Mid-entrance, record how far the lines have drawn on, so an interrupting update fades on from there.
  stashChrome(surface, TRENDLINES, reveal < 1 ? segments.map((s) => ({ ...s, alpha: reveal })) : segments);
  if (!cfg || !usable || groups.length === 0) return;
  if (!(reveal > 0)) return;
  const ctx = surface.marks.ctx;
  const { plot } = model;

  ctx.save();
  ctx.beginPath();
  // Entering trendlines draw on from the left.
  ctx.rect(plot.x, plot.y, reveal < 1 ? plot.width * reveal : plot.width, plot.height);
  ctx.clip();
  ctx.lineWidth = cfg.strokeWidth;
  ctx.setLineDash(cfg.strokeDash);
  ctx.lineCap = capFor(cfg.strokeDash);
  ctx.globalAlpha = cfg.opacity;

  for (const s of segments) {
    ctx.strokeStyle = s.color;
    ctx.beginPath();
    ctx.moveTo(s.x0, crisp(s.y0));
    ctx.lineTo(s.x1, crisp(s.y1));
    ctx.stroke();
  }

  ctx.restore();
}

/** Paint morphing trendline segments, each at its own opacity, clipped to the (moving) plot. */
function paintTrendSegments(ctx: CanvasRenderingContext2D, plot: Rect, segments: readonly TrendSegment[]): void {
  if (segments.length === 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  for (const s of segments) {
    if (!(s.alpha > 0.002)) continue;
    ctx.lineWidth = s.width;
    ctx.setLineDash(s.dash);
    ctx.lineCap = capFor(s.dash);
    ctx.globalAlpha = s.opacity * Math.min(1, s.alpha);
    ctx.strokeStyle = s.color;
    ctx.beginPath();
    ctx.moveTo(s.x0, crisp(s.y0));
    ctx.lineTo(s.x1, crisp(s.y1));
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

/**
 * Place one `R²` badge per fit near its line end: past the end when there is
 * room, otherwise just inside it on the side away from the incoming line, so
 * the badge never sits on its own trendline.
 */
function placeTrendLabel(
  model: CartesianModel,
  g: TrendGroup,
  font: string,
  size: number,
  color: string,
): TrendLabel | null {
  const { plot } = model;
  const x0 = model.x.pixel(g.xMin);
  const x1 = model.x.pixel(g.xMax);
  const y0 = model.y.pixel(g.fit.predict(g.xMin));
  const y1 = model.y.pixel(g.fit.predict(g.xMax));
  if (x1 == null || !Number.isFinite(x1) || !Number.isFinite(y1)) return null;

  const text = `R\u00B2=${g.fit.r2.toFixed(2)}`;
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
    const falling = x0 != null && Number.isFinite(x0) && Number.isFinite(y0) && y1 - y0 > 0.5;
    cy = falling ? y1 + 3 + height / 2 : y1 - 3 - height / 2;
  }
  const clampTo = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));
  cx = clampTo(cx, plot.x + width / 2, right - width / 2);
  cy = clampTo(cy, plot.y + height / 2, plot.y + plot.height - height / 2);
  return { key: g.key, text, color, cx, cy, width, height, alpha: 1 };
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
 * Add `R²` badges for each fitted line to the HTML overlay (or paint them to
 * canvas when headless). Each sits on a knockout pill in the plot background,
 * in its series hue darkened/lightened just enough to read, and badges are
 * de-collided and recorded in the label ledger. Call after
 * `drawAnnotationLabels`. No-op unless `trendline.label` is set. Badges glide
 * with their lines during a morph; the returned elements (none when headless)
 * let an entrance hold them back until the lines have drawn on.
 */
export function drawTrendlineLabels(surface: Surface, model: CartesianModel): HTMLElement[] {
  const cfg = resolveTrendline((model.spec as { trendline?: unknown }).trendline);
  const usable = !!cfg && cfg.label && model.x.kind !== 'band' && model.x.kind !== 'point';
  const groups = usable ? trendGroups(model, cfg) : [];
  const morph = chromeMorph<TrendLabel[]>(surface, TREND_LABELS);
  if (groups.length === 0 && !morph) {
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
  if (groups.length > 0) {
    const labels: TrendLabel[] = [];
    const toward = contrastTarget(pillColor, tokens);
    for (const g of groups) {
      const color = toneForContrast(g.color, toward, pillColor, TEXT_CONTRAST_MIN);
      const label = placeTrendLabel(model, g, font, size, color);
      if (label) labels.push(label);
    }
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
