/**
 * Value labels on bars, lines, areas and points (`spec.labels`).
 *
 * Labels are placed from the marks as drawn, so they follow orientation, stacking
 * and decimation. Each one has to earn its space: a label that would cover another
 * one or not fit its bar is left out and counted in the render report. They live
 * in the text overlay like every other label, glide with their marks during an
 * update, and arrive last on entrance.
 */

import type { Surface } from '../render/surface';
import type { CartesianModel, ResolvedSeries } from '../runtime/cartesian';
import { columnsExtent, columnsOf, stackKeyReader } from '../runtime/columns';
import type { DataLabels } from '../spec/types';
import type { Datum, Rect, RGBA } from '../types';
import { parseColor } from '../color';
import { figurePrinter, formatNumber, formatValue, largestOf } from '../format';
import { fontString, measureText } from '../render/text';
import { blendByKey, CHROME_VISIBLE, chromeEntrance, chromeMorph, revealAt, stashChrome, visibleItems } from '../render/chromeMotion';
import { columnFormat } from '../util/columnFormat';
import { accessor, toNumber } from '../util/data';
import { barMarkRect, layoutBars, type BarGeometry } from './bar';
import { addOverlayText } from './chrome';
import { layoutArea, type AreaGeometry } from './area';
import { layoutLine, type LineGeometry } from './line';
import { layoutScatter, type ScatterGeometry } from './scatter';
import type { CartesianGeometry } from './geometry';
import { spreadCenters } from './labelLayout';
import { compositeOver, contrastTarget, inkOn, knownBackdrop, toneForContrast } from './legibility';
import { lerp, lerpValue, mixColor } from './morphFrame';

/** Stash name of the labels (an entrance fades them in place; see chromeMotion's fadeChrome). */
export const DATA_LABELS = 'data-labels';

const GAP = 4;
const TEXT_CONTRAST_MIN = 4.5;
/** Beyond this many marks no label could stay readable, so none are measured. */
const MAX_CANDIDATES = 2000;
/** Width (px) below which a shortened name stops being recognizable. */
const MIN_NAME_WIDTH = 24;

interface LabelText {
  text: string;
  /** The number behind the text, so an update can count to the new one. */
  number?: { value: number; print: (value: number) => string };
}

/** A placed label, centred on (`cx`, `cy`). */
interface PlacedLabel extends LabelText {
  key: string;
  color: string;
  cx: number;
  cy: number;
  alpha: number;
  /** The room it has, when that is less than its text needs. */
  maxWidth?: number;
}

interface Placement {
  labels: PlacedLabel[];
  omitted: number;
}

const NONE: Placement = { labels: [], omitted: 0 };

/** What a chart's labels need to know about it before it has a layout. */
type Labelled = Pick<CartesianModel, 'spec' | 'tokens' | 'series' | 'stacked' | 'normalized' | 'orientation'> & {
  x: Pick<CartesianModel['x'], 'field' | 'kind'>;
  y: Pick<CartesianModel['y'], 'field'>;
};

/** The resolved `labels` option, or null when the chart has none. */
export function labelOptions(spec: CartesianModel['spec']): DataLabels | null {
  if (spec.type === 'box' || spec.type === 'violin') return null;
  const { labels } = spec;
  if (labels === false || (labels == null && !spec.encoding.label?.field)) return null;
  const options = typeof labels === 'object' ? labels : {};
  return options.show === false ? null : options;
}

/** Whether lines are named at their ends, which makes a legend redundant. */
export function labelsNameSeries(spec: CartesianModel['spec']): boolean {
  if (spec.type !== 'line' && spec.type !== 'area') return false;
  const options = labelOptions(spec);
  return !!options && !spec.encoding.label?.field && options.points === 'last' && (options.content?.startsWith('series') ?? false);
}

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

type TextReader = (series: ResolvedSeries, row: number) => LabelText;

