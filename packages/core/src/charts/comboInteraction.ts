/**
 * Hover and selection for combo charts.
 *
 * All layers share the x axis, so the pointer resolves to one x position for the
 * whole chart — never one per layer, which would mix categories where several
 * bars sit side by side — and the tooltip lists what every layer plots there.
 * Bars at that position stay vivid while the rest of the plot recedes; lines,
 * areas and points mark their value with a dot.
 */

import type { CartesianModel, ResolvedSeries } from '../runtime/cartesian';
import type { ComboLayerModel, ComboModel } from '../runtime/combo';
import type { Hover, HoverPaintState, InteractionModel, TooltipRow } from '../interaction/types';
import type { SelectionValue } from '../spec/selection';
import { cartesianBrush } from '../interaction/brush';
import { FOCUS_VEIL, focusSubset, focusVeilColor, hoverFocusEnabled, paintFocusedGeometry, paintFocusVeil } from '../interaction/focus';
import { columnsOf, firstAtOrPast, rowAt, seriesPixels, type SeriesPixels } from '../runtime/columns';
import { withAlpha } from '../color';
import { formatMeasure, formatValue } from '../format';
import { accessor, toKey } from '../util/data';
import { lerp } from '../util/math';
import { barMarkRect } from './bar';

/** One series of one layer, with its rows placed on the shared x axis. */
interface Entry {
  layer: ComboLayerModel;
  series: ResolvedSeries;
  label: string;
  values: Float64Array;
  pixels: SeriesPixels;
}

/** The x position under the pointer. */
interface Stop {
  key: string;
  value: unknown;
  px: number;
}

interface Dot {
  key: string;
  py: number;
  color: string;
}

/** What a hover last painted, so the next one can glide from it. */
interface Frame {
  stop: Stop;
  px: number;
  dots: Map<string, number>;
}

const FRAMES = new WeakMap<Hover, Frame>();

function entriesOf(model: ComboModel): Entry[] {
  return model.layers.flatMap((layer) => {
    // Grouped bars are drawn off-center; their rows still belong to the category's center.
    const centered: CartesianModel = { ...layer.model, x: model.x };
    const split = layer.model.seriesField !== undefined;
    return layer.model.series.map((series): Entry => ({
      layer,
      series,
      label: split ? series.label : layer.name,
      values: columnsOf(layer.model, series).y,
      pixels: seriesPixels(centered, series),
    }));
  });
}

function nearestStop(entries: readonly Entry[], readX: (row: ResolvedSeries['rows'][number]) => unknown, px: number): Stop | null {
  let best: { entry: Entry; k: number; distance: number } | undefined;
  for (const entry of entries) {
    const at = firstAtOrPast(entry.pixels, px);
    for (let k = Math.max(0, at - 1); k <= at && k < entry.pixels.count; k++) {
      const distance = Math.abs(entry.pixels.x[k] - px);
      if (!best || distance < best.distance) best = { entry, k, distance };
    }
  }
  if (!best) return null;
  const { entry, k } = best;
  const value = readX(entry.series.rows[rowAt(entry.pixels, k)]);
  return { key: toKey(value), value, px: entry.pixels.x[k] };
}

/** What a series plots at a stop; the last of repeated rows wins, as it paints on top. */
function valueAt({ pixels, values }: Entry, stop: Stop): number | undefined {
  let found: number | undefined;
  for (let k = firstAtOrPast(pixels, stop.px); k < pixels.count && pixels.x[k] === stop.px; k++) {
    const value = values[rowAt(pixels, k)];
    if (!Number.isNaN(value)) found = value;
  }
  return found;
}

