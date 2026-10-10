/**
 * Cartesian hit-testing.
 *
 * Builds an `InteractionModel` from a resolved `CartesianModel`:
 *   - line / area / bar / point-x  → shared-x "index" hover (crosshair + one
 *     tooltip row per series at the focused x).
 *   - scatter (quantitative x)      → nearest-point hover (focus ring).
 *
 * Hovers focus what's under the pointer — the hovered bar group, or the nearest
 * series of a multi-series line/area/scatter — by receding the rest of the plot
 * behind a veil, and glide their crosshair/markers between positions. All
 * highlight drawing targets the interaction canvas in CSS px; nothing here
 * mutates the marks layer, so hover never triggers a full redraw.
 */

import type { Rect } from '../types';
import type { CartesianModel } from '../runtime/cartesian';
import type { CartesianGeometry } from '../charts/geometry';
import { accessor, toKey, toNumber } from '../util/data';
import { formatValue } from '../format';
import { withAlpha } from '../color';
import type { Hover, HoverPaintState, InteractionModel, TooltipRow } from './types';
import type { SelectionValue } from '../spec/selection';
import { FOCUS_VEIL, focusSubset, focusVeilColor, hoverFocusEnabled, paintFocusedGeometry, paintFocusVeil, type FocusTarget } from './focus';

const HIT_RADIUS = 26; // scatter nearest-point pickup radius (px)

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** The focused marks a hover emphasizes, keyed so equal focus doesn't re-fade. */
interface HoverFocus {
  key: string;
  geometry: CartesianGeometry;
}

function resolveFocus(model: CartesianModel, target: FocusTarget | null): HoverFocus | null {
  if (!hoverFocusEnabled(model.spec)) return null;
  const geometry = focusSubset(model.geometry, target);
  return geometry && target ? { key: `${target.category ?? ''}\u0001${target.series ?? ''}`, geometry } : null;
}

/**
 * Recede the plot and repaint the focused marks, cross-fading from the previous
 * hover's focus while gliding so emphasis moves with the pointer.
 */
function paintFocus(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  focus: HoverFocus | null,
  previous: HoverFocus | null | undefined,
  state: HoverPaintState,
): void {
  if (!focus && !previous) return;
  paintFocusVeil(ctx, model.plot, focusVeilColor(model), FOCUS_VEIL * state.focus);
  const crossfade = previous && previous.key !== focus?.key && state.glide < 1;
  if (crossfade) paintFocusedGeometry(ctx, model, previous.geometry, 1 - state.glide);
  if (focus) paintFocusedGeometry(ctx, model, focus.geometry, crossfade ? state.glide : 1);
}

export function tooltipEnabled(spec: CartesianModel['spec']): boolean {
  const tt = spec.tooltip;
  if (tt === false) return false;
  if (tt && typeof tt === 'object' && tt.show === false) return false;
  return true;
}

export function buildCartesianInteraction(model: CartesianModel): InteractionModel | null {
  if (!tooltipEnabled(model.spec) || model.series.length === 0) {
    return model.legendHits?.length
      ? { region: model.plot, hitTest: () => null, legendHits: model.legendHits }
      : null;
  }
  const interaction = model.spec.type === 'scatter' ? scatterInteraction(model) : indexInteraction(model);
  if (interaction) interaction.legendHits = model.legendHits;
  return interaction;
}

function inside(r: Rect, px: number, py: number, pad = 0): boolean {
  return (
    px >= r.x - pad &&
    px <= r.x + r.width + pad &&
    py >= r.y - pad &&
    py <= r.y + r.height + pad
  );
}

/* ------------------------------------------------------------------ */
/* Shared-x index hover (line / area / bar / point)                    */
/* ------------------------------------------------------------------ */

interface Stop {
  key: string;
  value: unknown;
  px: number;
}

interface SeriesLookup {
  key: string;
  label: string;
  color: string;
  /** xKey → raw y value. */
  byX: Map<string, { y: number; seriesValue: unknown }>;
}