/** Total magnitude a share is measured against, per x when stacked and per series otherwise. */
function shareReader(chart: Labelled): (series: ResolvedSeries, row: number) => number {
  const model = chart as CartesianModel;
  const totals = new Map<unknown, number>();
  const keyOf = new Map<ResolvedSeries, (row: number) => unknown>();
  for (const series of chart.series) {
    const columns = columnsOf(model, series);
    const values = columns.raw ?? columns.y;
    const key = chart.stacked ? stackKeyReader(chart.x.field, series, columns) : () => series;
    keyOf.set(series, key);
    for (let row = 0; row < values.length; row++) {
      if (!Number.isNaN(values[row])) totals.set(key(row), (totals.get(key(row)) ?? 0) + Math.abs(values[row]));
    }
  }
  return (series, row) => {
    const columns = columnsOf(model, series);
    return (columns.raw ?? columns.y)[row] / (totals.get(keyOf.get(series)!(row)) || 1);
  };
}

/** Compact values (1.23M) keep labels short where the full number wouldn't fit. */
function textReader(chart: Labelled, options: DataLabels, compact: boolean): TextReader {
  const { spec } = chart;
  const model = chart as CartesianModel;
  const named = spec.encoding.label;
  if (named?.field) {
    const read = accessor(named.field);
    const format = columnFormat(spec.data ?? [], named.field, named.format);
    return (series, row) => {
      const value = read(series.rows[row]);
      return { text: value == null ? '' : formatValue(value, format) };
    };
  }
  const content = options.content ?? (chart.normalized ? 'percent' : 'value');
  if (content === 'series') return (series) => ({ text: series.label });
  const yFormat = spec.encoding.y.format;
  if (content === 'percent') {
    const format = options.format ?? (yFormat?.includes('%') ? yFormat : '.0%');
    const share = shareReader(chart);
    return (series, row) => numberText(share(series, row), (value) => formatValue(value, format));
  }
  const print = valuePrinter(options, yFormat, () => chart.series.flatMap((series) => {
    const { raw, y, y2 } = columnsOf(model, series);
    return [largestOf(raw ?? y), largestOf(y2 ?? [])];
  }), compact);
  return (series, row) => {
    const { raw, y, y2 } = columnsOf(model, series);
    const value = (raw ?? y)[row];
    const other = y2?.[row] ?? NaN;
    const text = Number.isNaN(other) ? print(value) : `${print(Math.min(value, other))}\u2013${print(Math.max(value, other))}`;
    if (content === 'series-value') return { text: `${series.label} ${text}` };
    return y2 ? { text } : numberText(value, print);
  };
}

function valuePrinter(options: DataLabels, yFormat: string | undefined, values: () => number[], compact = false): (value: number) => string {
  const format = options.format ?? yFormat;
  if (format) return (value) => formatValue(value, format);
  return compact ? (value) => formatNumber(value, 's') : figurePrinter(values());
}

function numberText(value: number, print: (value: number) => string): LabelText {
  return Number.isNaN(value) ? { text: '' } : { text: print(value), number: { value, print } };
}

/* ------------------------------------------------------------------ */
/* Placement                                                           */
/* ------------------------------------------------------------------ */

interface LabelFont {
  css: string;
  /** Line height: the vertical room one label takes. */
  height: number;
}

function labelFont(tokens: CartesianModel['tokens']): LabelFont {
  const size = tokens.font.size.tiny;
  return { css: fontString(size, tokens.font.family, tokens.font.weight.medium), height: Math.ceil(size * 1.2) };
}

/** Occupied areas, bucketed so testing one label doesn't visit every other. */
class Occupied {
  private readonly cells = new Map<number, Rect[]>();

  private each(box: Rect, visit: (key: number) => boolean | void): boolean {
    for (let cx = Math.floor(box.x / 32); cx <= Math.floor((box.x + box.width) / 32); cx++) {
      for (let cy = Math.floor(box.y / 32); cy <= Math.floor((box.y + box.height) / 32); cy++) {
        if (visit(cx * 4096 + cy)) return true;
      }
    }
    return false;
  }