export function comboInteraction(model: ComboModel): InteractionModel | null {
  const { plot, tokens, spec, x } = model;
  const readX = accessor(x.field);
  // Most frames of an animating or resizing chart are never hovered.
  let cached: Entry[] | undefined;
  const entries = (): Entry[] => (cached ??= entriesOf(model));
  const drawable = (spec.data ?? []).some((row) => x.pixel(readX(row)) !== undefined);
  if (!drawable) return null;

  const bars = model.layers.filter((layer) => layer.mark === 'bar');
  const focusOn = bars.length > 0 && hoverFocusEnabled(spec);
  const stopAt = (px: number, py: number): Stop | null => {
    const inside = px >= plot.x - 6 && px <= plot.x + plot.width + 6 && py >= plot.y - 6 && py <= plot.y + plot.height + 6;
    return inside ? nearestStop(entries(), readX, px) : null;
  };

  /** Recede the plot around the hovered bars, cross-fading from the ones hovered before. */
  const paintBars = (ctx: CanvasRenderingContext2D, stop: Stop, previous: Stop | undefined, state: HoverPaintState): void => {
    const paint = (at: Stop, alpha: number): void => {
      for (const { model: layer } of bars) {
        const subset = focusSubset(layer.geometry, { category: at.key });
        if (subset) paintFocusedGeometry(ctx, layer, subset, alpha);
      }
    };
    paintFocusVeil(ctx, plot, focusVeilColor(bars[0].model), FOCUS_VEIL * state.focus);
    const crossing = previous !== undefined && previous.key !== stop.key && state.glide < 1;
    if (crossing) paint(previous, 1 - state.glide);
    paint(stop, crossing ? state.glide : 1);
  };

  const paint = (ctx: CanvasRenderingContext2D, hover: Hover, stop: Stop, dots: readonly Dot[], state: HoverPaintState): void => {
    const previous = state.from ? FRAMES.get(state.from) : undefined;
    const px = previous ? lerp(previous.px, stop.px, state.glide) : stop.px;
    const frame: Frame = { stop, px, dots: new Map() };
    FRAMES.set(hover, frame);
    if (focusOn) paintBars(ctx, stop, previous?.stop, state);
    ctx.save();
    ctx.globalAlpha = state.focus;
    if (bars.length === 0) {
      ctx.strokeStyle = withAlpha(tokens.color.text, 0.28);
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(px) + 0.5, plot.y);
      ctx.lineTo(Math.round(px) + 0.5, plot.y + plot.height);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (!focusOn) {
      ctx.fillStyle = withAlpha(tokens.color.text, 0.06);
      ctx.fillRect(px - x.bandwidth / 2, plot.y, x.bandwidth, plot.height);
    }
    for (const dot of dots) {
      const from = previous?.dots.get(dot.key);
      const py = from === undefined ? dot.py : lerp(from, dot.py, state.glide);
      frame.dots.set(dot.key, py);
      for (const [radius, color] of [[5, tokens.color.background], [3.5, dot.color]] as const) {
        ctx.beginPath();
        ctx.fillStyle = color;
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  };

  return {
    region: plot,
    hitTest: (px, py) => {
      const stop = stopAt(px, py);
      if (!stop) return null;
      const rows: TooltipRow[] = [];
      const dots: Dot[] = [];
      entries().forEach((entry, i) => {
        const value = valueAt(entry, stop);
        if (value === undefined) return;
        const { layer, series } = entry;
        rows.push({ swatch: series.color, label: entry.label, value: formatMeasure(value, layer.model.spec.encoding.y.format) });
        // A stacked band's edge isn't at its own value, so it has no dot to show.
        const y = layer.model.y.pixel(value);
        if (layer.mark !== 'bar' && !layer.model.stacked && Number.isFinite(y)) dots.push({ key: String(i), py: y, color: series.color });
      });
      if (rows.length === 0) return null;
      const nearest = dots.reduce<Dot | undefined>((best, dot) => (!best || Math.abs(dot.py - py) < Math.abs(best.py - py) ? dot : best), undefined);
      const hover: Hover = {
        key: stop.key,
        anchorX: stop.px,
        anchorY: bars.length === 0 && nearest ? nearest.py : py,
        content: { title: formatValue(stop.value, spec.encoding.x.format), rows },
        paint: (ctx, state) => paint(ctx, hover, stop, dots, state),
      };
      hover.draw = (ctx) => paint(ctx, hover, stop, dots, { focus: 1, glide: 1 });
      return hover;
    },
    // Every layer shares the x axis, which is the only one a brush can run along here.
    brush: ({ type }) => cartesianBrush(model.layers[0].model, { type }),
    pick: (px, py) => {
      const stop = stopAt(px, py);
      return stop && (pickSegment(bars, stop, px, py) ?? { kind: 'point', fields: [x.field], tuples: [[stop.value]] });
    },
  };
}

/** The category and series of the split bar under the pointer, or null when there is none. */
function pickSegment(bars: readonly ComboLayerModel[], stop: Stop, px: number, py: number): SelectionValue | null {
  for (const { model } of bars) {
    const { geometry, seriesField } = model;
    if (geometry?.kind !== 'bar' || seriesField === undefined) continue;
    const mark = geometry.marks.find((candidate) => {
      const rect = candidate.category === stop.key ? barMarkRect(geometry, candidate) : null;
      return rect && px >= rect.x && px <= rect.x + rect.width && py >= rect.y && py <= rect.y + rect.height;
    });
    const series = mark && model.series.find((s) => s.key === mark.seriesKey);
    if (series) return { kind: 'point', fields: [model.x.field, seriesField], tuples: [[stop.value, series.value]] };
  }
  return null;
}
