/**
 * Candlestick renderer.
 *
 * A custom renderer (it owns its layout): it resolves a {@link CandlestickModel},
 * paints the shared axis chrome via `drawAxesUnderlay` / `drawOverlay`, then one
 * candle per period — a crisp wick from the low to the high and a solid body from
 * the open to the close in the up / down color, or with `style: 'ohlc'` a bar
 * with an open tick on the left and a close tick on the right. Candles are
 * batched by paint (one path per color), so a thousand periods stay cheap, and
 * each one is recorded as render evidence. Volume bars stand in their own pane
 * below and moving averages run across the candles. Hover focuses the period under
 * the pointer; updates carry every candle, bar and average to its new values.
 */

import type { Surface } from '../render/surface';
import type { Rect, Size } from '../types';
import type { CandlestickSpec, ChartSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Hover, HoverPaintState, InteractionModel, TooltipRow } from '../interaction/types';
import { cartesianBrush } from '../interaction/brush';
import type { BrushTarget } from '../interaction/gestures';
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import { RoughPen } from '../rough';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { addText } from '../axes/text';
import { TICK_SIZE } from '../layout';
import { fontString } from '../render/text';
import { toKey } from '../util/data';
import { crisp } from '../util/math';
import { decimateIndices, GAP_INDEX } from '../decimate';
import { formatMeasure, formatNumber, word } from '../format';
import { staggerProgress } from '../animation/stagger';
import { buildCandlestickModel, type Candle, type CandlestickModel } from '../runtime/candlestick';
import { drawAnnotationLabels, drawAnnotations } from './annotations';
import { drawNoData } from './noData';
import { rowAlpha } from './emphasis';
import type { RenderContext } from './index';
import { lerp, mixColor, morphInput, morphKeyed, stashMorphFrame, type MorphPlan } from './morphFrame';

/** A candle as drawn, keyed by period so an update can carry it to its new prices. */
export interface CandleMark {
  key: string;
  /** Pixel center (the wick / OHLC stem). */
  cx: number;
  /** Body width (or the OHLC tick span). */
  width: number;
  /** Wick / OHLC stroke width. */
  stroke: number;
  /** Pixel y of the high (top) and low (bottom) extremes. */
  top: number;
  bottom: number;
  openY: number;
  closeY: number;
  /** Height of the volume bar. */
  volume: number;
  /** Pixel y of each moving average (NaN before it starts). */
  averages: readonly number[];
  color: string;
  /** Highlight alpha, carried so emphasis changes fade instead of snapping. */
  emph: number;
  /** Fade for candles opening in, or leaving mid-morph. */
  alpha: number;
}

/** Fraction of the entrance spread across candles as a left-to-right wave. */
const ENTRANCE_STAGGER = 0.4;
/** Volume supports the prices, so its bars are lighter than the candles. */
const VOLUME_OPACITY = 0.5;
const AVERAGE_WIDTH = 1.5;

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);
const easeOut = (value: number): number => 1 - (1 - value) * (1 - value);

function markOf(candle: Candle, emph: number): CandleMark {
  return {
    key: candle.key,
    cx: candle.cx,
    width: candle.width,
    stroke: candle.stroke,
    top: candle.top,
    bottom: candle.bottom,
    openY: candle.openY,
    closeY: candle.closeY,
    volume: candle.volumeHeight,
    averages: candle.averageYs,
    color: candle.color,
    emph,
    alpha: 1,
  };
}

/** `mark` at fraction `k` of its extent, opened out of (or folded into) its mid-body. */
function heldMark(mark: CandleMark, k: number, alpha: number): CandleMark {
  const mid = (mark.openY + mark.closeY) / 2;
  return {
    ...mark,
    top: lerp(mid, mark.top, k),
    bottom: lerp(mid, mark.bottom, k),
    openY: lerp(mid, mark.openY, k),
    closeY: lerp(mid, mark.closeY, k),
    volume: mark.volume * k,
    alpha,
  };
}