  add(box: Rect): void {
    this.each(box, (key) => {
      const cell = this.cells.get(key);
      if (cell) cell.push(box);
      else this.cells.set(key, [box]);
    });
  }

  hits(box: Rect, except?: Rect): boolean {
    return this.each(box, (key) =>
      this.cells.get(key)?.some(
        (other) =>
          other !== except &&
          box.x < other.x + other.width &&
          other.x < box.x + box.width &&
          box.y < other.y + other.height &&
          other.y < box.y + box.height,
      ),
    );
  }
}

/** `cx` moved just enough for `width` centred on it to stay within the plot's sides. */
function nudged(cx: number, width: number, plot: Rect): number {
  return Math.min(plot.x + plot.width - width / 2, Math.max(plot.x + width / 2, cx));
}

const centred = (cx: number, cy: number, width: number, height: number): Rect => ({
  x: cx - width / 2,
  y: cy - height / 2,
  width,
  height,
});

function within(box: Rect, bounds: Rect, slack = 0.5): boolean {
  return (
    box.x >= bounds.x - slack &&
    box.y >= bounds.y - slack &&
    box.x + box.width <= bounds.x + bounds.width + slack &&
    box.y + box.height <= bounds.y + bounds.height + slack
  );
}

/** Ink for a label over a translucent mark: readable on the color that ends up on screen. */
function inkOver(model: CartesianModel, backdrop: RGBA | null, color: string, alpha: number): string {
  const fill = parseColor(color);
  return fill && backdrop ? inkOn(compositeOver(fill, alpha, backdrop), model.tokens) : model.tokens.color.text;
}

interface PlaceContext {
  model: CartesianModel;
  options: DataLabels;
  font: LabelFont;
  /** The chart's opaque background, when known. */
  backdrop: RGBA | null;
}

function placeBarLabels({ model, options, font, backdrop }: PlaceContext, geometry: BarGeometry): Placement {
  const marks = geometry.marks.filter((mark) => mark.source);
  if (marks.length > MAX_CANDIDATES) return { labels: [], omitted: marks.length };
  const { horizontal } = geometry;
  const textWidth = (text: string): number => measureText(text, font.css).width;

  // Columns share a row of labels: when full numbers would overlap, shorten all of them.
  let read = textReader(model, options, false);
  const step = Math.min(...marks.map((mark) => mark.catThick)) * (model.stacked ? 1 : 1.25);
  if (!horizontal && marks.some(({ source }) => textWidth(read(source!.series, source!.row).text) > step)) {
    read = textReader(model, options, true);
  }

  const labels: PlacedLabel[] = [];
  const occupied = new Occupied();
  let omitted = 0;
  const place = (key: string, text: LabelText, cx: number, cy: number, color: string, alpha: number): boolean => {
    const box = centred(cx, cy, textWidth(text.text) + 2, font.height - 2);
    if (occupied.hits(box)) return false;
    occupied.add(box);
    labels.push({ key, ...text, cx, cy, color, alpha });
    return true;
  };

  for (const mark of marks) {
    const rect = barMarkRect(geometry, mark);
    const text = read(mark.source!.series, mark.source!.row);
    if (!rect || !text.text) continue;
    const width = textWidth(text.text);
    const fitsInside = horizontal
      ? width + GAP * 2 <= rect.width && font.height <= rect.height + 2
      : font.height <= rect.height && width <= rect.width + 2;
    const middle = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const ink = (): string => inkOver(model, backdrop, mark.color, mark.alpha);

    // A bar between two values has no end to prefer, so its label goes inside when it can.
    if (model.stacked || options.placement === 'inside' || (mark.floating && options.placement !== 'outside' && fitsInside)) {
      if (!fitsInside || !place(mark.key, text, middle.x, middle.y, ink(), mark.alpha)) omitted++;
      continue;
    }
    // Past the value end, on the side the bar grew toward.
    const outward = Math.sign(mark.end - mark.base) || -1;
    const reach = (horizontal ? width : font.height) / 2 + GAP;
    // A column at the edge of the plot keeps a label wider than itself on the chart.
    const cx = horizontal ? mark.end + outward * reach : nudged(middle.x, width, model.plot);
    const cy = horizontal ? middle.y : mark.end + outward * (reach - 1);
    const outside = options.placement === 'outside' || within(centred(cx, cy, width, font.height), model.plot, horizontal ? 1 : font.height / 2);
    const inner = mark.end - outward * reach;
    const placed = outside
      ? place(mark.key, text, cx, cy, model.tokens.color.text, mark.alpha)
      : fitsInside && place(mark.key, text, horizontal ? inner : middle.x, horizontal ? middle.y : inner, ink(), mark.alpha);
    if (!placed) omitted++;
  }
  if (options.totals && model.stacked) omitted += placeTotals(model, options, geometry, font, place);
  return { labels, omitted };
}

