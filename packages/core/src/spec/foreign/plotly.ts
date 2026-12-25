/** Plotly figures: traces with their values in parallel lists, and a `layout` around them. */

import type { Datum } from '../../types';
import { inferType, toDate, toKey, toNumber, toTime } from '../../util/data';
import type { Annotation, CurveType } from '../types';
import {
  boxes, candlestick, funnel, grid, hierarchy, isKeyed, movingAverages, pie, plot, PRICES, radar, sankey, seriesNames, singlesOut, treeOf, waterfall, withColors, type PlotAxis, type Series, type SeriesPoint,
} from './charts';
import { page, rowsOfTiles } from './page';
import {
  backdrop, columnName, compact, dimensions, either, formatHint, isObject, isoDate, isUnique, legend, list, nameFrom, number, object, objects, palette, read, schemeOf, solidColor, templateFormat, text, titled, unitFormat, type Drop, type Json,
} from './shared';

const BYTES: Record<string, new (buffer: ArrayBuffer) => ArrayLike<number>> = {
  i1: Int8Array, u1: Uint8Array, i2: Int16Array, u2: Uint16Array, i4: Int32Array, u4: Uint32Array, f4: Float32Array, f8: Float64Array,
};

const MIDNIGHT = /^\d{4}-\d\d-\d\d[T ]00:00(?::00(?:\.0+)?)?$/;

/** A list of values. Python writes one as the bytes of a typed array, and dates with a midnight nobody asked for. */
function column(value: unknown): unknown[] {
  const { bdata, dtype, shape } = object(value);
  if (typeof bdata !== 'string') {
    if (!Array.isArray(value)) return [];
    return value.every((one) => one === null || (typeof one === 'string' && MIDNIGHT.test(one))) ? value.map((one) => (one === null ? one : String(one).slice(0, 10))) : value;
  }
  const bytes = Uint8Array.from(atob(bdata), (char) => char.charCodeAt(0));
  const values = Array.from(new BYTES[String(dtype)](bytes.buffer), (one) => (Number.isFinite(one) ? one : null));
  const width = Number(String(shape).split(',')[1]);
  return width > 0 ? Array.from({ length: values.length / width }, (_, i) => values.slice(i * width, (i + 1) * width)) : values;
}

/** Types drawn like another one. */
const ALIASES: Record<string, string> = {
  scattergl: 'scatter', heatmapgl: 'heatmap', contour: 'heatmap', histogram2dcontour: 'histogram2d', ohlc: 'candlestick', violin: 'box', icicle: 'sunburst', funnelarea: 'funnel',
  scattermapbox: 'scattergeo', scattermap: 'scattergeo', densitymapbox: 'scattergeo', densitymap: 'scattergeo', choroplethmapbox: 'choropleth', choroplethmap: 'choropleth',
};

class Trace {
  readonly type: string;
  readonly name: string | undefined;
  private readonly lists = new Map<string, unknown[]>();
  constructor(readonly source: Json, readonly path: string) {
    const type = String(source.type ?? 'scatter');
    this.type = ALIASES[type] ?? type;
    this.name = text(source.name);
  }

  list(name: string): unknown[] {
    const known = this.lists.get(name) ?? column(read(this.source, name));
    this.lists.set(name, known);
    return known;
  }

  /** What a scatter trace draws; it joins a few points with a line that shows them, and many with a plain one. */
  get mode(): string {
    const { mode, stackgroup } = this.source;
    return typeof mode === 'string' ? mode : stackgroup !== undefined || this.list('y').length > 20 ? 'lines' : 'lines+markers';
  }

  /** Whether it is only the edge of something, not a line to look at. */
  get hidden(): boolean {
    const { line, showlegend } = this.source;
    return this.mode === 'none' || read(line, 'width') === 0 || /^transparent$|,\s*0\)$/.test(String(read(line, 'color'))) || (showlegend === false && this.mode === 'lines');
  }
}

/** A subplot: the traces that share a pair of axes, and where on the page it is, as fractions from the left and the bottom. */
interface Cell {
  traces: Trace[];
  x: string;
  y: string;
  across: [number, number];
  up: [number, number];
}

const ON_AXES = /^(?:scatter|bar|box|histogram|histogram2d|heatmap|candlestick|waterfall|funnel)$/;
/** Colors Plotly Express gives out by itself. */
const UNCHOSEN = /^#(?:636efa|ef553b|00cc96|ab63fa|ffa15a|19d3f3|ff6692|b6e880|ff97ff|fecb52)$/i;
const SHAPES: Record<string, CurveType> = { spline: 'monotone', hv: 'stepAfter', vh: 'stepBefore', hvh: 'step', vhv: 'step' };

const typeOf = (values: readonly unknown[]): string => inferType(values.map((value) => ({ value })), 'value');
const isNamed = (axis: Json, values: readonly unknown[]): boolean => axis.type === 'category' || /nominal|ordinal/.test(typeOf(values));

function isReversed({ autorange, range }: Json): boolean {
  const [from, to] = list(range);
  return autorange === 'reversed' || (typeof from === 'number' && typeof to === 'number' && from > to);
}

/** The categories of an axis in reading order: from the left, or from the top of one that climbs. */
function arrange(values: readonly unknown[], axis: Json, climbs: boolean): string[] {
  const order = String(axis.categoryorder);
  const keys = [...new Set(values.map(toKey))];
  let sorted = keys;
  if (!isNamed(axis, values)) {
    const place = typeOf(values) === 'temporal' ? toTime : toNumber;
    const at = new Map(values.map((value) => [toKey(value), place(value)]));
    sorted = keys.sort((a, b) => at.get(a)! - at.get(b)!);
  } else if (order.startsWith('category')) sorted = order.endsWith('descending') ? keys.sort().reverse() : keys.sort();
  else sorted = [...new Set([...column(axis.categoryarray).map(toKey).filter((key) => keys.includes(key)), ...keys])];
  return climbs !== isReversed(axis) ? sorted.reverse() : sorted;
}

/** The direction bars are sorted in when their axis orders them by their totals. */
function totalOrder(axis: Json, climbs: boolean): 'ascending' | 'descending' | undefined {
  const [, order] = /^total (ascending|descending)$/.exec(String(axis.categoryorder)) ?? [];
  return order ? ((order === 'ascending') === (climbs !== isReversed(axis)) ? 'descending' : 'ascending') : undefined;
}

/** Whether the values of a trace run along x, for the types that say so with an orientation. */
const isSideways = ({ source, type }: Trace): boolean => type !== 'scatter' && (source.orientation === 'h' || (source.orientation === undefined && source.y === undefined && source.x !== undefined));

class Figure {
  constructor(readonly layout: Json, readonly drop: Drop) {}

  /** The options of an axis by an id such as `x2`. One that matches another leaves its title and labels to that one. */
  axis(id: string): Json {
    const own = object(this.layout[id.replace(/^[xy]/, '$&axis')]);
    const { matches, showticklabels: _shared, ...rest } = own;
    return typeof matches === 'string' && matches !== id ? { ...object(this.layout[matches.replace(/^[xy]/, '$&axis')]), ...rest } : own;
  }