const CANDLE_MORPH: MorphPlan<CandleMark> = {
  lerp: (a, b, t) => ({
    key: b.key,
    cx: lerp(a.cx, b.cx, t),
    width: lerp(a.width, b.width, t),
    stroke: lerp(a.stroke, b.stroke, t),
    top: lerp(a.top, b.top, t),
    bottom: lerp(a.bottom, b.bottom, t),
    openY: lerp(a.openY, b.openY, t),
    closeY: lerp(a.closeY, b.closeY, t),
    volume: lerp(a.volume, b.volume, t),
    averages: b.averages.map((y, i) => (Number.isFinite(a.averages[i]) ? lerp(a.averages[i], y, t) : y)),
    // A candle whose direction flips passes through a doji while its color turns.
    color: mixColor(a.color, b.color, t),
    emph: lerp(a.emph, b.emph, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => heldMark(b, t, t),
  exit: (a, t) => heldMark(a, 1 - t, a.alpha * (1 - t)),
};

/**
 * A candle `k` of the way through its entrance: the body opens from the open
 * price toward the close, then the wick reaches out to the high and the low.
 */
function openingMark(mark: CandleMark, k: number): CandleMark {
  if (k >= 1) return mark;
  const body = easeOut(clamp01(k / 0.6));
  const wick = easeOut(clamp01((k - 0.3) / 0.7));
  const closeY = lerp(mark.openY, mark.closeY, body);
  return {
    ...mark,
    closeY,
    top: lerp(Math.min(mark.openY, closeY), mark.top, wick),
    bottom: lerp(Math.max(mark.openY, closeY), mark.bottom, wick),
    volume: mark.volume * body,
    alpha: mark.alpha * clamp01(k / 0.2),
  };
}

/** Every candle at entrance progress `t`, as a left-to-right wave when `wave` is set. */
function enteringMarks(marks: readonly CandleMark[], t: number, wave: boolean): CandleMark[] {
  const n = marks.length;
  const rank = new Array<number>(n).fill(0);
  if (wave) {
    marks
      .map((_, i) => i)
      .sort((a, b) => marks[a].cx - marks[b].cx || a - b)
      .forEach((index, order) => {
        rank[index] = order;
      });
  }
  return marks.map((mark, i) => openingMark(mark, wave ? staggerProgress(t, rank[i], n, ENTRANCE_STAGGER) : t));
}

/** Length of an OHLC bar's open / close ticks. */
function ohlcTick(width: number): number {
  return Math.max(2, Math.round(width / 2));
}

/** The body rect: open → close, at least 1px tall so a doji still shows its level. */
function bodyOf(mark: CandleMark): { y: number; height: number } {
  const y0 = Math.min(mark.openY, mark.closeY);
  const y1 = Math.max(mark.openY, mark.closeY);
  return { y: y0, height: Math.max(1, y1 - y0) };
}

/** Horizontal half-extent of a drawn candle around its center. */
function halfExtent(mark: CandleMark, ohlc: boolean): number {
  return ohlc ? mark.stroke / 2 + ohlcTick(mark.width) : Math.max(mark.width, mark.stroke) / 2;
}

interface PaintGroup {
  color: string;
  opacity: number;
  stroke: number;
  marks: CandleMark[];
}

/** Marks sharing one paint, so each color draws as a single wick path and body path. */
function paintGroups(marks: readonly CandleMark[]): PaintGroup[] {
  const groups = new Map<string, PaintGroup>();
  for (const mark of marks) {
    const opacity = mark.emph * mark.alpha;
    if (!(opacity > 0)) continue;
    const key = `${mark.color}\u0001${opacity}\u0001${mark.stroke}`;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { color: mark.color, opacity, stroke: mark.stroke, marks: [] }));
    group.marks.push(mark);
  }
  return [...groups.values()];
}

function paintCandleGroup(ctx: CanvasRenderingContext2D, group: PaintGroup): void {
  // Wicks run from each extreme to the body edge (never through the body), so a
  // dimmed candle shows no darker seam where the two overlap.
  let wicks = false;
  ctx.beginPath();
  for (const mark of group.marks) {
    const body = bodyOf(mark);
    if (mark.top < body.y) {
      ctx.moveTo(mark.cx, mark.top);
      ctx.lineTo(mark.cx, body.y);
      wicks = true;
    }
    if (mark.bottom > body.y + body.height) {
      ctx.moveTo(mark.cx, body.y + body.height);
      ctx.lineTo(mark.cx, mark.bottom);
      wicks = true;
    }
  }
  if (wicks) {
    ctx.lineWidth = group.stroke;
    ctx.strokeStyle = group.color;
    ctx.stroke();
  }
  ctx.beginPath();
  for (const mark of group.marks) {
    const body = bodyOf(mark);
    ctx.rect(mark.cx - mark.width / 2, body.y, mark.width, body.height);
  }
  ctx.fillStyle = group.color;
  ctx.fill();
}

function paintOhlcGroup(ctx: CanvasRenderingContext2D, group: PaintGroup): void {
  ctx.beginPath();
  for (const mark of group.marks) {
    const half = mark.stroke / 2;
    const tick = ohlcTick(mark.width);
    ctx.moveTo(mark.cx, Math.min(mark.top, mark.openY, mark.closeY));
    ctx.lineTo(mark.cx, Math.max(mark.bottom, mark.openY, mark.closeY));
    // Ticks start at the stem's edges, so their ends land on whole pixels.
    ctx.moveTo(mark.cx - half - tick, mark.openY);
    ctx.lineTo(mark.cx - half, mark.openY);
    ctx.moveTo(mark.cx + half, mark.closeY);
    ctx.lineTo(mark.cx + half + tick, mark.closeY);
  }
  ctx.lineWidth = group.stroke;
  ctx.strokeStyle = group.color;
  ctx.stroke();
}

function paintSketchCandles(ctx: CanvasRenderingContext2D, model: CandlestickModel, marks: readonly CandleMark[]): void {
  const pen = new RoughPen(ctx, model.sketch ?? {});
  for (const mark of marks) {
    const opacity = mark.emph * mark.alpha;
    if (!(opacity > 0)) continue;
    ctx.globalAlpha = opacity;
    const stroke = { stroke: mark.color };
    if (model.style === 'ohlc') {
      const half = mark.stroke / 2;
      const tick = ohlcTick(mark.width);
      pen.polyline([{ x: mark.cx, y: Math.min(mark.top, mark.openY, mark.closeY) }, { x: mark.cx, y: Math.max(mark.bottom, mark.openY, mark.closeY) }], stroke);
      pen.polyline([{ x: mark.cx - half - tick, y: mark.openY }, { x: mark.cx - half, y: mark.openY }], stroke);
      pen.polyline([{ x: mark.cx + half, y: mark.closeY }, { x: mark.cx + half + tick, y: mark.closeY }], stroke);
      continue;
    }
    const body = bodyOf(mark);
    if (mark.bottom - mark.top >= 1) pen.polyline([{ x: mark.cx, y: mark.top }, { x: mark.cx, y: mark.bottom }], stroke);
    pen.rect(mark.cx - mark.width / 2, body.y, mark.width, body.height, { stroke: mark.color, fill: mark.color });
  }
  ctx.globalAlpha = 1;
}

/** Paint candles (beneath-first order) and record each visible one as evidence. */
function paintCandles(surface: Surface, model: CandlestickModel, marks: readonly CandleMark[]): void {
  if (marks.length === 0) return;
  const ctx = surface.marks.ctx;
  const plot = model.pricePlot;
  const clip: Rect = { x: plot.x - 1, y: plot.y - 1, width: plot.width + 2, height: plot.height + 2 };
  const ohlc = model.style === 'ohlc';
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  ctx.lineCap = 'butt';
  if (model.sketch) paintSketchCandles(ctx, model, marks);
  else {
    for (const group of paintGroups(marks)) {
      ctx.globalAlpha = group.opacity;
      if (ohlc) paintOhlcGroup(ctx, group);
      else paintCandleGroup(ctx, group);
    }
    ctx.globalAlpha = 1;
  }
  ctx.restore();

  const evidence = surface.evidence;
  if (!evidence) return;
  for (const mark of marks) {
    const opacity = mark.emph * mark.alpha;
    if (!(opacity > 0)) continue;
    const half = halfExtent(mark, ohlc);
    const top = Math.min(mark.top, mark.openY, mark.closeY);
    const bottom = Math.max(mark.bottom, mark.openY, mark.closeY, top + 1);
    evidence.mark('box', mark.cx - half, top, half * 2, bottom - top, mark.color, opacity, clip, 1, undefined, mark.emph < 1);
  }
}

/** The volume pane's gridlines, scale labels and caption; its bars stand on the period axis. */
function drawVolumeAxis(surface: Surface, model: CandlestickModel, stage: 'underlay' | 'text'): void {
  const { volume, spec, tokens } = model;
  if (!volume) return;
  const { plot, title } = volume;
  const axis = spec.axes?.y;
  if (stage === 'underlay') {
    if (axis?.grid === false) return;
    const ctx = surface.marks.ctx;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = tokens.color.grid;
    ctx.beginPath();
    for (const { pos } of volume.ticks) {
      ctx.moveTo(plot.x, crisp(pos));
      ctx.lineTo(plot.x + plot.width, crisp(pos));
    }
    ctx.stroke();
    ctx.restore();
    return;
  }
  const size = tokens.font.size.small;
  const font = fontString(size, tokens.font.family, tokens.font.weight.normal);
  const text = { color: tokens.color.textMuted, size, axis: 'y', path: '/encoding/volume' } as const;
  if (volume.captioned) addText(surface, font, { ...text, left: plot.x, top: plot.y - Math.round(size * 1.35), text: title, maxWidth: plot.width, role: 'axis-title' });
  else surface.labels?.omit({ role: 'axis-title', reason: 'space', required: false, count: 1, example: title, axis: 'y', path: text.path });
  if (axis?.show === false || axis?.labels === false) return;
  for (const { pos, label } of volume.ticks) {
    addText(surface, font, {
      ...text, left: 0, top: pos, width: Math.max(0, plot.x - TICK_SIZE - 4), text: label, align: 'right', transform: 'translateY(-50%)', role: 'axis-label',
    });
  }
}

function paintVolume(surface: Surface, model: CandlestickModel, marks: readonly CandleMark[]): void {
  if (!model.volume) return;
  const { plot } = model.volume;
  const floor = plot.y + plot.height;
  const ctx = surface.marks.ctx;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x - 1, plot.y - 1, plot.width + 2, plot.height + 1);
  ctx.clip();
  for (const group of paintGroups(marks)) {
    ctx.globalAlpha = group.opacity * VOLUME_OPACITY;
    ctx.fillStyle = group.color;
    ctx.beginPath();
    // Periods squeezed onto the same pixels hide behind the tallest of them.
    const tallest = new Map<number, CandleMark>();
    for (const mark of group.marks) if (mark.volume > (tallest.get(mark.cx)?.volume ?? 0)) tallest.set(mark.cx, mark);
    for (const { cx, width, volume } of tallest.values()) {
      if (pen) pen.rect(cx - width / 2, floor - volume, width, volume, { stroke: group.color, fill: group.color });
      else ctx.rect(cx - width / 2, floor - volume, width, volume);
    }
    if (!pen) ctx.fill();
  }
  ctx.restore();
  for (const { cx, width, volume, color, emph, alpha } of marks) {
    if (volume > 0) surface.evidence?.mark('bar', cx - width / 2, floor - volume, width, volume, color, VOLUME_OPACITY * emph * alpha, plot, 1, undefined, emph < 1);
  }
}