/** Print each stack's sum past its positive end (or its negative one when it has no other). */
function placeTotals(
  model: CartesianModel,
  options: DataLabels,
  geometry: BarGeometry,
  font: LabelFont,
  place: (key: string, text: LabelText, cx: number, cy: number, color: string, alpha: number) => boolean,
): number {
  const { horizontal } = geometry;
  const stacks = new Map<string, { sum: number; end: number; outward: number; center: number }>();
  for (const mark of geometry.marks) {
    const { series, row } = mark.source!;
    const columns = columnsOf(model, series);
    const outward = Math.sign(mark.end - mark.base) || -1;
    const positive = mark.stack?.startsWith('pos') ?? true;
    const stack = stacks.get(mark.category);
    const value = (columns.raw ?? columns.y)[row];
    if (!stack) stacks.set(mark.category, { sum: value, end: mark.end, outward, center: mark.catStart + mark.catThick / 2 });
    else {
      stack.sum += value;
      if (positive || stack.outward === outward) Object.assign(stack, { end: mark.end, outward });
    }
  }
  const print = valuePrinter(options, model.spec.encoding.y.format, () => [...stacks.values()].map(({ sum }) => sum));
  let omitted = 0;
  for (const [category, { sum, end, outward, center }] of stacks) {
    const text = numberText(sum, print);
    const reach = (horizontal ? measureText(text.text, font.css).width : font.height) / 2 + GAP;
    const { x, y } = model.project(center, end + outward * reach);
    if (!place(`total\u0001${category}`, text, x, y, model.tokens.color.text, 1)) omitted++;
  }
  return omitted;
}

/** One series' vertices, with the value-axis pixel a label is anchored to. */
interface Trace {
  series: ResolvedSeries;
  alpha: number;
  points: Array<{ x: number; y: number; key?: string; row?: number }>;
}

/** Which vertices of a trace get a label. */
function pickVertices(points: Trace['points'], which: DataLabels['points'], stride: number): number[] {
  const last = points.length - 1;
  if (last < 0) return [];
  switch (which) {
    case 'last':
      return [last];
    case 'ends':
      return last === 0 ? [0] : [0, last];
    case 'extremes': {
      let hi = 0;
      let lo = 0;
      points.forEach((p, i) => {
        if (p.y < points[hi].y) hi = i;
        if (p.y > points[lo].y) lo = i;
      });
      return hi === lo ? [hi] : [hi, lo];
    }
    default:
      return points.map((_, i) => i).filter((i) => i % stride === 0);
  }
}

/**
 * Where a vertex's label can sit, best first: over a peak or under a valley, moved
 * aside as far as the line is steep so it isn't crossed by it.
 */