  /** The axis that one laid over it belongs to, or the axis itself. */
  base(id: string): string {
    const { overlaying } = this.axis(id);
    return typeof overlaying === 'string' ? overlaying : id;
  }

  /** An axis as a plot takes it, for the values along it. */
  describe(id: string, values: readonly unknown[], fallback: string, grid = true): PlotAxis {
    const axis = this.axis(id);
    const log = axis.type === 'log';
    const named = isNamed(axis, values);
    const kind = typeOf(values) === 'temporal' ? 'string' : 'number';
    const ends = list(axis.range).map((end) => (typeof end !== kind || named ? undefined : log ? Number((10 ** Number(end)).toPrecision(6)) : end));
    if (isReversed(axis) && ends.length === 2) ends.reverse();
    const ticks = column(axis.tickvals).filter((tick) => typeof tick === kind) as number[] | string[];
    const angle = number(axis.tickangle);
    return {
      name: nameFrom(axis.title, fallback),
      title: text(axis.title),
      format: unitFormat(axis.tickprefix, axis.ticksuffix, formatHint(axis.tickformat)),
      type: axis.type === 'category' ? 'category' : axis.type === 'date' ? 'temporal' : undefined,
      min: ends[0],
      max: ends[1],
      softMin: axis.rangemode === 'tozero' || axis.rangemode === 'nonnegative' ? 0 : undefined,
      scale: compact({ type: log ? 'log' as const : undefined, reverse: !named && isReversed(axis) ? true : undefined }),
      options: compact({
        show: axis.visible === false ? false : undefined,
        labels: axis.showticklabels === false ? false : undefined,
        grid: grid && !named && axis.showgrid === false ? false : undefined,
        ticks: number(axis.nticks),
        tickValues: ticks.length > 0 && !named ? ticks : undefined,
        labelAngle: id[0] === 'x' && angle ? Math.min(90, Math.abs(angle)) : undefined,
      }),
    };
  }

  /** How numbers become colors, by a scale of the trace or its markers, or by one that several traces share. */
  shading(source: Json): { scheme?: string; midpoint?: number; domain?: number[]; title?: string; format?: string; hidden: boolean } {
    const { colorscale, reversescale, showscale, colorbar, ...rest } = typeof source.coloraxis === 'string' ? object(this.layout[source.coloraxis]) : source;
    const [low, high, middle] = ['min', 'max', 'mid'].map((end) => number(rest[`z${end}`] ?? rest[`c${end}`]));
    // Its own scale of that name runs from blue to red.
    const scheme = colorscale === 'RdBu' ? 'bluered' : schemeOf(colorscale);
    const opposite: Record<string, string> = { bluered: 'redblue', redblue: 'bluered' };
    return {
      scheme: reversescale === true && scheme ? (opposite[scheme] ?? scheme) : scheme,
      midpoint: middle,
      domain: low !== undefined && high !== undefined && low < high ? [low, high] : undefined,
      title: text(read(colorbar, 'title')),
      format: unitFormat(read(colorbar, 'tickprefix'), read(colorbar, 'ticksuffix'), formatHint(read(colorbar, 'tickformat'))),
      hidden: showscale === false,
    };
  }

  /** The place of a subplot: that of its axes or of the trace itself, by its fractions of the page or its cell of a grid. */
  place({ source, type }: Trace, x: string, y: string): Pick<Cell, 'across' | 'up'> {
    const { rows, columns, pattern } = object(this.layout.grid);
    const own = object(ON_AXES.test(type) ? { x: this.axis(x).domain, y: this.axis(y).domain } : (source.domain ?? read(this.layout, `${String(source.subplot ?? 'polar')}.domain`)));
    const [across, up] = [own.x, own.y].map((ends) => (Array.isArray(ends) && ends.length === 2 ? [Number(ends[0]), Number(ends[1])] as [number, number] : undefined));
    const [wide, high] = [number(columns) ?? 1, number(rows) ?? 1];
    const [nx, ny] = [x, y].map((id) => Number(id.slice(1) || 1) - 1);
    const row = number(own.row) ?? (pattern === 'independent' ? Math.floor(nx / wide) : ny);
    const at = number(own.column) ?? nx % wide;
    return { across: across ?? [at / wide, (at + 1) / wide], up: up ?? [1 - (row + 1) / high, 1 - row / high] };
  }

  cells(traces: readonly Trace[]): Cell[] {
    const cells = new Map<string, Cell>();
    traces.forEach((trace, i) => {
      const { source, type } = trace;
      const [x, y] = [this.base(String(source.xaxis ?? 'x')), this.base(String(source.yaxis ?? 'y'))];
      const key = ON_AXES.test(type) ? `${x} ${y}` : /polar$|geo$/.test(type) ? `${type.slice(-3)} ${String(source.subplot ?? source.geo)}` : String(i);
      const known = cells.get(key);
      if (known) known.traces.push(trace);
      else cells.set(key, { traces: [trace], ...(ON_AXES.test(type) ? { x, y } : { x: '', y: '' }), ...this.place(trace, x, y) });
    });
    return [...cells.values()];
  }
}

type Drawer = (cell: Cell, figure: Figure) => Json | undefined;

/** The one color of a trace's marks, unless nobody chose it. */
function colorOf({ source }: Trace, lines = false): unknown {
  const [first, second] = lines ? ['line.color', 'marker.color'] : ['marker.color', 'line.color'];
  const color = either(source, first, second, 'fillcolor');
  const own = Array.isArray(color) ? (new Set(color).size === 1 ? color[0] : undefined) : color;
  return UNCHOSEN.test(String(own)) ? undefined : own;
}

/** The space between two lines, around the line it belongs to if there is one. */
interface Band {
  trace: Trace;
  x: unknown[];
  low: number[];
  high: number[];
  inner?: Trace;
}

function bandBetween(trace: Trace, x: unknown[], edges: readonly unknown[][], inner?: Trace): Band {
  const reach = (pick: (...values: number[]) => number): number[] => x.map((_, i) => pick(...edges.map((edge) => toNumber(edge[i]))));
  return { trace, x, low: reach(Math.min), high: reach(Math.max), inner };
}

/** An outline that runs along one edge of a band and back along the other. */
function folded(trace: Trace): Band | undefined {
  const [x, y] = [trace.list('x'), trace.list('y')];
  const half = x.length / 2;
  if (trace.source.fill !== 'toself' || half < 2 || !Number.isInteger(half) || x.slice(0, half).some((value, i) => toKey(value) !== toKey(x[x.length - 1 - i]))) return undefined;
  return bandBetween(trace, x.slice(0, half), [y.slice(0, half), y.slice(half).reverse()]);
}

