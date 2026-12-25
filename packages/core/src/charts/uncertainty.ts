/**
 * Uncertainty around plotted values (`encoding.yMin` / `yMax`): a shaded band
 * behind lines and areas, error bars on bars and points.
 *
 * Both read the model's own scales and mark positions, so they follow grouping,
 * orientation and highlighting. While a morph is drawing they glide with the
 * marks; during an entrance error bars appear once the marks have mostly arrived.
 */

import type { Surface } from '../render/surface';
import type { CartesianModel, ResolvedSeries } from '../runtime/cartesian';
import type { CurveType } from '../spec/types';
import { resolveCurve } from '../runtime/cartesian';
import { columnsOf, rowAt, seriesPixels } from '../runtime/columns';
import { withAlpha } from '../color';
import { blendByKey, chromeEntrance, chromeMorph, revealAt, stashChrome, visibleItems } from '../render/chromeMotion';
import { area, type AreaPoint } from '../shape';
import { accessor, toNumber } from '../util/data';
import { bothEdgeSamples } from './area';
import { drawEmphasized, emphasizeSeries, rowAlpha, type SeriesEmphasis } from './emphasis';
import type { CartesianGeometry } from './geometry';
import { plotBudget } from './line';
import { lerp, mixColor } from './morphFrame';

const BANDS = 'uncertainty:bands';
const BARS = 'uncertainty:bars';
const BAND_OPACITY = 0.18;
const BAR_WIDTH = 1.5;

interface Band extends Pick<SeriesEmphasis, 'alpha' | 'spans'> {
  key: string;
  color: string;
  points: AreaPoint[];
}

/** One error bar, in category/value-axis pixels. */
interface ErrorBar {
  key: string;
  color: string;
  alpha: number;
  at: number;
  lo: number;
  hi: number;
  /** Half the length of its end caps. */
  cap: number;
}

/** Bands by model: every frame of an entrance or hover asks for the same ones. */
const BAND_CACHE = new WeakMap<CartesianModel, Band[]>();

/** Whether this chart shades its uncertainty (stacks have no single value to be uncertain about). */
function hasUncertainty(model: CartesianModel): boolean {
  const { yMin, yMax } = model.spec.encoding;
  return !!(yMin?.field || yMax?.field) && !model.stacked && !model.ranged;
}

function bandPoints(model: CartesianModel, series: ResolvedSeries): AreaPoint[] {
  const pixels = seriesPixels(model, series);
  const { y, lo, hi } = columnsOf(model, series);
  const y0 = new Float64Array(pixels.count);
  const y1 = new Float64Array(pixels.count);
  for (let k = 0; k < pixels.count; k++) {
    const row = rowAt(pixels, k);
    // A one-sided bound shades between it and the value.
    y0[k] = model.y.scale.map((lo ?? y)[row]);
    y1[k] = model.y.scale.map((hi ?? y)[row]);
    if (Number.isNaN(y0[k])) y1[k] = NaN;
  }
  const kept = bothEdgeSamples({ pixels, y0, y1 }, plotBudget(model));
  const at = (k: number): AreaPoint => ({ x: pixels.x[k], y0: y0[k], y1: y1[k] });
  return kept ? kept.map(at) : Array.from({ length: pixels.count }, (_, k) => at(k));
}

function bandsOf(model: CartesianModel): Band[] {
  if (!hasUncertainty(model) || (model.spec.type !== 'line' && model.spec.type !== 'area')) return [];
  let bands = BAND_CACHE.get(model);
  if (!bands) {
    bands = model.series.map((series) => ({
      key: series.key,
      color: series.color,
      ...emphasizeSeries(model.emphasis, series, seriesPixels(model, series)),
      points: bandPoints(model, series),
    }));
    BAND_CACHE.set(model, bands);
  }
  return bands;
}

function paintBands(ctx: CanvasRenderingContext2D, model: CartesianModel, bands: readonly Band[], strength = 1): void {
  if (bands.length === 0) return;
  const { plot } = model;
  const shape = area({ curve: resolveCurve((model.spec as { curve?: CurveType }).curve) });
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  for (const band of bands) {
    drawEmphasized(ctx, plot, band, (alpha) => {
      ctx.beginPath();
      shape(band.points, ctx);
      ctx.fillStyle = withAlpha(band.color, BAND_OPACITY * alpha * strength);
      ctx.fill();
    });
  }
  ctx.restore();
}

/** Shade each series' uncertainty. Call before its line or area, which paints on top. */
export function drawUncertaintyBands(surface: Surface, model: CartesianModel): void {
  const bands = bandsOf(model);
  const morph = chromeMorph<Band[]>(surface, BANDS);
  const drawn = morph
    ? visibleItems(
        blendByKey(morph.from, bands, morph.t, (a, b) => ({
          ...b,
          color: mixColor(a.color, b.color, morph.t),
          points: a.points.length === b.points.length
            ? b.points.map((p, i) => ({
                x: lerp(a.points[i].x, p.x, morph.t),
                y0: lerp(a.points[i].y0, p.y0, morph.t),
                y1: lerp(a.points[i].y1, p.y1, morph.t),
              }))
            : b.points,
        })),
      )
    : bands;
  stashChrome(surface, BANDS, drawn);
  paintBands(surface.marks.ctx, model, drawn);
}