function besideLine(points: Trace['points'], i: number, width: number, height: number): Array<{ x: number; y: number }> {
  const p = points[i];
  const around = [points[i - 1], points[i + 1]].filter((q) => q !== undefined);
  const mean = around.reduce((sum, q) => sum + q.y, 0) / Math.max(1, around.length);
  const spot = (side: -1 | 1): { x: number; y: number } => {
    let x = p.x;
    for (const q of around) {
      const rise = (q.y - p.y) * side;
      if (rise > 0) x -= Math.sign(q.x - p.x) * Math.min(1, rise / Math.abs(q.x - p.x || 1)) * (width / 2 + 2);
    }
    return { x, y: p.y + side * (height / 2 + GAP) };
  };
  return around.length === 0 || p.y <= mean ? [spot(-1), spot(1)] : [spot(1), spot(-1)];
}

function placeTraceLabels({ model, options, font, backdrop }: PlaceContext, traces: Trace[], stacked: boolean): Placement {
  const { plot, tokens } = model;
  const read = textReader(model, options, false);
  const textWidth = (text: string): number => measureText(text, font.css).width;
  const toward = contrastTarget(backdrop, tokens);
  const inkOf = (series: ResolvedSeries): string =>
    model.series.length > 1 ? toneForContrast(series.color, toward, backdrop, TEXT_CONTRAST_MIN) : tokens.color.text;
  const atEnd = options.points === 'last' || options.points === 'ends';

  // Label evenly spaced points rather than whichever ones happen to win a gap.
  const longest = Math.max(0, ...traces.map(({ points }) => points.length));
  if (!atEnd && options.points !== 'extremes' && longest > MAX_CANDIDATES) {
    return { labels: [], omitted: traces.reduce((n, { points }) => n + points.length, 0) };
  }
  const sample = traces.flatMap(({ series, points }) => points.slice(0, 64).map((p) => read(series, p.row ?? 0).text));
  const widest = Math.max(0, ...sample.map(textWidth));
  const stride = Math.max(1, Math.ceil(((widest + GAP) * longest) / Math.max(1, plot.width)));

  const labels: PlacedLabel[] = [];
  const occupied = new Occupied();
  let omitted = 0;
  const ends: Array<PlacedLabel & { side: number }> = [];
  for (const { series, points, alpha } of traces) {
    for (const i of pickVertices(points, options.points, stride)) {
      const p = points[i];
      const text = read(series, p.row ?? 0);
      if (!text.text) continue;
      const width = textWidth(text.text);
      const key = `${series.key}\u0001${options.points === 'last' ? 'last' : (p.key ?? i)}`;
      const label = { key, ...text, color: inkOf(series), alpha };
      if (atEnd) {
        const side = i === points.length - 1 ? 1 : -1;
        const from = p.x + side * (GAP + 2);
        const room = side > 0 ? plot.x + plot.width - from : from - plot.x;
        // Too long a name is cut to the room there is; a sliver of one says nothing.
        if (room < Math.min(width, MIN_NAME_WIDTH)) {
          omitted++;
          continue;
        }
        const fits = Math.min(width, room);
        ends.push({ ...label, cx: from + (side * fits) / 2, cy: p.y, side, ...(fits < width ? { maxWidth: fits } : {}) });
        continue;
      }
      const spot = (stacked ? [{ x: p.x, y: p.y }] : besideLine(points, i, width, font.height))
        .map(({ x, y }) => centred(nudged(x, width, plot), y, width, font.height - 1))
        .find((box) => within(box, plot, 1) && !occupied.hits(box));
      if (!spot) {
        omitted++;
        continue;
      }
      occupied.add(spot);
      labels.push({ ...label, cx: spot.x + width / 2, cy: spot.y + spot.height / 2 });
    }
  }
  // End labels line up beside the plot, so spread them until none overlap.
  for (const side of [-1, 1]) {
    const column = ends.filter((label) => label.side === side);
    const room = Math.max(1, Math.floor(plot.height / font.height) + 1);
    omitted += Math.max(0, column.length - room);
    const shown = column.slice(0, room);
    const centers = spreadCenters(shown.map((label) => label.cy), font.height, plot.y, plot.y + plot.height);
    shown.forEach(({ side: _side, ...label }, i) => labels.push({ ...label, cy: centers[i] }));
  }
  return { labels, omitted };
}