/** Take the bands out of a list of traces. */
function bandsOf(traces: readonly Trace[], drop: Drop): { bands: Band[]; rest: Trace[] } {
  const bands: Band[] = [];
  const rest: Trace[] = [];
  const isEdge = ({ type, source }: Trace): boolean => type === 'scatter' && (source.fill === undefined || source.fill === 'none') && source.stackgroup === undefined;
  for (let i = 0; i < traces.length; i++) {
    const trace = traces[i];
    const outline = trace.type === 'scatter' ? folded(trace) : undefined;
    const chain = [trace];
    while (isEdge(trace) && traces[i + 1]?.source.fill === 'tonexty') chain.push(traces[++i]);
    const seen = chain.filter((one) => !one.hidden);
    if (outline) bands.push(outline);
    else if (chain.length === 1 || seen.length === chain.length) {
      rest.push(...chain);
      // Between lines with names of their own, the lines matter more than the space.
      if (chain.length > 1) drop(`${chain[1].path}fill`);
    } else {
      bands.push(bandBetween(chain[chain.length - 1], trace.list('x'), chain.map((one) => one.list('y')), seen[0]));
      rest.push(...seen);
    }
  }
  const group = ({ source, name }: Trace): unknown => source.legendgroup || name;
  for (const band of bands) {
    const free = rest.filter((trace) => trace.type === 'scatter' && trace.mode.includes('lines') && !bands.some(({ inner }) => inner === trace));
    band.inner ??= free.find((trace) => group(trace) !== undefined && group(trace) === group(band.trace)) ?? free[0];
  }
  return { bands, rest };
}

/** How far the error bars of a trace reach below and above each value. */
function errorsOf(trace: Trace, across: string, values: readonly unknown[]): { yMin: number; yMax: number }[] {
  const error = object(trace.source[`error_${across}`]);
  const [above, below] = [column(error.array), column(error.arrayminus)];
  const fixed = number(error.value);
  if (error.visible === false || (above.length === 0 && fixed === undefined)) return [];
  return values.map((value, i) => {
    const at = toNumber(value);
    const reach = (listed: unknown): number => (above.length > 0 ? toNumber(listed) : error.type === 'percent' ? (Math.abs(at) * fixed!) / 100 : fixed!);
    return { yMin: at - reach(below[i] ?? above[i]), yMax: at + reach(above[i]) };
  });
}

/** Whether text is just the value it stands on, however that is written. */
function saysValue(word: unknown, value: unknown): boolean {
  const [said, meant] = [parseFloat(String(word).replace(/[^\d.eE-]/g, '')), toNumber(value)];
  return [1, 0.01, 1e3, 1e6].some((unit) => Math.abs(said * unit - meant) <= Math.abs(meant) * 0.05);
}