interface IndexContext {
  model: CartesianModel;
  xField: string;
  yField: string;
  xFormat: string | undefined;
  yFormat: string | undefined;
  band: boolean;
  horizontal: boolean;
  showDots: boolean;
  stops: Stop[];
  lookups: SeriesLookup[];
  multi: boolean;
  nearestStop(px: number): Stop;
}

function buildIndexContext(model: CartesianModel): IndexContext | null {
  const { plot, x, y, series } = model;
  const xField = x.field;
  const yField = y.field ?? model.spec.encoding.y.field;
  const readX = accessor(xField);
  const readY = accessor(yField);
  const xFormat = model.spec.encoding.x?.format;
  const yFormat = model.spec.encoding.y?.format;
  const band = x.kind === 'band';
  const horizontal = model.orientation === 'horizontal';
  const showDots = !model.stacked && !band;

  const stopByKey = new Map<string, Stop>();
  const lookups: SeriesLookup[] = [];

  for (const s of series) {
    const byX = new Map<string, { y: number; seriesValue: unknown }>();
    for (const row of s.rows) {
      const xv = readX(row);
      const k = toKey(xv);
      const yv = toNumber(readY(row));
      if (!Number.isNaN(yv)) byX.set(k, { y: yv, seriesValue: s.value });
      if (!stopByKey.has(k)) {
        const px = x.pixel(xv);
        if (px != null) stopByKey.set(k, { key: k, value: xv, px });
      }
    }
    lookups.push({ key: s.key, label: s.label, color: s.color, byX });
  }

  const stops = [...stopByKey.values()].sort((a, b) => a.px - b.px);
  if (stops.length === 0) return null;
  const multi = series.length > 1;

  const nearestStop = (px: number): Stop => {
    let best = stops[0];
    let bestDist = Math.abs(px - best.px);
    for (let i = 1; i < stops.length; i++) {
      const d = Math.abs(px - stops[i].px);
      if (d < bestDist) {
        bestDist = d;
        best = stops[i];
      }
    }
    return best;
  };
  void plot;
  void y;
  return { model, xField, yField, xFormat, yFormat, band, horizontal, showDots, stops, lookups, multi, nearestStop };
}

function indexInteraction(model: CartesianModel): InteractionModel | null {
  const ctx = buildIndexContext(model);
  if (!ctx) return null;
  return { region: model.plot, hitTest: indexHitTest(ctx), pick: indexPick(ctx) };
}

interface IndexDot {
  key: string;
  py: number;
  color: string;
}

/** What an index hover last painted, so the next hover can glide from it. */
interface IndexFrame {
  focus: HoverFocus | null;
  px: number;
  dots: Map<string, number>;
}

const INDEX_FRAMES = new WeakMap<Hover, IndexFrame>();

/** The stacked band whose span contains `py` at category pixel `px`, if any. */
function stackedBandAt(geometry: CartesianGeometry | undefined, px: number, py: number): string | undefined {
  if (geometry?.kind !== 'area' || !geometry.stacked) return undefined;
  for (const band of geometry.bands) {
    let nearest: { x: number; y0: number; y1: number } | undefined;
    for (const p of band.points) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y1)) continue;
      if (!nearest || Math.abs(p.x - px) < Math.abs(nearest.x - px)) nearest = p;
    }
    if (nearest && py >= Math.min(nearest.y0, nearest.y1) && py <= Math.max(nearest.y0, nearest.y1)) return band.series.key;
  }
  return undefined;
}