function traceGeometry({ plot }: CartesianModel, geometry: LineGeometry | AreaGeometry): Trace[] {
  const inside = (x: number): boolean => x >= plot.x - 0.5 && x <= plot.x + plot.width + 0.5;
  if (geometry.kind === 'line') {
    return geometry.series.map(({ series, alpha, points }) => ({
      series,
      alpha,
      points: points.filter((p) => inside(p.x) && Number.isFinite(p.y)),
    }));
  }
  // A stacked band is labelled in its middle; the others at their edge.
  return geometry.bands.map(({ series, alpha, points }) => ({
    series,
    alpha,
    points: points
      .filter((p) => inside(p.x) && Number.isFinite(p.y1))
      .map((p) => ({ x: p.x, y: geometry.stacked ? (p.y0 + p.y1) / 2 : p.y1, key: p.key, row: p.row })),
  }));
}

/** Drop vertices where a stacked band is too thin to hold a line of text. */
function readableBands(geometry: AreaGeometry, traces: Trace[], height: number): Trace[] {
  return traces.map((trace, i) => {
    const thick = new Set(
      geometry.bands[i].points.filter((p) => Math.abs(p.y1 - p.y0) >= height + 2).map((p) => p.key),
    );
    return { ...trace, points: trace.points.filter((p) => thick.has(p.key)) };
  });
}

function placePointLabels({ model, options, font }: PlaceContext, geometry: ScatterGeometry): Placement {
  const { plot, tokens } = model;
  const named = model.spec.encoding.label;
  const field = named?.field ?? model.y.field ?? '';
  const readField = accessor(field);
  const print = valuePrinter(options, model.spec.encoding.y.format, () => geometry.points.map(({ row }) => (row ? toNumber(readField(row)) : NaN)));
  const namedFormat = named?.field ? columnFormat(model.spec.data ?? [], named.field, named.format) : undefined;
  const textOf = (row: Datum, seriesLabel: string): LabelText => {
    const value = readField(row);
    if (named?.field) return { text: value == null ? '' : formatValue(value, namedFormat) };
    if (options.content === 'series') return { text: seriesLabel };
    const number = numberText(toNumber(value), print);
    return options.content === 'series-value' ? { text: `${seriesLabel} ${number.text}` } : number;
  };
  const seriesLabels = new Map(model.series.map((series) => [series.key, series.label]));
  const points = geometry.points.filter((point) => point.row && point.x >= plot.x && point.x <= plot.x + plot.width);
  if (points.length > MAX_CANDIDATES) return { labels: [], omitted: points.length };

  const occupied = new Occupied();
  const circles = points.map((p) => centred(p.x, p.y, p.r * 2, p.r * 2));
  circles.forEach((circle) => occupied.add(circle));

  // Big bubbles first, then the points furthest from the crowd: they stand out and have room.
  const mean = (pick: (p: (typeof points)[number]) => number): number => points.reduce((sum, p) => sum + pick(p), 0) / Math.max(1, points.length);
  const [mx, my] = [mean((p) => p.x), mean((p) => p.y)];
  const priority = points.map((p) => (geometry.sized ? p.r : Math.hypot((p.x - mx) / plot.width, (p.y - my) / plot.height)));
  const order = points.map((_, i) => i).sort((a, b) => priority[b] - priority[a]);

  const labels: PlacedLabel[] = [];
  let omitted = 0;
  for (const i of order) {
    const p = points[i];
    const text = textOf(p.row!, seriesLabels.get(p.seriesKey) ?? '');
    if (!text.text) continue;
    const width = measureText(text.text, font.css).width;
    const dx = p.r + GAP + width / 2;
    const dy = p.r + 2 + font.height / 2;
    const spot = [[dx, 0], [-dx, 0], [0, -dy], [0, dy]]
      .map(([x, y]) => centred(p.x + x, p.y + y, width, font.height - 2))
      .find((box) => within(box, plot) && !occupied.hits(box, circles[i]));
    if (!spot) {
      omitted++;
      continue;
    }
    occupied.add(spot);
    labels.push({
      ...text,
      key: `${p.seriesKey}\u0001${named?.field ? text.text : i}`,
      color: tokens.color.text,
      cx: spot.x + width / 2,
      cy: spot.y + spot.height / 2,
      alpha: p.alpha,
    });
  }
  return { labels, omitted };
}