/** The format of labels such as `%{y:.2s}` or `%{text:.1f}%`. */
const labelFormat = (template: unknown): string | undefined => (typeof template === 'string' ? templateFormat(template.replace(/%\{/g, '{')) : undefined);

/** Names beside more points than this would hide them. */
const MAX_NAMES = 30;

/** Bars from a date over a number of milliseconds, which is how Plotly Express draws a timeline. */
function schedule(traces: readonly Trace[], figure: Figure, laneId: string, dateId: string): Json {
  const split = traces.length > 1;
  const names = seriesNames(traces);
  const taken = new Set(['start', 'end']);
  const field = columnName(nameFrom(figure.axis(laneId).title, 'task'), 'task', taken);
  const group = split ? columnName(text(read(figure.layout, 'legend.title')), 'group', taken) : undefined;
  const rows = traces.flatMap((trace, i) => {
    const [starts, spans, lanes] = [trace.list('base'), trace.list('x'), trace.list('y')];
    return starts.map((start, j): Datum => {
      const from = String(start).replace(' ', 'T');
      // Lengths count every day as 24 hours, as they are in UTC.
      const end = isoDate(Date.parse(`${from}${from.includes('T') ? '' : 'T00:00'}Z`) + toNumber(spans[j]));
      return { [field]: lanes[j] ?? null, ...(group ? { [group]: names[i] } : {}), start: from, end };
    });
  });
  const order = arrange(rows.map((row) => row[field]), figure.axis(laneId), true);
  return {
    type: 'gantt',
    data: rows.sort((a, b) => order.indexOf(toKey(a[field])) - order.indexOf(toKey(b[field]))),
    encoding: { task: { field }, start: { field: 'start', type: 'temporal' }, end: { field: 'end', type: 'temporal' }, group: group && { field: group } },
    palette: group ? palette(traces.map((trace) => colorOf(trace))) : undefined,
    axes: { x: { title: text(figure.axis(dateId).title) } },
  };
}

const cartesian: Drawer = ({ traces: all, x: xId, y: yId }, figure) => {
  const { layout, drop } = figure;
  const traces = all.filter((trace) => trace.type === 'bar' || trace.type === 'scatter');
  const timed = traces.filter((trace) => trace.type === 'bar' && isSideways(trace) && trace.list('base').some((base) => typeof base === 'string' && toDate(base) !== null));
  if (timed.length > 0) return schedule(timed, figure, yId, xId);
  const sideways = traces.some(({ type }) => type === 'bar') && traces.every((trace) => trace.type !== 'bar' || isSideways(trace));
  const [along, across] = sideways ? ['y', 'x'] : ['x', 'y'];
  const [placeId, valueId] = sideways ? [yId, xId] : [xId, yId];
  const placeAxis = figure.axis(placeId);
  const { bands, rest } = bandsOf(traces, drop);

  const names = new Map(column(placeAxis.tickvals).map((tick, i) => [toKey(tick), text(column(placeAxis.ticktext)[i])]));
  /** Where a trace's points are, by number when it doesn't say. Ticks with a text for every place give them their names. */
  const placesOf = (trace: Trace): unknown[] => {
    const own = trace.list(along);
    if (own.length === 2 && own.every(Array.isArray)) return own[1].map((inner: unknown, i: number) => `${text((own[0] as unknown[])[i]) ?? ''} ${text(inner) ?? ''}`.trim());
    if (own.length > 0) return own.every((value) => names.get(toKey(value)) !== undefined) ? own.map((value) => names.get(toKey(value))) : own.map((value) => (typeof value === 'string' ? text(value) : value));
    const [start, step] = [number(trace.source[`${along}0`]) ?? 0, number(trace.source[`d${along}`]) ?? 1];
    return trace.list(across).map((_, i) => start + i * step);
  };
  const places = rest.flatMap(placesOf);
  if ([...names.values()].some((name) => name !== undefined) && !places.every((place) => typeof place === 'string')) drop(`layout.${along}axis.ticktext`);
  const barred = rest.some(({ type }) => type === 'bar');
  const order = barred || isNamed(placeAxis, places) ? new Map(arrange(places, placeAxis, sideways).map((key, i) => [key, i])) : undefined;

  const mode = String(layout.barmode ?? 'group');
  const groups = new Set(rest.filter(({ type }) => type === 'bar').map(({ source }) => source.offsetgroup));
  const bars = rest.filter(({ type }) => type === 'bar').length;
  // Bars that point away from each other share their place even without being stacked.
  const mirrored = mode === 'overlay' && rest.some((trace) => trace.type === 'bar' && trace.list(across).every((value) => toNumber(value) <= 0));
  const stacks = mode === 'stack' || mode === 'relative' || mirrored;

  let shade: ReturnType<Figure['shading']> | undefined;
  let format: string | undefined;
  const pointsOf = (trace: Trace, named: boolean): SeriesPoint[] => {
    const { source, type, path } = trace;
    const values = trace.list(across);
    const bar = type === 'bar';
    const base = bar ? source.base : undefined;
    const errors = errorsOf(trace, across, values);
    const colors = column(read(source, 'marker.color'));
    const numeric = colors.length > 0 && rest.length === 1 && colors.every((color) => typeof color === 'number');
    const tinted = bar && !numeric && rest.length === 1 && singlesOut(colors);
    if (numeric) shade = figure.shading(object(source.marker));
    else if (!tinted && new Set(colors).size > 1) drop(`${path}marker.color`);
    const sizes = bar ? [] : trace.list('marker.size');
    const words = trace.list('text');
    const band = bands.find(({ inner }) => inner === trace);
    const edges = band && new Map(band.x.map((x, i) => [toKey(x), { yMin: band.low[i], yMax: band.high[i] }]));
    const points = placesOf(trace).map((x, i): SeriesPoint => {
      const start = base === undefined ? undefined : toNumber(Array.isArray(base) ? base[i] : base);
      const value = start === undefined ? { y: values[i] } : { y: start, y2: start + toNumber(values[i]) };
      return { x, ...value, ...errors[i], ...edges?.get(toKey(x)), size: sizes[i], color: numeric ? colors[i] : undefined, tint: tinted ? colors[i] : undefined, label: named ? text(words[i]) : undefined };
    });
    return order ? points.sort((a, b) => order.get(toKey(a.x))! - order.get(toKey(b.x))!) : points;
  };

  const notes: Annotation[] = [];
  const series = rest.flatMap((trace): Series[] => {
    const { source, type, name, path, mode: drawn } = trace;
    const bar = type === 'bar';
    if (!bar && drawn === 'text' && rest.length > 1) {
      const words = trace.list('text');
      notes.push(...placesOf(trace).map((x, i) => compact({ type: 'point', x, y: trace.list('y')[i], label: text(words[i]) }) as Annotation));
      return [];
    }
    const filled = !bar && ((source.fill !== undefined && source.fill !== 'none') || source.stackgroup !== undefined);
    const mark = bar ? 'bar' : filled ? 'area' : drawn.includes('lines') ? 'line' : 'scatter';
    const words = trace.list('text');
    const written = bar ? (words.length > 0 || source.texttemplate !== undefined) && source.textposition !== 'none' : drawn.includes('text');
    const own = words.length === 0 || words.every((word, i) => saysValue(word, trace.list(across)[i]));
    // Names that show up while pointing at a few dots are worth printing next to them.
    const named = words.length > 0 && !own && (written || (mark === 'scatter' && words.length <= MAX_NAMES && isUnique(words)));
    if (words.length > 0 && !own && !named && !bar) drop(`${path}text`);
    if (written) format ??= labelFormat(source.texttemplate);
    return [{
      name,
      mark,
      points: pointsOf(trace, named),
      color: colorOf(trace, mark === 'line' || mark === 'area'),
      curve: SHAPES[String(read(source, 'line.shape'))],
      markers: mark === 'line' && drawn.includes('markers'),
      stack: bar ? (stacks ? (groups.size > 1 && groups.size < bars ? String(source.offsetgroup) : '') : undefined) : source.stackgroup === undefined ? undefined : String(source.stackgroup),
      right: String(source[`${across}axis`] ?? across) !== valueId,
      labels: written && !named,
    }];
  });
  for (const { trace, x, low, high, inner } of bands) {
    if (inner) continue;
    if (rest.length > 0) drop(trace.path.slice(0, -1));
    else series.push({ name: trace.name, mark: 'area', points: x.map((at, i) => ({ x: at, y: low[i], y2: high[i] })), color: colorOf(trace) });
  }

  const drawnValues = series.flatMap(({ points }) => points.map(({ y }) => y));
  const rightId = rest.map(({ source }) => String(source[`${across}axis`] ?? across)).find((id) => id !== valueId);
  const chart = plot({
    series,
    x: figure.describe(placeId, places.length > 0 ? places : bands.flatMap(({ x }) => x), order ? 'category' : 'x', !barred),
    y: figure.describe(valueId, drawnValues, barred ? 'value' : 'y'),
    right: rightId === undefined ? undefined : figure.describe(rightId, drawnValues, 'value'),
    horizontal: sideways,
    normalize: /percent|fraction/.test(String(layout.barnorm)) || rest.some(({ source }) => /percent|fraction/.test(String(source.groupnorm))),
    background: layout.plot_bgcolor,
    names: { series: text(read(layout, 'legend.title')), color: shade?.title },
  });
  if (!chart) return undefined;
  if (chart.type === 'bar') chart.sort = totalOrder(placeAxis, sideways);
  if (chart.labels && format) chart.labels = { format };
  if (shade) {
    const { scheme, midpoint, domain, hidden } = shade;
    Object.assign(chart, { scheme, midpoint: scheme && midpoint, legend: hidden ? false : undefined });
    const { color } = object(chart.encoding);
    if (domain && isObject(color)) color.scale = { domain };
  }
  if (read(placeAxis, 'rangeslider.visible') === true && !barred) chart.zoom = true;
  return notes.length > 0 ? { ...chart, annotations: notes } : chart;
};

const FUNCTIONS: Record<string, string> = { avg: 'mean', min: 'min', max: 'max', count: 'count' };

/** Bars that count the values in each bin, or the rows of each category when they are names. */
const histogram: Drawer = ({ traces: all, x, y }, figure) => {
  const { layout, drop } = figure;
  const traces = all.filter(({ type }) => type === 'histogram');
  const [{ source, path }] = traces;
  const climbs = source.orientation === 'h' || (source.orientation === undefined && source.x === undefined);
  const [along, across] = climbs ? ['y', 'x'] : ['x', 'y'];
  const [placeId, valueId] = climbs ? [y, x] : [x, y];
  const values = traces.flatMap((trace) => trace.list(along));
  if (values.length === 0) return undefined;
  const taken = new Set<string>();
  const place = figure.describe(placeId, values, 'value', false);
  const field = columnName(place.name, 'value', taken);
  const split = traces.length > 1 ? columnName(text(read(layout, 'legend.title')), 'series', taken) : undefined;
  const measured = traces.some((trace) => trace.list(across).length > 0);
  const amount = measured ? columnName(nameFrom(figure.axis(valueId).title, 'amount').replace(/^(?:sum|avg|min|max|count) of /, ''), 'amount', taken) : undefined;
  const names = seriesNames(traces);
  const order = isNamed(figure.axis(placeId), values) ? arrange(values, figure.axis(placeId), climbs) : undefined;
  const data = traces.flatMap((trace, i) => {
    const amounts = trace.list(across);
    return trace.list(along).map((value, j): Datum => ({ [field]: value, ...(split ? { [split]: names[i] } : {}), ...(amount ? { [amount]: amounts[j] ?? null } : {}) }));
  });
  const stack = split && /stack|relative/.test(String(layout.barmode)) ? true : undefined;
  const count = figure.describe(valueId, [0], 'value');
  const norm = String(source.histnorm ?? '');
  if (/percent|probability$/.test(norm)) drop(`${path}histnorm`);
  const colors = traces.map((trace) => colorOf(trace));
  const { step, maxbins, extent } = compact({
    step: number(read(source, `${along}bins.size`)),
    maxbins: number(source[`nbins${along}`]),
    extent: number(read(source, `${along}bins.start`)) !== undefined && number(read(source, `${along}bins.end`)) !== undefined ? [read(source, `${along}bins.start`), read(source, `${along}bins.end`)] : undefined,
  });
  const common = { data, palette: palette(colors), axes: { x: place.options, y: { title: count.title, ...count.options } }, stack };
  const encoding = { x: { field, title: place.title, format: place.format, scale: place.scale }, series: split && { field: split } };
  if (order || measured) {
    const op = FUNCTIONS[String(source.histfunc)] ?? (measured ? 'sum' : 'count');
    const sorted = order && order.join('\u0000') !== [...new Set(values.map(toKey))].join('\u0000') ? { domain: order } : undefined;
    const binned = order ? undefined : columnName(`${field} (binned)`, 'bin', taken);
    const sort = totalOrder(figure.axis(placeId), climbs);
    return {
      type: 'bar',
      ...common,
      transform: binned ? [compact({ bin: field, as: binned, step, maxbins, extent })] : undefined,
      encoding: { ...encoding, x: { ...encoding.x, field: binned ?? field, scale: sort ? undefined : sorted }, y: { field: amount ?? field, aggregate: op, title: count.title } },
      axes: { x: place.options, y: count.options },
      orientation: climbs ? 'horizontal' : undefined,
      sort,
    };
  }
  return { type: 'histogram', ...common, encoding, bin: { step, maxbins, extent }, density: /density/.test(norm) ? true : undefined, cumulative: read(source, 'cumulative.enabled') === true ? true : undefined };
};

/** Values spread over two axes, counted in the cells of a grid. */
const density2d: Drawer = ({ traces: [trace], x, y }, figure) => {
  const lists = { x: trace.list('x'), y: trace.list('y') };
  const [across, up] = [figure.describe(x, lists.x, 'x', false), figure.describe(y, lists.y, 'y', false)];
  const taken = new Set<string>();
  const [xField, yField] = [columnName(across.name, 'x', taken), columnName(up.name, 'y', taken)];
  const [xBin, yBin] = [columnName(`${xField} (binned)`, 'x bin', taken), columnName(`${yField} (binned)`, 'y bin', taken)];
  const { scheme } = figure.shading(trace.source);
  return {
    type: 'heatmap',
    data: lists.x.map((value, i): Datum => ({ [xField]: value, [yField]: lists.y[i] ?? null })),
    transform: [compact({ bin: xField, as: xBin, maxbins: number(trace.source.nbinsx) }), compact({ bin: yField, as: yBin, maxbins: number(trace.source.nbinsy) })],
    encoding: { x: { field: xBin, title: across.title }, y: { field: yBin, title: up.title, scale: { reverse: true } }, color: { field: xField, aggregate: 'count' } },
    scheme,
  };
};

/** A matrix of values, whose first row is at the bottom. */
const heatmap: Drawer = ({ traces: [trace], x, y }, figure) => {
  const z = trace.list('z');
  const [xs, ys] = [trace.list('x'), trace.list('y')];
  const words = trace.list('text');
  const cells = z.some(Array.isArray)
    ? z.flatMap((row, i) => list(row).map((value, j) => ({ x: xs[j] ?? j, y: ys[i] ?? i, value, word: list(words[i])[j] })))
    : z.map((value, i) => ({ x: xs[i], y: ys[i], value, word: words[i] }));
  const order = (along: 'x' | 'y', id: string): Map<string, number> => new Map(arrange(cells.map((cell) => cell[along]), figure.axis(id), along === 'y').map((key, i) => [key, i]));
  const [left, top] = [order('x', x), order('y', y)];
  cells.sort((a, b) => top.get(toKey(a.y))! - top.get(toKey(b.y))! || left.get(toKey(a.x))! - left.get(toKey(b.x))!);
  const shade = figure.shading(trace.source);
  const { texttemplate } = trace.source;
  const format = labelFormat(texttemplate);
  // Older figures write a note into every cell.
  const printed = texttemplate !== undefined || (words.length > 0 && cells.every(({ word, value }) => word === undefined || saysValue(word, value))) || objects(figure.layout.annotations).length >= cells.length / 2;
  const name = shade.title ?? (/\D/.test(trace.name ?? '') ? trace.name : undefined);
  return grid(cells, figure.describe(x, xs, 'x', false), figure.describe(y, ys, 'y', false), { ...shade, name, labels: printed ? (format ? { format } : true) : undefined });
};

/** Box and violin plots, from raw values or from quartiles that were computed before. */
const spreads: Drawer = ({ traces: all, x, y }, figure) => {
  const traces = all.filter(({ type }) => type === 'box');
  const computed = traces.some((trace) => trace.list('median').length > 0);
  const sideways = traces.every((trace) => (computed && trace.source.orientation === undefined ? trace.source.y !== undefined : isSideways(trace)));
  const [along, across] = sideways ? ['y', 'x'] : ['x', 'y'];
  const [placeId, valueId] = sideways ? [y, x] : [x, y];
  const given = traces.some((trace) => trace.list(along).length > 0);
  const names = seriesNames(traces);
  const value = figure.describe(valueId, [0], 'value');
  const places = given ? traces.flatMap((trace) => trace.list(along)) : names;
  const order = arrange(places, figure.axis(placeId), false);
  const groups = traces.flatMap((trace, i) => {
    const own = trace.list(along);
    const category = traces.length > 1 || trace.name ? names[i] : (value.title ?? 'All');
    const parts = computed ? trace.list('median').map((_, j) => ['lowerfence', 'q1', 'median', 'q3', 'upperfence'].flatMap((name) => trace.list(name)[j] ?? [])) : trace.list(across).map((one) => [one]);
    return parts.map((values, j) => ({ category: own[j] ?? category, series: given && traces.length > 1 ? names[i] : undefined, values }));
  });
  if (given) groups.sort((a, b) => order.indexOf(toKey(a.category)) - order.indexOf(toKey(b.category)));
  const chart = boxes(groups, figure.describe(placeId, places, given ? 'category' : 'group', false), value, computed, text(read(figure.layout, 'legend.title')));
  const [{ source }] = traces;
  const colors = given && traces.length > 1 ? palette(traces.map((trace) => colorOf(trace))) : undefined;
  if (source.type === 'violin') return chart && { ...chart, type: 'violin', points: source.points === 'all' ? true : undefined, palette: colors };
  return chart && { ...chart, outliers: source.boxpoints === false ? false : undefined, palette: colors };
};

/** Prices of a period each, with the volume traded and moving averages when other traces have them. */
const candles: Drawer = ({ traces, x, y }, figure) => {
  const trace = traces.find(({ type }) => type === 'candlestick')!;
  const { source } = trace;
  const [open, high, low, close] = PRICES.map((price) => trace.list(price));
  const lines = traces.filter(({ type }) => type === 'scatter');
  const averages = movingAverages(lines.map(({ name }) => name));
  if (!averages) lines.forEach(({ path }) => figure.drop(path.slice(0, -1)));
  const axis = figure.axis(x);
  const [increase, decrease] = ['increasing', 'decreasing'].map((way) => either(source, `${way}.line.color`, `${way}.fillcolor`));
  const volume = traces.find(({ type }) => type === 'bar')?.list('y');
  // Without the days off, sessions are spaced evenly.
  return candlestick(trace.list('x'), { open, high, low, close, volume }, figure.describe(y, close, 'price'), axis.type === 'category' || axis.rangebreaks !== undefined, {
    style: source.type === 'ohlc' ? 'ohlc' : undefined, movingAverages: averages, increase, decrease,
  });
};

const slices: Drawer = ({ traces: [trace] }) => {
  const { source } = trace;
  const labels = trace.list('labels');
  const values = trace.list('values');
  if (labels.length === 0 && values.length === 0) return undefined;
  const chart = pie(labels.length > 0 ? labels : values.map((_, i) => i), values.length > 0 ? values : labels.map(() => 1), { colors: column(read(source, 'marker.colors')) });
  const hole = number(source.hole) ?? 0;
  const info = String(source.textinfo ?? 'percent');
  const content = info.includes('label') ? (info.includes('percent') ? 'category-percent' : info.includes('value') ? 'category-value' : 'category') : info.includes('percent') ? undefined : 'value';
  return {
    ...chart,
    title: titled(source.title),
    donut: hole > 0 ? hole : undefined,
    sort: source.sort === false ? undefined : 'descending',
    labels: info === 'none' ? false : content && { content },
  };
};

const stages: Drawer = ({ traces, x, y }, figure) => {
  const [trace, ...others] = traces;
  others.forEach(({ path }) => figure.drop(path.slice(0, -1)));
  const { source } = trace;
  const upright = source.orientation === 'v';
  const [names, values] = source.type === 'funnelarea' ? [either(source, 'labels', 'text'), source.values].map(column) : upright ? [trace.list('x'), trace.list('y')] : [trace.list('y'), trace.list('x')];
  return funnel(names, values, { percent: String(source.textinfo).includes('previous') ? 'previous' : undefined, palette: palette(column(read(source, 'marker.color'))) }, figure.describe(upright ? y : x, values, 'value').format);
};

/** Steps up and down from a start, with a bar for the level reached where the measure is a total. */
const steps: Drawer = ({ traces: [trace], x, y }, figure) => {
  const { source } = trace;
  const sideways = isSideways(trace);
  const [names, values] = sideways ? [trace.list('y'), trace.list('x')] : [trace.list('x'), trace.list('y')];
  const measures = trace.list('measure');
  let level = number(source.base) ?? 0;
  const [increaseColor, decreaseColor, totalColor] = ['increasing', 'decreasing', 'totals'].map((way) => solidColor(read(source, `${way}.marker.color`)));
  return waterfall(values.map((value, i) => {
    const measure = String(measures[i] ?? 'relative');
    const total = measure.startsWith('t');
    // An absolute value sets the level, which is a step from the one before.
    const change = measure.startsWith('a') ? toNumber(value) - level : toNumber(value);
    if (!total && Number.isFinite(change)) level += change;
    return { stage: names[i], value: total ? level : change, total };
  }), figure.describe(sideways ? x : y, values, 'value'), { increaseColor, decreaseColor, totalColor });
};

const flows: Drawer = ({ traces: [{ source, path }] }, figure) => {
  const taken = new Set<string>();
  const names = column(read(source, 'node.label')).map((label, i) => columnName(label, `Node ${i + 1}`, taken));
  const [from, to, values] = ['source', 'target', 'value'].map((end) => column(read(source, `link.${end}`)));
  const nameAt = (at: unknown): string => names[Number(at)] ?? String(at);
  if (column(read(source, 'link.color')).length > 0) figure.drop(`${path}link.color`);
  return sankey(values.map((value, i) => ({ source: nameAt(from[i]), target: nameAt(to[i]), value })), unitFormat(undefined, source.valuesuffix, formatHint(source.valueformat)));
};

/** A tree given as a list of nodes, each naming its parent. */
const tree: Drawer = ({ traces: [trace] }) => {
  const labels = trace.list('labels');
  const ids = trace.list('ids').length > 0 ? trace.list('ids') : labels;
  const [parents, values] = [trace.list('parents'), trace.list('values')];
  return hierarchy(trace.type === 'treemap' ? 'treemap' : 'sunburst', treeOf(ids.map((id, i) => ({ id, parent: parents[i], name: labels[i], value: values[i] })), trace.source.branchvalues === 'total'));
};

/** A number by itself, on a dial or against a bar. */
const indicator: Drawer = ({ traces: [{ source }] }) => {
  const value = number(source.value);
  if (value === undefined) return undefined;
  const { gauge, delta, mode, title } = source;
  const shown = object(source.number);
  const format = unitFormat(shown.prefix, shown.suffix, formatHint(shown.valueformat));
  const shows = (part: string): boolean => String(mode ?? (gauge ? 'gauge+number' : 'number')).includes(part);
  const reference = shows('delta') ? number(read(delta, 'reference')) : undefined;
  const common = { value, label: text(title), format };
  if (!shows('gauge')) {
    const relative = read(delta, 'relative') === true;
    const change = reference === undefined ? undefined : relative ? (value - reference) / Math.abs(reference) : Number((value - reference).toPrecision(12));
    const own = unitFormat(read(delta, 'prefix'), read(delta, 'suffix'), formatHint(read(delta, 'valueformat')));
    return { type: 'kpi', ...common, delta: change, deltaFormat: change === undefined ? undefined : own ?? (relative ? '.1%' : format ?? ',') };
  }
  const [low, high] = column(read(gauge, 'axis.range')).map(number);
  const steps = objects(read(gauge, 'steps')).flatMap(({ range, color }) => {
    const to = number(list(range)[1]);
    return to === undefined ? [] : [compact({ to, color: solidColor(color) })];
  });
  const scale = { min: low || undefined, max: high ?? 1.5 * value, target: number(read(gauge, 'threshold.value')) };
  if (read(gauge, 'shape') === 'bullet') return { type: 'bullet', ...common, ...scale, target: scale.target ?? reference, ranges: steps.length > 0 ? steps.map(({ to }) => to) : undefined };
  return { type: 'gauge', ...common, ...scale, compare: reference, compareLabel: reference === undefined ? undefined : 'Reference', bands: steps.length > 0 ? steps : undefined };
};

/** Values around a center: a closed line for each trace, or wedges. */
const polar: Drawer = ({ traces }, { layout, drop }) => {
  const wedges = traces[0].type === 'barpolar';
  if (wedges) traces.slice(1).forEach(({ path }) => drop(path.slice(0, -1)));
  const [min, max] = column(read(layout, 'polar.radialaxis.range')).map(number);
  const chart = radar((wedges ? traces.slice(0, 1) : traces).map((trace) => {
    const [theta, r] = [trace.list('theta'), trace.list('r')];
    // The line comes back to where it began.
    const closed = r.length > 3 && toKey(theta[0]) === toKey(theta[r.length - 1]) ? r.slice(0, -1) : r;
    return { name: trace.name, color: colorOf(trace, !wedges), values: closed.map((value, i) => [theta[i], value] as const) };
  }), wedges ? { max } : { min: min || undefined, max, fill: traces.every(({ source }) => source.fill === undefined || source.fill === 'none') ? false : undefined });
  return chart && wedges ? { ...chart, type: 'radialBar', layout: 'polar', palette: undefined } : chart;
};

/** Points by longitude and latitude. */
const places: Drawer = ({ traces: all }, figure) => {
  const traces = all.filter((trace) => trace.list('lat').length > 0);
  if (traces.length === 0) return undefined;
  const split = traces.length > 1;
  const names = seriesNames(traces);
  const [{ source }] = traces;
  const shaded = split ? [] : source.type === 'scattergeo' || source.marker ? column(read(source, 'marker.color')) : traces[0].list('z');
  const numeric = shaded.some((value) => typeof value === 'number');
  const shade = figure.shading(numeric && !source.z ? object(source.marker) : source);
  const color = shade.title ?? 'value';
  const has = (list: string): boolean => traces.some((trace) => trace.list(list).length > 0);
  const [sized, named] = [has('marker.size'), has('text')];
  const data = traces.flatMap((trace, i) => {
    const [lat, lon, sizes, words] = ['lat', 'lon', 'marker.size', 'text'].map((name) => trace.list(name));
    return lat.map((latitude, j): Datum => ({
      ...(named ? { name: text(words[j]) ?? null } : {}), ...(split ? { series: names[i] } : {}), longitude: lon[j] ?? null, latitude,
      ...(sized ? { size: sizes[j] ?? null } : {}), ...(numeric ? { [color]: shaded[j] ?? null } : {}),
    }));
  });
  const own = split ? palette(traces.map((trace) => colorOf(trace))) : palette([colorOf(traces[0])]);
  return {
    type: 'bubbleMap',
    data,
    encoding: {
      longitude: { field: 'longitude' }, latitude: { field: 'latitude' }, size: sized ? { field: 'size' } : undefined, color: split ? { field: 'series' } : numeric ? { field: color } : undefined, label: named ? { field: 'name' } : undefined,
    },
    projection: /usa/.test(String(read(figure.layout, 'geo.scope') ?? read(figure.layout, 'geo.projection.type'))) ? 'albers' : undefined,
    scheme: numeric ? shade.scheme : undefined,
    palette: numeric ? undefined : own,
  };
};

/** Regions, when their shapes come with the figure. */
const regions: Drawer = ({ traces: [trace] }, figure) => {
  const { geojson, featureidkey } = trace.source;
  const [keys, values] = [trace.list('locations'), trace.list('z')];
  if (!isObject(geojson) || !Array.isArray(geojson.features) || keys.length === 0) return undefined;
  const { scheme, midpoint, domain, title, format } = figure.shading(trace.source);
  const field = columnName(title, 'value', new Set(['region']));
  return {
    type: 'choropleth',
    data: keys.map((region, i): Datum => ({ region, [field]: values[i] ?? null })),
    encoding: { key: { field: 'region' }, color: { field, format, scale: domain && { domain } } },
    geo: geojson,
    featureId: typeof featureidkey === 'string' ? featureidkey.replace(/^properties\./, '') : 'id',
    scheme,
    midpoint: scheme && midpoint,
    legend: legend(undefined, undefined, title),
  };
};

const table: Drawer = ({ traces: [{ source }] }) => {
  const taken = new Set<string>();
  const columns = column(read(source, 'cells.values')).map(column);
  const header = column(read(source, 'header.values'));
  const fields = columns.map((_, i) => columnName(header[i], `Column ${i + 1}`, taken));
  const at = (option: string, i: number): unknown => {
    const own = read(source, `cells.${option}`);
    return Array.isArray(own) ? list(own[i])[0] : own;
  };
  const formats = fields.map((_, i) => unitFormat(at('prefix', i), at('suffix', i), formatHint(at('format', i))));
  const length = Math.max(0, ...columns.map((values) => values.length));
  if (length === 0) return undefined;
  const clean = (value: unknown): unknown => (typeof value === 'string' ? text(value) ?? '' : value ?? null);
  return {
    type: 'table',
    data: Array.from({ length }, (_, i): Datum => Object.fromEntries(fields.map((field, j) => [field, clean(columns[j][i])]))),
    columns: formats.some((format) => format !== undefined) ? fields.map((field, i) => compact({ field, format: formats[i] })) : undefined,
  };
};

const DRAWERS: Record<string, Drawer> = {
  scatter: cartesian, bar: cartesian, histogram, histogram2d: density2d, heatmap, box: spreads, candlestick: candles, pie: slices, funnel: stages, waterfall: steps, sankey: flows, treemap: tree, sunburst: tree, indicator,
  scatterpolar: polar, barpolar: polar, scattergeo: places, choropleth: regions, table,
};

/** Charts that lines, bands and notes can be drawn over. */
const ANNOTATABLE = /^(?:line|bar|area|scatter|combo|histogram|box|violin|candlestick)$/;
const spans = (ref: unknown): boolean => /paper|domain/.test(String(ref));

/** Reference lines, bands and notes over a subplot. Text at the end of a line is its label. */
function annotationsOf(cell: Cell, figure: Figure, chart: Json, only: boolean, used: ReadonlySet<Json>): Annotation[] {
  const { layout, drop } = figure;
  const flipped = chart.orientation === 'horizontal';
  const isHere = ({ xref, yref }: Json): boolean => (only || !(spans(xref) && spans(yref))) && [[xref ?? (cell.x || 'paper'), cell.x], [yref ?? (cell.y || 'paper'), cell.y]].every(([ref, id]) => {
    const [own] = String(ref).split(' ');
    return own === 'paper' ? only || !spans(xref) || !spans(yref) : figure.base(own) === id;
  });
  const drawable = ANNOTATABLE.test(String(chart.type));
  const notes = objects(layout.annotations).map((note, i) => ({ note, path: `layout.annotations[${i}]` })).filter(({ note }) => !used.has(note) && isHere(note));
  const heatmapped = chart.type === 'heatmap' && chart.labels !== undefined;
  const said = new Set<Json>();
  const wordsAt = (axis: 'x' | 'y', at: unknown): string | undefined => {
    const found = notes.find(({ note }) => spans(note[`${axis === 'x' ? 'y' : 'x'}ref`]) && !spans(note[`${axis}ref`]) && toKey(note[axis]) === toKey(at));
    if (found) said.add(found.note);
    return text(found?.note.text);
  };
  const lines = objects(layout.shapes).flatMap((shape, i): Annotation[] => {
    if (!isHere(shape)) return [];
    const { type = 'rect', x0, x1, y0, y1, xref, yref } = shape;
    const level = y0 === y1 ? 'y' : x0 === x1 ? 'x' : spans(yref) ? 'x' : spans(xref) ? 'y' : undefined;
    if (!drawable || !level || (type !== 'line' && type !== 'rect')) {
      drop(`layout.shapes[${i}]`);
      return [];
    }
    const [from, to] = level === 'x' ? [x0, x1] : [y0, y1];
    const onRight = level === 'y' && figure.base(String(yref ?? 'y')) !== String(yref ?? 'y').split(' ')[0];
    const label = text(read(shape, 'label.text')) ?? wordsAt(level, from) ?? (from === to ? undefined : wordsAt(level, to));
    const place = from === to ? { value: from } : { from, to };
    return [compact({ axis: (level === 'x') !== flipped ? 'x' as const : undefined, scale: onRight && chart.type === 'combo' ? 'right' as const : undefined, ...place, label, color: solidColor(either(shape, ...(from === to ? ['line.color'] : ['fillcolor', 'line.color']))) }) as Annotation];
  });
  const points = notes.flatMap(({ note, path }): Annotation[] => {
    const { x, y, xref, yref } = note;
    const label = text(note.text);
    if (said.has(note) || label === undefined || heatmapped) return [];
    if (!drawable || spans(xref) || spans(yref)) {
      drop(path);
      return [];
    }
    const at = (id: string, value: unknown): unknown => (figure.axis(id).type === 'log' && typeof value === 'number' ? 10 ** value : value);
    const [px, py] = [at(cell.x, x), at(cell.y, y)];
    return [{ type: 'point', x: flipped ? py : px, y: flipped ? px : py, label } as Annotation];
  });
  return [...list(chart.annotations) as Annotation[], ...lines, ...points];
}

/** The text above a subplot, or beside a row of them, which is written as a note on the page. */
function headingOf({ across, up }: Cell, { layout }: Figure, used: Set<Json>): string | undefined {
  const near = (value: unknown, at: number, reach: number): boolean => typeof value === 'number' && Math.abs(value - at) < reach;
  const found = objects(layout.annotations).filter(({ x, y, xref, yref, showarrow }) => {
    if (showarrow === true || xref !== 'paper' || yref !== 'paper') return false;
    return (near(x, (across[0] + across[1]) / 2, 0.03) && near(y, up[1], 0.08)) || (near(x, 1, 0.05) && near(y, (up[0] + up[1]) / 2, 0.03));
  });
  found.forEach((note) => used.add(note));
  return found.map((note) => text(note.text)).filter(Boolean).join(' · ') || undefined;
}

export function translatePlotly(input: Json, drop: Drop): Json | undefined {
  const bare = input.data === undefined;
  const layout = object(input.layout);
  const figure = new Figure(layout, drop);
  const traces = (bare ? [input] : objects(input.data)).map((source, i) => new Trace(source, bare ? '' : `data[${i}].`)).filter(({ source }) => source.visible !== false);
  for (const part of ['updatemenus', 'sliders', 'images']) if (list(layout[part]).length > 0) drop(`layout.${part}`);
  if (list(input.frames).length > 0) drop('frames');

  // Volume below a price chart belongs to it.
  const prices = traces.find(({ type }) => type === 'candlestick');
  const volume = prices && traces.find((trace) => trace.type === 'bar' && trace.list('x').length === prices.list('close').length);
  const cells = figure.cells(traces.filter((trace) => trace !== volume));
  if (volume) cells.find((cell) => cell.traces.includes(prices))?.traces.push(volume);

  const only = cells.length === 1;
  const used = new Set<Json>();
  const drawn = cells.flatMap((cell) => {
    const lead = cell.traces.find(({ type }) => type !== 'bar' && type !== 'scatter') ?? cell.traces[0];
    const drawer = DRAWERS[lead.type];
    const spec = drawer?.(cell, figure);
    cell.traces.filter(({ type }) => !spec || (DRAWERS[type] !== drawer && drawer !== candles)).forEach(({ path }) => drop(path.slice(0, -1)));
    if (!spec) return [];
    const heading = only ? undefined : headingOf(cell, figure, used) ?? titled(spec.title) ?? (cell.traces.length === 1 ? cell.traces[0].name : undefined);
    const annotations = annotationsOf(cell, figure, spec, only, used);
    return [{ ...cell, spec: dress({ ...spec, title: heading ?? spec.title, annotations: annotations.length > 0 ? annotations : undefined }, layout, cell) }];
  });
  if (drawn.length === 0) return undefined;

  const surface = String(layout.template) === 'plotly_dark' ? { theme: 'dark' } : backdrop(layout.paper_bgcolor);
  const title = titled(layout.title, read(layout, 'title.subtitle.text'));
  if (drawn.length === 1) return { ...drawn[0].spec, title: title ?? drawn[0].spec.title, dimensions: dimensions(layout.width, layout.height), ...surface };
  const rows = new Map<number, { spec: Json; width: number; left: number }[]>();
  for (const { spec, across, up } of drawn) {
    const row = Math.round(up[1] * 50);
    rows.set(row, [...(rows.get(row) ?? []), { spec, width: across[1] - across[0], left: across[0] }]);
  }
  const ordered = [...rows].sort(([a], [b]) => b - a).map(([, row]) => row.sort((a, b) => a.left - b.left));
  return page(rowsOfTiles(ordered), { title, interactions: 'none', ...surface });
}


/** The legend, where there is something for it to tell apart. */
function dress(chart: Json, layout: Json, { traces }: Cell): Json {
  const { showlegend } = layout;
  const { orientation, y } = object(layout.legend);
  const hidden = showlegend === false || traces.every(({ source }) => source.showlegend === false);
  const own = chart.legend ?? (isKeyed(chart) ? legend(hidden && chart.type !== 'heatmap' ? false : undefined, orientation === 'h' && !(Number(y) >= 0.5) ? 'bottom' : undefined, read(layout, 'legend.title')) : undefined);
  return withColors({ ...chart, legend: own }, layout.colorway);
}
