/**
 * Histogram renderer.
 *
 * A custom renderer (it owns its layout): it resolves a {@link HistogramModel},
 * paints the shared axis chrome via the existing `drawAxesUnderlay` /
 * `drawOverlay`, then draws gapless frequency bars across the continuous x-axis —
 * solid for one series or a stack, translucent for series that share the bins.
 */

import type { Surface } from '../render/surface';
import type { Rect, Size } from '../types';
import type { ChartSpec, HistogramSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { InteractionModel, TooltipRow } from '../interaction/types';
import type { BrushTarget } from '../interaction/gestures';
import type { SelectionValue } from '../spec/selection';
import { FOCUS_VEIL, hoverFocusEnabled, paintCutoutVeil } from '../interaction/veil';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { buildHistogramModel, type HistogramModel, type HistogramSeries } from '../runtime/histogram';
import type { RenderContext } from './index';
import { drawAnnotationLabels, drawAnnotations } from './annotations';
import { formatMeasure, formatNumber, formatValue, word } from '../format';
import { columnFormat } from '../util/columnFormat';
import { lerp, lerpRect, mixColor, morphInput, morphKeyed, stashMorphFrame, type MorphPlan } from './morphFrame';

/** Fill strength of overlaid series: light enough to read one distribution through another. */
const OVERLAY_ALPHA = 0.5;
/** Thickness of the solid cap that keeps each overlaid bar's height readable. */
const CAP = 2;

/** A bin's bar as drawn, keyed by series and bin index so an update can carry it to its new extent. */
interface HistogramBar {
  key: string;
  /** Pixel rect; empty bins keep a zero-height rect on the baseline. */
  rect: Rect;
  color: string;
  /** Fill opacity: overlaid series are translucent, and bars outside a highlight or mid-morph fade. */
  alpha: number;
  /** Whether the bar's top corners are rounded (inner stack segments are square). */
  rounded: boolean;
  /** Overlaid bars carry a cap at this opacity. */
  cap: number;
  /** The highlighted share of a bar, painted over its dimmed whole; not a mark of its own. */
  part?: boolean;
  dimmed?: boolean;
}

function histogramBars(model: HistogramModel, dim: number): HistogramBar[] {
  const { bins, series, overlaid } = model;
  const single = model.spec.encoding.series === undefined;
  const fill = overlaid ? OVERLAY_ALPHA : 1;
  const topmost = bins.map(() => -1);
  series.forEach((s, index) => s.top.forEach((top, i) => { if (top > s.base[i]) topmost[i] = index; }));
  const columns = bins.map((bin) => {
    const left = model.xPixel(bin.start);
    const span = model.xPixel(bin.end) - left;
    // A 1px separator keeps adjacent bars legible once they are wide enough.
    const gap = span > 4 ? 1 : 0;
    return { x: left + gap / 2, width: Math.max(0, span - gap) };
  });
  const between = (i: number, from: number, to: number): Rect => {
    const y = model.yPixel(to);
    return { ...columns[i], y, height: model.yPixel(from) - y };
  };
  return series.flatMap((s, index) => bins.flatMap((_, i): HistogramBar[] => {
    const key = single ? String(i) : `${s.key}\u0001${i}`;
    const rounded = overlaid || topmost[i] === index;
    const whole = between(i, s.base[i], s.top[i]);
    const bar: HistogramBar = { key, rect: whole, color: s.color, alpha: fill, rounded, cap: overlaid ? 1 : 0 };
    if (!s.lit || s.lit[i] === s.top[i]) return [bar];
    const rest = { ...bar, alpha: fill * dim, cap: bar.cap * dim, dimmed: true };
    if (s.lit[i] === s.base[i]) return [rest];
    return [rest, { ...bar, key: `${key}\u0001lit`, rect: between(i, s.base[i], s.lit[i]), rounded: false, part: true }];
  }));
}

/** `bar` grown to fraction `k` of its height, out of its base. */
function grownBar(bar: HistogramBar, k: number, fade: number): HistogramBar {
  const { rect } = bar;
  return {
    ...bar,
    rect: { ...rect, y: rect.y + rect.height * (1 - k), height: rect.height * k },
    alpha: bar.alpha * fade,
    cap: bar.cap * fade,
  };
}

const HISTOGRAM_MORPH: MorphPlan<HistogramBar> = {
  lerp: (a, b, t) => ({
    ...b,
    rect: lerpRect(a.rect, b.rect, t),
    color: mixColor(a.color, b.color, t),
    alpha: lerp(a.alpha, b.alpha, t),
    cap: lerp(a.cap, b.cap, t),
  }),
  enter: (b, t) => grownBar(b, t, t),
  exit: (a, t) => grownBar(a, 1 - t, 1 - t),
};

/** Paint the per-bin frequency bars, edge-to-edge on the continuous x-axis. */
function drawBars(surface: Surface, model: HistogramModel, bars: readonly HistogramBar[]): void {
  if (bars.length === 0) return;
  const ctx = surface.marks.ctx;
  const { plot } = model;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();

  const drawn = bars.filter(({ rect }) => rect.width > 0 && rect.height > 0);
  const radiusOf = ({ rect, rounded }: HistogramBar): number =>
    rounded ? Math.min(model.cornerRadius, rect.width / 2, rect.height / 2) : 0;
  for (const bar of drawn) {
    const { rect: { x, y: top, width, height }, color, alpha, cap } = bar;
    if (!bar.part) {
      const edge = cap > 0 && !pen ? { color, opacity: cap, width: CAP } : undefined;
      surface.evidence?.mark('bar', x, top, width, height, color, alpha, plot, 1, undefined, bar.dimmed, edge);
    }
    if (alpha !== 1) ctx.globalAlpha = alpha;
    if (pen) {
      pen.rect(x, top, width, height, { stroke: color, fill: color });
    } else {
      const r = radiusOf(bar);
      ctx.beginPath();
      roundedRect(ctx, x, top, width, height, [r, r, 0, 0]);
      ctx.fillStyle = color;
      ctx.fill();
    }
    if (alpha !== 1) ctx.globalAlpha = 1;
  }
  // Caps go over every fill, so no series' heights are tinted by the ones drawn after it.
  if (model.overlaid && !pen) {
    for (const bar of drawn) {
      const { rect: { x, y: top, width, height } } = bar;
      const inset = radiusOf(bar) / 2;
      ctx.globalAlpha = Math.min(1, bar.cap);
      ctx.fillStyle = bar.color;
      ctx.fillRect(x + inset, top, width - inset * 2, Math.min(CAP, height));
    }
  }

  ctx.restore();
}

function buildHistogramInteraction(model: HistogramModel, tokens: ThemeTokens): InteractionModel | null {
  const { spec, plot, measure } = model;
  // One target per bin: the full width of its bars, up to the tallest.
  const columns = model.bins.map((bin, i) => {
    const x = model.xPixel(bin.start);
    const y = model.yPixel(bin.value);
    return { i, bin, x, y, width: model.xPixel(bin.end) - x, height: model.yBaseline - y };
  }).filter((column) => column.width > 0 && column.height > 0);
  if (columns.length === 0) return null;
  const at = (px: number, py: number) => columns.find((c) => px >= c.x && px <= c.x + c.width && py >= c.y && py <= model.yBaseline);

  const { x: xDef } = spec.encoding;
  const xFormat = columnFormat(spec.data ?? [], xDef.field, xDef.format);
  const single = spec.encoding.series === undefined;
  const heightOf = (s: HistogramSeries, i: number): string =>
    formatMeasure(s.top[i] - s.base[i], measure.format === '.0%' ? '.1%' : measure.format);
  const rowsFor = (i: number, count: number): TooltipRow[] => [
    ...model.series
      .filter((s) => single || s.counts[i] > 0 || s.top[i] > s.base[i])
      .map((s) => ({ swatch: s.color, label: single ? measure.label : s.label, value: heightOf(s, i) })),
    { label: xDef.title ?? xDef.field, value: word('{n} rows', { n: formatNumber(count, ',') }), muted: true },
  ];
  const veil = spec.background ?? tokens.color.background;
  const focusOn = hoverFocusEnabled(spec);
  const focus = (ctx: CanvasRenderingContext2D, column: Rect, strength: number): void => {
    if (focusOn) paintCutoutVeil(ctx, plot, veil, FOCUS_VEIL * strength, (c) => c.rect(column.x, column.y, column.width, column.height));
  };

  return {
    region: plot,
    hitTest: (px, py) => {
      const column = at(px, py);
      if (!column) return null;
      const { bin, i } = column;
      return {
        key: `${i}`,
        anchorX: column.x + column.width / 2,
        anchorY: column.y,
        content: { title: `${formatValue(bin.start, xFormat)} – ${formatValue(bin.end, xFormat)}`, rows: rowsFor(i, bin.count) },
        paint: (ctx, state) => focus(ctx, column, state.focus),
        draw: (ctx) => focus(ctx, column, 1),
      };
    },
    pick: (px, py) => {
      const column = at(px, py);
      return column ? binRange(model, column.i, column.i) : null;
    },
    brush: () => binBrush(model),
  };
}

/** The values two bins and those between them hold. */
function binRange({ spec, bins }: HistogramModel, first: number, last: number): SelectionValue {
  // A shared edge belongs to the bin above it; only the last bin keeps its own.
  const open = last < bins.length - 1;
  return { kind: 'range', field: spec.encoding.x.field, min: bins[first].start, max: bins[last].end, ...(open ? { maxExclusive: true } : {}) };
}

/** A brush over the bins. It settles on whole ones, so it never selects part of a bar. */
function binBrush(model: HistogramModel): BrushTarget {
  const { spec, plot, bins, xPixel } = model;
  const edges = [bins[0].start, ...bins.map((bin) => bin.end)].map(xPixel);
  const nearest = (px: number): number =>
    edges.reduce((best, edge, i) => (Math.abs(edge - px) < Math.abs(edges[best] - px) ? i : best), 0);
  return {
    region: plot,
    axis: 'x',
    select: ([from, to]) => {
      const [first, last] = [nearest(from), nearest(to) - 1];
      return last >= first ? binRange(model, first, last) : null;
    },
    spanOf: (value) => {
      if (value?.kind !== 'range' || value.field !== spec.encoding.x.field) return null;
      return [value.min == null ? edges[0] : xPixel(Number(value.min)), value.max == null ? edges[edges.length - 1] : xPixel(Number(value.max))];
    },
  };
}

export function drawHistogram(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('aggregate');
  const model = buildHistogramModel(spec as HistogramSpec, tokens, size, context);
  surface.evidence?.data(model.bins.reduce((n, bin) => n + bin.count, 0), 'aggregate');
  if (model.layout?.requested) {
    surface.evidence?.binning({ requested: model.layout.requested, drawn: model.layout.count, step: model.layout.step });
  }
  // Update morph: each bin's bar travels from the one on screen at its index
  // (over the final axes); new bins grow out of the baseline, surplus ones sink.
  const bars = histogramBars(model, context?.emphasis?.dim ?? 1);
  const morph = morphInput<HistogramBar[]>(context);
  const moved = morph ? morphKeyed(morph.from, bars, morph.t, HISTOGRAM_MORPH) : null;
  const frame = moved ? [...moved.exits, ...moved.items] : bars;
  stashMorphFrame(surface, 'histogram', frame);
  drawAxesUnderlay(surface, model.base);
  drawBars(surface, model, frame);
  drawAnnotations(surface, model.base);
  drawOverlay(surface, model.base);
  drawAnnotationLabels(surface, model.base);
  return buildHistogramInteraction(model, tokens) ?? undefined;
}