function errorBarsOf(model: CartesianModel, geometry: CartesianGeometry | undefined): ErrorBar[] {
  if (!geometry || !hasUncertainty(model)) return [];
  const out: ErrorBar[] = [];
  const add = (key: string, color: string, alpha: number, at: number, y: number, lo: number, hi: number, cap: number): void => {
    const from = model.y.scale.map(Number.isNaN(lo) ? y : lo);
    const to = model.y.scale.map(Number.isNaN(hi) ? y : hi);
    if (Number.isFinite(from) && Number.isFinite(to) && from !== to) out.push({ key, color, alpha, at, lo: from, hi: to, cap });
  };
  if (geometry.kind === 'bar') {
    for (const mark of geometry.marks) {
      if (!mark.source) continue;
      const { series, row } = mark.source;
      const { y, lo, hi } = columnsOf(model, series);
      const cap = Math.min(6, mark.catThick / 4);
      add(mark.key, model.tokens.color.text, mark.alpha, mark.catStart + mark.catThick / 2, y[row], lo?.[row] ?? NaN, hi?.[row] ?? NaN, cap);
    }
  } else if (geometry.kind === 'scatter') {
    const { y, yMin, yMax } = model.spec.encoding;
    const read = (field: string | undefined) => (field ? accessor(field) : () => undefined);
    const [readY, readLo, readHi] = [read(y.field), read(yMin?.field), read(yMax?.field)];
    geometry.points.forEach((point, i) => {
      if (!point.row) return;
      add(`${point.seriesKey}\u0001${i}`, point.color, rowAlpha(model.emphasis, point.row), point.x,
        toNumber(readY(point.row)), toNumber(readLo(point.row)), toNumber(readHi(point.row)), 4);
    });
  }
  return out;
}

function paintErrorBars(ctx: CanvasRenderingContext2D, model: CartesianModel, bars: readonly ErrorBar[], alpha: number): void {
  if (bars.length === 0 || !(alpha > 0)) return;
  const { plot } = model;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();
  ctx.lineWidth = BAR_WIDTH;
  const segment = (cat0: number, val0: number, cat1: number, val1: number): void => {
    const a = model.project(cat0, val0);
    const b = model.project(cat1, val1);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  };
  for (const bar of bars) {
    ctx.globalAlpha = 0.85 * bar.alpha * alpha;
    ctx.strokeStyle = bar.color;
    ctx.beginPath();
    segment(bar.at, bar.lo, bar.at, bar.hi);
    segment(bar.at - bar.cap, bar.lo, bar.at + bar.cap, bar.lo);
    segment(bar.at - bar.cap, bar.hi, bar.at + bar.cap, bar.hi);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw error bars over the bars or points they belong to. Call after the marks. */
export function drawErrorBars(surface: Surface, model: CartesianModel): void {
  const bars = errorBarsOf(model, model.geometry);
  const morph = chromeMorph<ErrorBar[]>(surface, BARS);
  if (morph) {
    const drawn = visibleItems(
      blendByKey(morph.from, bars, morph.t, (a, b) => ({
        ...b,
        color: mixColor(a.color, b.color, morph.t),
        at: lerp(a.at, b.at, morph.t),
        lo: lerp(a.lo, b.lo, morph.t),
        hi: lerp(a.hi, b.hi, morph.t),
        cap: lerp(a.cap, b.cap, morph.t),
      })),
    );
    stashChrome(surface, BARS, drawn);
    return paintErrorBars(surface.marks.ctx, model, drawn, 1);
  }
  const entrance = chromeEntrance(surface);
  const reveal = entrance == null ? 1 : revealAt(entrance, 0.6, 1);
  stashChrome(surface, BARS, reveal < 1 ? bars.map((bar) => ({ ...bar, alpha: bar.alpha * reveal })) : bars);
  paintErrorBars(surface.marks.ctx, model, bars, reveal);
}

/** Repaint the uncertainty of focused marks: bands go under `paintMarks`, error bars over it. */
export function paintFocusedUncertainty(
  ctx: CanvasRenderingContext2D,
  model: CartesianModel,
  geometry: CartesianGeometry,
  alpha: number,
  paintMarks: () => void,
): void {
  const focused = geometry.kind === 'line' ? geometry.series : geometry.kind === 'area' ? geometry.bands : [];
  const keys = new Set(focused.map(({ series }) => series.key));
  paintBands(ctx, model, bandsOf(model).filter((band) => keys.has(band.key)), alpha);
  paintMarks();
  paintErrorBars(ctx, model, errorBarsOf(model, geometry), alpha);
}