function indexHitTest(ctx: IndexContext): (px: number, py: number) => Hover | null {
  return (px, py) => {
    const { model, yField, yFormat, xFormat, horizontal, showDots, lookups, multi, nearestStop } = ctx;
    const { plot, y } = model;
    if (!inside(plot, px, py, 6)) return null;
    const best = nearestStop(horizontal ? py : px);

    const rows: TooltipRow[] = [];
    const dots: IndexDot[] = [];
    let nearestDy = Infinity;
    let nearestIdx = -1;
    let nearestKey: string | undefined;

    for (const lk of lookups) {
      const raw = lk.byX.get(best.key);
      if (raw == null) continue;
      const dotY = y.pixel(raw.y);
      if (showDots) {
        const dy = Math.abs(dotY - py);
        if (dy < nearestDy) {
          nearestDy = dy;
          nearestIdx = dots.length;
          nearestKey = lk.key;
        }
        dots.push({ key: lk.key, py: dotY, color: lk.color });
      }
      rows.push({
        swatch: lk.color,
        label: multi ? lk.label : (model.spec.encoding.y.title ?? yField),
        value: formatValue(raw.y, yFormat),
      });
    }

    if (rows.length === 0) return null;
    // Dots and rows are pushed together when dots are shown, so indices align.
    if (nearestIdx >= 0) rows[nearestIdx].strong = true;

    // Bars focus their category; multi-series lines/areas focus the series
    // nearest the pointer (or, when stacked, the band under it).
    const focusSeries = !ctx.band && multi ? (nearestKey ?? stackedBandAt(model.geometry, best.px, py)) : undefined;
    const target: FocusTarget | null = ctx.band ? { category: best.key } : focusSeries != null ? { series: focusSeries } : null;
    const anchorY = showDots && nearestIdx >= 0 ? dots[nearestIdx].py : py;

    const hover: Hover = {
      key: focusSeries != null ? `${best.key}\u0001${focusSeries}` : best.key,
      anchorX: horizontal ? px : best.px,
      anchorY: horizontal ? best.px : anchorY,
      content: { title: formatValue(best.value, xFormat), rows },
      paint: (canvasCtx, state) => paintIndexHover(ctx, hover, best, dots, nearestIdx, target, canvasCtx, state),
    };
    hover.draw = (canvasCtx) => paintIndexHover(ctx, hover, best, dots, nearestIdx, target, canvasCtx, { focus: 1, glide: 1 });
    return hover;
  };
}

function paintIndexHover(
  state: IndexContext,
  hover: Hover,
  best: Stop,
  dots: IndexDot[],
  nearestIdx: number,
  target: FocusTarget | null,
  ctx: CanvasRenderingContext2D,
  paint: HoverPaintState,
): void {
  const { model, band, horizontal } = state;
  const { plot, x } = model;
  let frame = INDEX_FRAMES.get(hover);
  if (!frame) {
    frame = { focus: null, px: best.px, dots: new Map() };
    INDEX_FRAMES.set(hover, frame);
  }
  // Resolve focus from the current geometry each paint, so a hover that began
  // mid-entrance or mid-morph settles onto the finished marks.
  frame.focus = resolveFocus(model, target);
  const prev = paint.from ? INDEX_FRAMES.get(paint.from) : undefined;
  paintFocus(ctx, model, frame.focus, prev?.focus, paint);

  const pos = prev ? lerp(prev.px, best.px, paint.glide) : best.px;
  frame.px = pos;
  ctx.save();
  ctx.globalAlpha = paint.focus;
  // Crosshair / category band (focused bars already carry the emphasis).
  if (band) {
    if (!frame.focus) {
      const half = x.bandwidth / 2;
      ctx.fillStyle = withAlpha(model.tokens.color.text, 0.06);
      if (horizontal) ctx.fillRect(plot.x, pos - half, plot.width, x.bandwidth);
      else ctx.fillRect(pos - half, plot.y, x.bandwidth, plot.height);
    }
  } else {
    ctx.strokeStyle = withAlpha(model.tokens.color.text, 0.28);
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(pos) + 0.5, plot.y);
    ctx.lineTo(Math.round(pos) + 0.5, plot.y + plot.height);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // Focus dots glide with their series.
  for (let i = 0; i < dots.length; i++) {
    const dot = dots[i];
    const fromY = prev?.dots.get(dot.key);
    const dotY = fromY != null ? lerp(fromY, dot.py, paint.glide) : dot.py;
    frame.dots.set(dot.key, dotY);
    drawIndexDot(ctx, model, pos, dotY, dot.color, i === nearestIdx);
  }
  ctx.restore();
}