/** Trace each average through its candles' centers, so the lines travel with them. */
function paintAverages(surface: Surface, model: CandlestickModel, marks: readonly CandleMark[], alpha: number): void {
  const { averages, pricePlot: plot, sketch } = model;
  if (averages.length === 0) return;
  const line = [...marks].sort((a, b) => a.cx - b.cx);
  const xs = line.map((mark) => mark.cx);
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  ctx.globalAlpha = alpha;
  ctx.lineWidth = AVERAGE_WIDTH;
  ctx.lineJoin = 'round';
  averages.forEach(({ color }, k) => {
    const ys = line.map((mark) => mark.averages[k]);
    const kept = decimateIndices(xs, ys, xs.length, Math.max(200, plot.width * 2)) ?? xs.map((_, i) => i);
    const points = kept.filter((i) => i !== GAP_INDEX && Number.isFinite(ys[i])).map((i) => ({ x: xs[i], y: ys[i] }));
    if (points.length === 0) return;
    if (sketch) {
      new RoughPen(ctx, sketch).polyline(points, { stroke: color, strokeWidth: AVERAGE_WIDTH });
      return;
    }
    ctx.strokeStyle = color;
    ctx.beginPath();
    points.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
  });
  ctx.restore();
}

function formatPrice(value: number, format: string | undefined): string {
  return formatMeasure(value, format);
}