/** Placements by model: a morph asks for the same ones every frame. */
const PLACED = new WeakMap<CartesianModel, Placement>();

function placeLabels(surface: Surface, model: CartesianModel): Placement {
  const options = labelOptions(model.spec);
  if (!options) return NONE;
  const known = PLACED.get(model);
  if (known) return known;
  const font = labelFont(model.tokens);
  const context: PlaceContext = { model, options, font, backdrop: knownBackdrop(surface, model.tokens) };
  // An entrance draws labels before its marks have a finished layout.
  const geometry = model.geometry ?? layoutOf(model);
  let placed = NONE;
  if (geometry?.kind === 'bar') placed = placeBarLabels(context, geometry);
  else if (geometry?.kind === 'scatter') placed = placePointLabels(context, geometry);
  else if (geometry?.kind === 'line' || geometry?.kind === 'area') {
    const traces = traceGeometry(model, geometry);
    const inBands = geometry.kind === 'area' && geometry.stacked;
    const spots = inBands && !options.points ? readableBands(geometry, traces, font.height) : traces;
    placed = placeTraceLabels(context, spots, inBands);
  }
  PLACED.set(model, placed);
  return placed;
}

function layoutOf(model: CartesianModel): CartesianGeometry | null {
  switch (model.spec.type) {
    case 'bar':
      return layoutBars(model);
    case 'scatter':
      return layoutScatter(model);
    case 'line':
      return layoutLine(model);
    case 'area':
      return layoutArea(model);
    default:
      return null;
  }
}

/**
 * Print the chart's data labels in the overlay (or on the canvas when headless).
 * Returns the elements (none when headless) so an entrance can hold them back.
 */
export function drawDataLabels(surface: Surface, model: CartesianModel): HTMLElement[] {
  const { labels, omitted } = placeLabels(surface, model);
  surface.labels?.omit({ role: 'data-label', reason: 'space', required: false, count: omitted, path: '/labels' });
  const morph = chromeMorph<PlacedLabel[]>(surface, DATA_LABELS);
  const drawn = morph
    ? visibleItems(
        blendByKey(morph.from, labels, morph.t, (a, b) => ({
          ...b,
          ...(a.number && b.number ? numberText(lerpValue(a.number.value, b.number.value, morph.t), b.number.print) : {}),
          cx: lerp(a.cx, b.cx, morph.t),
          cy: lerp(a.cy, b.cy, morph.t),
          color: mixColor(a.color, b.color, morph.t),
        })),
      )
    : labels;
  const entrance = chromeEntrance(surface);
  const reveal = entrance == null ? 1 : revealAt(entrance, 0.78, 1);
  stashChrome(surface, DATA_LABELS, reveal < 1 ? drawn.map((label) => ({ ...label, alpha: label.alpha * reveal })) : drawn);

  const { tokens } = model;
  const elements: HTMLElement[] = [];
  for (const label of drawn) {
    const opacity = label.alpha * reveal;
    if (!(opacity > CHROME_VISIBLE)) continue;
    const el = addOverlayText(surface, tokens, {
      left: label.cx,
      top: label.cy,
      text: label.text,
      color: label.color,
      size: tokens.font.size.tiny,
      weight: tokens.font.weight.medium,
      maxWidth: label.maxWidth,
      transform: 'translate(-50%,-50%)',
      role: 'data-label',
      path: '/labels',
      ...(opacity < 1 ? { opacity } : {}),
    });
    if (el) elements.push(el);
  }
  return elements;
}

/* ------------------------------------------------------------------ */
/* Room                                                                */
/* ------------------------------------------------------------------ */