function drawIndexDot(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  px: number,
  py: number,
  color: string,
  strong: boolean,
): void {
  ctx.beginPath();
  ctx.fillStyle = model.tokens.color.background;
  ctx.arc(px, py, strong ? 6 : 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.fillStyle = color;
  ctx.arc(px, py, strong ? 4 : 3, 0, Math.PI * 2);
  ctx.fill();
}

function indexPick(ctx: IndexContext): (px: number, py: number) => SelectionValue | null {
  return (px, py) => {
    const { model, xField, horizontal, nearestStop, lookups } = ctx;
    if (!inside(model.plot, px, py, 6)) return null;
    const best = nearestStop(horizontal ? py : px);
    if (model.seriesField) {
      let nearest: { seriesValue: unknown } | undefined;
      let bestDist = Infinity;
      const valuePx = horizontal ? px : py;
      for (const lk of lookups) {
        const raw = lk.byX.get(best.key);
        if (!raw) continue;
        const d = Math.abs(model.y.pixel(raw.y) - valuePx);
        if (d < bestDist) {
          bestDist = d;
          nearest = raw;
        }
      }
      if (nearest) {
        return { kind: 'point', fields: [xField, model.seriesField], tuples: [[best.value, nearest.seriesValue]] };
      }
    }
    return { kind: 'point', fields: [xField], tuples: [[best.value]] };
  };
}

/* ------------------------------------------------------------------ */
/* Scatter nearest-point hover                                         */
/* ------------------------------------------------------------------ */

interface ScatterPoint {
  px: number;
  py: number;
  color: string;
  seriesKey: string;
  seriesLabel: string;
  seriesValue: unknown;
  xVal: unknown;
  yVal: unknown;
  sizeVal?: unknown;
}

interface ScatterState {
  model: CartesianModel;
  xField: string;
  yField: string;
  sizeField?: string;
  xFormat?: string;
  yFormat?: string;
  sizeFormat?: string;
  multi: boolean;
  points: ScatterPoint[];
  nearest(px: number, py: number): number;
}

function buildScatterState(model: CartesianModel): ScatterState | null {
  const { plot, x, y, series } = model;
  const xField = x.field;
  const yField = y.field ?? model.spec.encoding.y.field;
  const readX = accessor(xField);
  const readY = accessor(yField);
  const sizeField = model.spec.encoding.size?.field;
  const readSize = sizeField ? accessor(sizeField) : null;
  const xFormat = model.spec.encoding.x?.format;
  const yFormat = model.spec.encoding.y?.format;
  const sizeFormat = model.spec.encoding.size?.format;
  const multi = series.length > 1;

  const points: ScatterPoint[] = [];
  for (const s of series) {
    for (const row of s.rows) {
      const xv = readX(row);
      const yv = readY(row);
      const px = x.pixel(xv);
      const py = y.pixel(yv);
      if (px == null || Number.isNaN(py)) continue;
      points.push({
        px,
        py,
        color: s.color,
        seriesKey: s.key,
        seriesLabel: s.label,
        seriesValue: s.value,
        xVal: xv,
        yVal: yv,
        sizeVal: readSize ? readSize(row) : undefined,
      });
    }
  }
  if (points.length === 0) return null;

  const cell = HIT_RADIUS;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < points.length; i++) {
    const col = Math.floor(points[i].px / cell);
    const row = Math.floor(points[i].py / cell);
    const key = `${col},${row}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(i);
    else grid.set(key, [i]);
  }

  const nearest = (px: number, py: number): number => {
    if (!inside(plot, px, py, HIT_RADIUS)) return -1;
    let best = -1;
    let bestSq = HIT_RADIUS * HIT_RADIUS;
    const col = Math.floor(px / cell);
    const row = Math.floor(py / cell);
    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        const bucket = grid.get(`${col + dc},${row + dr}`);
        if (!bucket) continue;
        for (const i of bucket) {
          const dx = points[i].px - px;
          const dy = points[i].py - py;
          const sq = dx * dx + dy * dy;
          if (sq < bestSq || (sq === bestSq && i > best)) {
            bestSq = sq;
            best = i;
          }
        }
      }
    }
    return best;
  };
  return { model, xField, yField, sizeField, xFormat, yFormat, sizeFormat, multi, points, nearest };
}

function scatterInteraction(model: CartesianModel): InteractionModel | null {
  const state = buildScatterState(model);
  if (!state) return null;
  return { region: model.plot, hitTest: scatterHitTest(state), pick: scatterPick(state) };
}

/** What a scatter hover last painted, so the next hover can glide from it. */
interface ScatterFrame {
  focus: HoverFocus | null;
  x: number;
  y: number;
}

const SCATTER_FRAMES = new WeakMap<Hover, ScatterFrame>();

function scatterHitTest(state: ScatterState): (px: number, py: number) => Hover | null {
  return (px, py) => {
    const { model, xField, yField, sizeField, xFormat, yFormat, sizeFormat, multi, points, nearest } = state;
    const best = nearest(px, py);
    if (best < 0) return null;
    const p = points[best];

    const rows: TooltipRow[] = [
      { swatch: p.color, label: model.spec.encoding.x?.title ?? xField, value: formatValue(p.xVal, xFormat) },
      { label: model.spec.encoding.y.title ?? yField, value: formatValue(p.yVal, yFormat) },
    ];
    if (sizeField && p.sizeVal != null) {
      rows.push({
        label: model.spec.encoding.size?.title ?? sizeField,
        value: formatValue(p.sizeVal, sizeFormat),
        muted: true,
      });
    }

    // Multi-series scatters focus the hovered point's series.
    const target: FocusTarget | null = multi ? { series: p.seriesKey } : null;
    const hover: Hover = {
      key: `${best}`,
      anchorX: p.px,
      anchorY: p.py,
      content: { title: multi ? p.seriesLabel : undefined, rows },
      paint: (ctx, paint) => paintScatterHover(model, hover, p, target, ctx, paint),
    };
    hover.draw = (ctx) => paintScatterHover(model, hover, p, target, ctx, { focus: 1, glide: 1 });
    return hover;
  };
}

function paintScatterHover(
  model: CartesianModel,
  hover: Hover,
  p: ScatterPoint,
  target: FocusTarget | null,
  ctx: CanvasRenderingContext2D,
  paint: HoverPaintState,
): void {
  let frame = SCATTER_FRAMES.get(hover);
  if (!frame) {
    frame = { focus: null, x: p.px, y: p.py };
    SCATTER_FRAMES.set(hover, frame);
  }
  frame.focus = resolveFocus(model, target);
  const prev = paint.from ? SCATTER_FRAMES.get(paint.from) : undefined;
  paintFocus(ctx, model, frame.focus, prev?.focus, paint);
  const cx = prev ? lerp(prev.x, p.px, paint.glide) : p.px;
  const cy = prev ? lerp(prev.y, p.py, paint.glide) : p.py;
  frame.x = cx;
  frame.y = cy;
  // The focus ring tightens onto the point as it fades in.
  const radius = 8 + 4 * (1 - paint.focus);
  ctx.save();
  ctx.globalAlpha = paint.focus;
  ctx.beginPath();
  ctx.strokeStyle = model.tokens.color.background;
  ctx.lineWidth = 3;
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.strokeStyle = p.color;
  ctx.lineWidth = 2;
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function scatterPick(state: ScatterState): (px: number, py: number) => SelectionValue | null {
  return (px, py) => {
    const { model, xField, yField, points, nearest } = state;
    const best = nearest(px, py);
    if (best < 0) return null;
    const p = points[best];
    if (model.seriesField) {
      return { kind: 'point', fields: [model.seriesField], tuples: [[p.seriesValue]] };
    }
    return { kind: 'point', fields: [xField, yField], tuples: [[p.xVal, p.yVal]] };
  };
}