/** Signed close − open change with its percentage of the open (raw values, never corrected). */
function changeText(candle: Candle, format: string | undefined): string {
  const change = candle.close - candle.open;
  const sign = change > 0 ? '+' : change < 0 ? '-' : '';
  const magnitude = formatPrice(Math.abs(change), format);
  const share = candle.open !== 0 ? ` (${sign}${formatNumber(Math.abs(change / candle.open), '.2%')})` : '';
  return `${sign}${magnitude}${share}`;
}

function tooltipRows(candle: Candle, model: CandlestickModel): TooltipRow[] {
  const { spec, volume, averages, priceFormat: format } = model;
  const enc = spec.encoding;
  const rows: TooltipRow[] = [
    { label: enc.open.title ?? word('Open'), value: formatPrice(candle.open, format) },
    { label: enc.high.title ?? word('High'), value: formatPrice(candle.high, format) },
    { label: enc.low.title ?? word('Low'), value: formatPrice(candle.low, format) },
    { label: enc.close.title ?? word('Close'), value: formatPrice(candle.close, format) },
    { swatch: candle.color, label: word('Change'), value: changeText(candle, format), strong: true },
  ];
  if (volume && candle.volume !== undefined) {
    rows.push({ label: volume.title, value: formatPrice(candle.volume, enc.volume?.format) });
  }
  averages.forEach(({ label, color }, k) => {
    const value = candle.averages[k];
    // A mean of whole prices is rarely whole itself.
    if (Number.isFinite(value)) rows.push({ swatch: color, label, value: formatPrice(value, format === ',.0f' && !spec.format ? ',.2f' : format) });
  });
  return rows;
}