/** Plot edges the scales keep clear so labels past the outermost marks still fit. */
export interface LabelRoom {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Room the labels need inside the plot. `place` puts a value along the
 * value axis (0 at its start, 1 at its end) before the scale has its pixels.
 */
export function labelRoom(chart: Labelled, plot: Rect, place: (value: number) => number): LabelRoom {
  const room: LabelRoom = { top: 0, right: 0, bottom: 0, left: 0 };
  // A value the scale can't place (zero on a log axis) has no mark to make room for.
  const fractionOf = (value: number): number => {
    const fraction = place(value);
    return Number.isFinite(fraction) ? fraction : 0.5;
  };
  const options = labelOptions(chart.spec);
  if (!options) return room;
  const font = labelFont(chart.tokens);
  const model = chart as CartesianModel;
  const widthOf = (text: string): number => measureText(text, font.css).width;

  if (chart.spec.type === 'line' || chart.spec.type === 'area') {
    if (options.points !== 'last' && options.points !== 'ends') {
      const extent = chart.stacked ? null : columnsExtent(chart.series.map((series) => columnsOf(model, series).y));
      const need = font.height + GAP + 1;
      if (extent) {
        room.top = Math.max(0, need - (1 - fractionOf(extent[1])) * plot.height);
        room.bottom = Math.max(0, need - fractionOf(extent[0]) * plot.height);
      }
      return room;
    }
    const read = textReader(chart, options, false);
    for (const series of chart.series) {
      const { y } = columnsOf(model, series);
      const first = y.findIndex((value) => !Number.isNaN(value));
      let last = y.length - 1;
      while (last >= 0 && Number.isNaN(y[last])) last--;
      if (last < 0) continue;
      room.right = Math.max(room.right, widthOf(read(series, last).text) + GAP + 4);
      if (options.points === 'ends') room.left = Math.max(room.left, widthOf(read(series, first).text) + GAP + 4);
    }
    return room;
  }

  const outside = chart.stacked ? options.totals : options.placement !== 'inside' && !chart.spec.encoding.y2?.field;
  if (chart.spec.type !== 'bar' || !outside) return room;
  const horizontal = chart.orientation === 'horizontal';
  const length = horizontal ? plot.width : plot.height;
  const read = textReader(chart, options, false);
  const reserve = (value: number, text: string): void => {
    const need = (horizontal ? widthOf(text) + GAP : font.height + 1) + 1;
    const fraction = fractionOf(value);
    // Insetting the scale also pulls the bar's end back, so it needs only part of the shortfall.
    const past = value < 0 ? 1 - fraction : fraction;
    const short = past > 0 ? (need - (1 - past) * length) / past : 0;
    const side = horizontal ? (value < 0 ? 'left' : 'right') : value < 0 ? 'bottom' : 'top';
    if (short > room[side]) room[side] = short;
  };
  if (chart.stacked) {
    const extents = new Map<unknown, { up: number; down: number; sum: number }>();
    for (const series of chart.series) {
      const columns = columnsOf(model, series);
      const keyOf = stackKeyReader(chart.x.field, series, columns);
      columns.y.forEach((value, row) => {
        if (Number.isNaN(value)) return;
        const stack = extents.get(keyOf(row)) ?? { up: 0, down: 0, sum: 0 };
        if (value >= 0) stack.up += value;
        else stack.down += value;
        stack.sum += (columns.raw ?? columns.y)[row];
        extents.set(keyOf(row), stack);
      });
    }
    const print = valuePrinter(options, chart.spec.encoding.y.format, () => [...extents.values()].map(({ sum }) => sum));
    for (const { up, down, sum } of extents.values()) reserve(up > 0 ? up : down, print(sum));
    return room;
  }
  for (const series of chart.series) {
    const { y } = columnsOf(model, series);
    if (y.length > MAX_CANDIDATES) return room;
    y.forEach((value, row) => {
      if (!Number.isNaN(value)) reserve(value, horizontal ? read(series, row).text : '');
    });
  }
  return room;
}