/** What a hover last painted, so the next one can glide from it. */
interface FocusFrame {
  /** The hovered candle, and its volume bar when there is one. */
  cutouts: Rect[];
  x: number;
  averages: number[];
}

const FOCUS_FRAMES = new WeakMap<Hover, FocusFrame>();

function buildCandlestickInteraction(
  model: CandlestickModel,
  spec: CandlestickSpec,
  tokens: ThemeTokens,
): InteractionModel | undefined {
  const { plot, pricePlot, volume, candles } = model;
  if (candles.length === 0) return undefined;
  const xField = spec.encoding.x.field;
  const ohlc = model.style === 'ohlc';
  let ordered: Candle[] | undefined;
  // Index-style: the candle nearest the pointer's x, anywhere up the plot.
  const nearest = (px: number): Candle => {
    ordered ??= [...candles].sort((a, b) => a.cx - b.cx);
    let lo = 0;
    let hi = ordered.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ordered[mid].cx < px) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(ordered[lo - 1].cx - px) <= Math.abs(ordered[lo].cx - px)) lo -= 1;
    return ordered[lo];
  };
  const within = (px: number, py: number): boolean =>
    px >= plot.x - 6 && px <= plot.x + plot.width + 6 && py >= plot.y - 6 && py <= plot.y + plot.height + 6;
  const focusEnabled = hoverFocusEnabled(spec);
  const background = spec.background ?? tokens.color.background;

  const inside = (area: Rect, x0: number, x1: number, y0: number, y1: number): Rect => {
    const x = Math.max(area.x, x0);
    const y = Math.max(area.y, y0);
    return { x, y, width: Math.max(0, Math.min(area.x + area.width, x1) - x), height: Math.max(0, Math.min(area.y + area.height, y1) - y) };
  };
  // Focus recedes every other period behind a veil, leaving the hovered candle
  // (wick and body, with a little air) and its volume clear.
  const focusOf = (candle: Candle): FocusFrame => {
    const half = Math.max(3, halfExtent(markOf(candle, 1), ohlc) + 2);
    const top = Math.min(candle.top, candle.openY, candle.closeY) - 3;
    const bottom = Math.max(candle.bottom, candle.openY, candle.closeY) + 4;
    const cutouts = [inside(pricePlot, candle.cx - half, candle.cx + half, top, bottom)];
    if (volume) {
      const floor = volume.plot.y + volume.plot.height;
      cutouts.push(inside(volume.plot, candle.cx - half, candle.cx + half, floor - candle.volumeHeight, floor));
    }
    return { cutouts, x: candle.cx, averages: [...candle.averageYs] };
  };
  const focus = (ictx: CanvasRenderingContext2D, hover: Hover, candle: Candle, state: HoverPaintState): void => {
    const target = focusOf(candle);
    const from = state.from ? FOCUS_FRAMES.get(state.from) : undefined;
    const glide = (a: number | undefined, b: number): number => (a !== undefined && Number.isFinite(a) ? lerp(a, b, state.glide) : b);
    const frame: FocusFrame = {
      cutouts: target.cutouts.map((rect, i) => {
        const past = from?.cutouts[i];
        return { x: glide(past?.x, rect.x), y: glide(past?.y, rect.y), width: glide(past?.width, rect.width), height: glide(past?.height, rect.height) };
      }),
      x: glide(from?.x, target.x),
      averages: target.averages.map((y, i) => glide(from?.averages[i], y)),
    };
    FOCUS_FRAMES.set(hover, frame);
    if (focusEnabled) {
      paintCutoutVeil(ictx, plot, background, FOCUS_VEIL * state.focus, (c) => {
        for (const rect of frame.cutouts) c.rect(rect.x, rect.y, rect.width, rect.height);
      });
    }
    ictx.save();
    ictx.globalAlpha = state.focus;
    ictx.strokeStyle = background;
    ictx.lineWidth = 2;
    frame.averages.forEach((y, k) => {
      if (!(y >= pricePlot.y && y <= pricePlot.y + pricePlot.height)) return;
      ictx.fillStyle = model.averages[k].color;
      ictx.beginPath();
      ictx.arc(frame.x, y, 3.5, 0, Math.PI * 2);
      ictx.fill();
      ictx.stroke();
    });
    ictx.restore();
  };

  return {
    region: { x: plot.x, y: plot.y, width: plot.width, height: plot.height },
    hitTest: (px, py) => {
      if (!within(px, py)) return null;
      const candle = nearest(px);
      const hover: Hover = {
        key: `candle:${candle.sourceIndex}`,
        anchorX: candle.cx,
        anchorY: Math.max(pricePlot.y, Math.min(candle.top, pricePlot.y + pricePlot.height)),
        content: { title: model.labelOf(candle), rows: tooltipRows(candle, model) },
      };
      hover.paint = (ictx, state) => focus(ictx, hover, candle, state);
      hover.draw = (ictx) => focus(ictx, hover, candle, { focus: 1, glide: 1 });
      return hover;
    },
    pick: (px, py) => {
      if (!within(px, py)) return null;
      return { kind: 'point', fields: [xField], tuples: [[nearest(px).x]] };
    },
    brush: (def) => ({ ...cartesianBrush(model.base, { ...def, fields: undefined }), ...(model.axis === 'band' ? periodBrush(model, xField) : {}) }),
    zoomAxis: model.zoomAxis,
  };
}

/** Dragging over evenly spaced periods selects the ones whose candles it covers. */
function periodBrush({ candles, zoomAxis: { scale } }: CandlestickModel, field: string): Pick<BrushTarget, 'select' | 'spanOf'> {
  const half = Math.abs(scale.map(1) - scale.map(0)) / 2;
  return {
    select: ([from, to]) => {
      const values = candles.filter(({ cx }) => cx >= from && cx <= to).map(({ x }) => x);
      return values.length ? { kind: 'set', field, values } : null;
    },
    spanOf: (value) => {
      if (value?.kind !== 'set' || value.field !== field) return null;
      const chosen = new Set(value.values.map(toKey));
      const centers = candles.filter(({ x }) => chosen.has(toKey(x))).map(({ cx }) => cx);
      return centers.length ? [Math.min(...centers) - half, Math.max(...centers) + half] : null;
    },
  };
}

export function drawCandlestick(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('rows');
  const candlestick = spec as CandlestickSpec;
  const model = buildCandlestickModel(candlestick, tokens, { ...size, view: context?.view });
  surface.evidence?.data(model.candles.length, 'rows', 0, model.hiddenRows);
  const emphasis = context?.emphasis ?? null;
  const finals = model.candles.map((candle) => markOf(candle, rowAlpha(emphasis, candle.row)));
  // Update morph: candles travel from the ones on screen (new periods open out of
  // their mid-body, removed ones fold away beneath) over the final axes, and a
  // changed highlight fades rather than snapping. The entrance opens each body
  // from its open price, then reaches its wick out — sweeping left to right.
  const morph = morphInput<CandleMark[]>(context);
  const moved = morph ? morphKeyed(morph.from, finals, morph.t, CANDLE_MORPH) : null;
  const progress = context?.entranceProgress;
  const frame = moved
    ? [...moved.exits, ...moved.items]
    : progress != null && progress < 1
      ? enteringMarks(finals, Math.max(0, progress), finals.length >= 3 && !model.sketch)
      : finals;
  stashMorphFrame(surface, 'candlestick', frame);

  drawAxesUnderlay(surface, model.base);
  drawVolumeAxis(surface, model, 'underlay');
  paintVolume(surface, model, frame);
  paintCandles(surface, model, frame);
  paintAverages(surface, model, [...(moved?.items ?? frame), ...model.beyond.map((candle) => markOf(candle, 1))], progress ?? 1);
  if (model.candles.length === 0) {
    drawOverlay(surface, model.base);
    const rows = Array.isArray(candlestick.data) ? candlestick.data.length : 0;
    drawNoData(surface, tokens, model.plot, rows === 0 ? 'No data' : 'No values');
    return;
  }
  drawAnnotations(surface, model.base);
  drawOverlay(surface, model.base);
  drawVolumeAxis(surface, model, 'text');
  if (model.thinnedTicks > 0 && candlestick.axes?.x?.show !== false && candlestick.axes?.x?.labels !== false) {
    // Index-axis labels skipped for room; every candle stays identifiable by its tooltip.
    surface.labels?.omit({ role: 'axis-label', reason: 'collision', required: false, count: model.thinnedTicks, axis: 'x', path: '/axes/x' });
  }
  drawAnnotationLabels(surface, model.base);
  return buildCandlestickInteraction(model, candlestick, tokens);
}
