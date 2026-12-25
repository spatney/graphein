/**
 * Graphein charts from the parallel lists and lists of series other libraries
 * take: tidy rows with readable columns, and only the options that say something.
 */

import type { Datum, FieldType } from '../../types';
import { extentOf, inferType, toKey, toNumber, toTime } from '../../util/data';
import { categorical } from '../../color/palettes';
import { holdsYears } from '../../util/years';
import type { AxisConfig, ComboMark, CurveType, ScaleConfig } from '../types';
import { columnName, compact, dateFormat, either, isStraight, legend, limits, number, palette, solidColor, text, type Json } from './shared';

/** One point, with whatever else it carries besides its position. */
export interface SeriesPoint {
  x: unknown;
  y: unknown;
  /** The other end of a floating bar or a band. */
  y2?: unknown;
  yMin?: unknown;
  yMax?: unknown;
  size?: unknown;
  color?: unknown;
  label?: unknown;
  /** A color of its own, which singles a bar out. See {@link singlesOut}. */
  tint?: unknown;
}

export interface Series {
  name?: string;
  mark: ComboMark;
  points: SeriesPoint[];
  color?: unknown;
  curve?: CurveType;
  markers?: boolean;
  /** Series with the same id stand on each other. */
  stack?: string;
  /** Measured against the second value axis. */
  right?: boolean;
  labels?: boolean;
}

export interface PlotAxis {
  /** What to call the column behind it. */
  name: string;
  title?: string;
  format?: string;
  /** `category` spaces its values evenly, whatever they are. */
  type?: 'category' | 'temporal';
  min?: unknown;
  max?: unknown;
  /** Limits the axis only grows to. */
  softMin?: number;
  softMax?: number;
  scale?: ScaleConfig;
  options?: AxisConfig;
}

/** What a point can carry in a column of its own besides `x` and `y`. */
type Extra = Exclude<keyof SeriesPoint, 'x' | 'y' | 'tint'>;

export interface Plot {
  series: Series[];
  x: PlotAxis;
  y: PlotAxis;
  right?: PlotAxis;
  horizontal?: boolean;
  normalize?: boolean;
  background?: unknown;
  /** Better names for the column that tells series apart, and for those of {@link SeriesPoint}'s other values. */
  names?: Partial<Record<Extra | 'series', string>>;
}

const EXTRAS: Record<Extra, string> = { y2: 'high', yMin: 'lower', yMax: 'upper', size: 'size', color: 'color', label: 'name' };

/** Marks that fill the space to a baseline: they stack, and others are drawn over them. */
const isFilled = ({ mark }: Series): boolean => mark === 'bar' || mark === 'area';
const isStanding = (one: Series): boolean => one.stack !== undefined && isFilled(one);

/** A chart of one or more series, as a single chart type where one can draw them all and as a combo otherwise. */
export function plot(input: Plot): Json | undefined {
  let series = input.series.filter(({ points }) => points.length > 0);
  if (series.length === 0) return undefined;
  if (series.every(({ right }) => right)) series = series.map((one) => ({ ...one, right: false }));
  // A straight line through a cloud of points is a fitted trend, which the chart computes itself.
  const trends = series.some(({ mark }) => mark === 'scatter') ? series.filter(({ mark, points }) => mark === 'line' && isStraight(points)) : [];
  series = series.filter((one) => !trends.includes(one));

  const standing = series.filter(isStanding);
  const stacks = new Set(standing.map(({ stack }) => stack)).size;
  const stacked = standing.length > stacks;
  const sideBySide = stacks + series.length - standing.length;
  const mixed = new Set(series.map(({ mark, right }) => `${mark} ${right === true}`)).size > 1;
  const spec = mixed ? layered(input, series) : single(input, series, stacked, stacked && sideBySide > 1);
  return trends.length > 0 && !mixed ? { ...spec, trendline: true } : spec;
}

/** The type to state for an axis: dates always, so that they are formatted, and numbers when they only name categories. */
function axisType(axis: PlotAxis, rows: readonly Datum[], field: string, mark?: ComboMark): FieldType | undefined {
  const inferred = inferType(rows, field);
  // Slashed dates may be day first, so they keep the text they were given.
  const written = String(rows.find((row) => row[field] != null)?.[field]);
  if (axis.type === 'temporal' || (inferred === 'temporal' && !written.includes('/'))) return 'temporal';
  return axis.type === 'category' && inferred === 'quantitative' && mark !== 'bar' && !holdsYears(rows, field) ? 'ordinal' : undefined;
}

/** The scale of an axis. `reach` lists what is drawn along it, for limits set at one end only. */
function axisScale({ min, max, softMin, softMax, scale, type }: PlotAxis, reach: readonly number[], fromZero = false): ScaleConfig {
  if (scale?.domain || type === 'category') return { ...scale };
  const [lowest, highest] = extentOf(reach) ?? [];
  const from = min ?? (softMin === undefined ? undefined : Math.min(softMin, lowest ?? softMin));
  const to = max ?? (softMax === undefined ? undefined : Math.max(softMax, highest ?? softMax));
  const openAbove = from === 0 && to === undefined;
  const dates = typeof from === 'string' && typeof to === 'string' ? [from, to] : undefined;
  return compact({ ...scale, zero: !fromZero && (scale?.zero || openAbove) ? true : undefined, domain: dates ?? (openAbove ? undefined : limits(from, to, reach)) });
}
/** The values along the value axis, with the parts of a stack added up. */
function reachOf(series: readonly Series[]): number[] {
  const totals = new Map<string, number>();
  const loose: number[] = [];
  for (const one of series) {
    for (const { x, y, y2 } of one.points) {
      const value = toNumber(y);
      if (!isStanding(one)) loose.push(value, toNumber(y2));
      else if (Number.isFinite(value)) {
        const key = `${one.stack}\u0000${value < 0}\u0000${toKey(x)}`;
        totals.set(key, (totals.get(key) ?? 0) + value);
      }
    }
  }
  return [...loose, ...totals.values()];
}

/** Whether colors given to each mark set some of them apart. More than two colors only decorate. */
export const singlesOut = (colors: readonly unknown[]): boolean => colors.length > 2 && new Set(colors).size === 2;

/** An amount as a number, also when it was written as text. */
const amount = (value: unknown): unknown => (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : value ?? null);

/** Distinct names for the series, numbered where they have none. */
export function seriesNames(series: readonly { name?: string }[]): string[] {
  const taken = new Set<string>();
  return series.map(({ name }, i) => columnName(name, `Series ${i + 1}`, taken));
}

/** Panels put next to each other in one row, rather than wrapped into a grid. */
const MAX_PANELS_ABREAST = 6;

/** `towers` are stacks standing side by side in each category, which takes a panel per category. */
function single({ x, y, horizontal, normalize, background, names: renamed }: Plot, series: Series[], stacked: boolean, towers: boolean): Json {
  const [{ mark, name }] = series;
  const split = series.length > 1;
  const points = series.flatMap((one) => one.points);
  const extras = (Object.keys(EXTRAS) as Extra[]).filter((extra) => !(split && extra === 'color') && points.some((point) => point[extra] !== undefined && point[extra] !== null));
  const taken = new Set<string>();
  const placeField = positionName(x, points, taken);
  const xField = towers ? columnName('stack', 'stack', taken) : placeField;
  const seriesField = split ? columnName(renamed?.series, 'series', taken) : undefined;
  const yField = columnName(extras.includes('y2') ? 'low' : split || mark === 'scatter' || !/\D/.test(name ?? '') ? y.name : name, 'value', taken);
  const fields = extras.map((extra) => [extra, columnName(renamed?.[extra] ?? EXTRAS[extra], extra, taken)] as const);
  const names = seriesNames(series);
  const tints = points.map(({ tint }) => solidColor(tint ?? series[0].color, background) ?? categorical()[0]);
  const setApart = !split && mark === 'bar' && singlesOut(tints) ? columnName('highlight', 'highlight', taken) : undefined;
  const inks = [...new Set(tints)];
  const rare = tints.filter((tint) => tint === inks[0]).length * 2 > tints.length ? inks[1] : inks[0];
  const data = series.flatMap((one, i) => one.points.map((point, j): Datum => ({
    [placeField]: point.x ?? null,
    ...(towers ? { [xField]: one.stack || names[i] } : {}),
    ...(seriesField ? { [seriesField]: names[i] } : {}),
    [yField]: amount(point.y),
    ...(setApart ? { [setApart]: tints[j] === rare } : {}),
    ...Object.fromEntries(fields.map(([extra, field]) => [field, extra === 'label' ? (point.label ?? null) : amount(point[extra])])),
  })));
  const lines = mark === 'line' || mark === 'area';
  const panels = new Set(points.map((point) => toKey(point.x))).size;
  return {
    type: mark,
    data,
    encoding: {
      x: towers ? { field: xField } : positionOf(x, data, xField, mark),
      y: { field: yField, title: y.title, format: y.format, scale: axisScale(y, reachOf(series), isFilled(series[0]) && !extras.includes('y2')) },
      // Colors for points run along a ramp when names look like numbers, as years do.
      [mark === 'scatter' ? 'color' : 'series']: seriesField ? { field: seriesField, type: mark === 'scatter' && inferType(data, seriesField) !== 'nominal' ? 'nominal' : undefined } : undefined,
      ...(setApart ? { series: { field: setApart } } : {}),
      ...Object.fromEntries(fields.map(([extra, field]) => [extra, { field }])),
    },
    orientation: horizontal && mark === 'bar' ? 'horizontal' : undefined,
    stack: stacked ? (normalize ? 'normalize' : true) : undefined,
    curve: lines ? series.find(({ curve }) => curve)?.curve : undefined,
    points: mark === 'line' && series.every(({ markers }) => markers) ? true : undefined,
    labels: series.some(({ labels }) => labels) ? true : undefined,
    palette: setApart ? inks : palette(series.map(({ color }) => color), background),
    legend: setApart ? false : undefined,
    facet: towers ? { field: placeField, sort: 'none', columns: panels <= MAX_PANELS_ABREAST ? panels : undefined } : undefined,
    axes: { x: x.options, y: y.options },
  };
}

/** The column behind the category or x axis: `date` for dates that have no better name. */
function positionName({ name }: PlotAxis, points: readonly SeriesPoint[], taken: Set<string>): string {
  return columnName(/^(?:x|label|category)$/.test(name) && inferType(points as unknown as Datum[], 'x') === 'temporal' ? 'date' : name, 'x', taken);
}

function positionOf(axis: PlotAxis, data: readonly Datum[], field: string, mark?: ComboMark): Json {
  const type = axisType(axis, data, field, mark);
  const values = data.map((row) => row[field]);
  return {
    field,
    type,
    title: axis.title,
    format: type === 'temporal' ? dateFormat(axis.format, values) : axis.format,
    scale: axisScale(axis, values.map(toNumber)),
  };
}
function layered({ x, y, right, background, names: renamed }: Plot, unordered: Series[]): Json {
  const series = [...unordered.filter(isFilled), ...unordered.filter((one) => !isFilled(one))];
  const names = seriesNames(series);
  /** Series standing on each other form one layer, split by name; every other one has a column of its own. */
  const stacks = new Map<string, number[]>();
  series.forEach((one, i) => {
    const id = isStanding(one) ? `${one.mark} ${one.right === true} ${one.stack}` : String(i);
    stacks.set(id, [...(stacks.get(id) ?? []), i]);
  });
  const groups = [...stacks.values()].sort((a, b) => Number(isFilled(series[b[0]])) - Number(isFilled(series[a[0]])) || Number(b.length > 1) - Number(a.length > 1));
  const taken = new Set<string>();
  const xField = positionName(x, series.flatMap(({ points }) => points), taken);
  const seriesField = groups[0].length > 1 ? columnName(renamed?.series, 'series', taken) : undefined;

  const data: Datum[] = [];
  const rowsAt = new Map<string, Datum[]>();
  const place = ({ x: position, y: value }: SeriesPoint, field: string, member?: string): void => {
    const at = rowsAt.get(toKey(position)) ?? [];
    const open = at.filter((row) => !(field in row) && (member === undefined || row[seriesField!] === member));
    // A value that isn't split belongs to every series at its position.
    const rows = seriesField && member === undefined ? open : open.slice(0, 1);
    for (const row of rows) row[field] = amount(value);
    if (rows.length > 0) return;
    const row = { [xField]: position ?? null, ...(seriesField ? { [seriesField]: member ?? names[groups[0][0]] } : {}), [field]: amount(value) };
    data.push(row);
    rowsAt.set(toKey(position), [...at, row]);
  };
  const drawn = groups.map((members) => {
    const splits = members.length > 1;
    const one = series[members[0]];
    const field = columnName(splits ? y.name : names[members[0]], 'value', taken);
    for (const member of members) for (const point of series[member].points) place(point, field, splits ? names[member] : undefined);
    return { field, splits, members, one };
  });
  const banded = series.some(({ mark }) => mark === 'bar');
  const position = positionOf(x, data, xField, banded ? 'bar' : undefined);
  if (x.type !== 'category' && !banded) for (const { field, one } of drawn) if (one.mark !== 'scatter') bridge(data, xField, field, position.type === 'temporal');

  const scaled = new Set<boolean>();
  const splitColors = seriesField ? palette(groups.flat().map((i) => series[i].color), background) : undefined;
  return {
    type: 'combo',
    data,
    encoding: { x: position },
    layers: drawn.map(({ field, splits, one }) => {
      const onRight = one.right === true;
      const axis = onRight ? (right ?? y) : y;
      const side = series.filter((other) => (other.right === true) === onRight);
      // One layer's scale speaks for everything on its side.
      const scale = scaled.has(onRight) ? undefined : axisScale(axis, reachOf(side), side.some(isFilled));
      scaled.add(onRight);
      return compact({
        mark: one.mark,
        axis: onRight ? 'right' : undefined,
        encoding: { y: { field, format: axis.format, scale }, series: splits ? { field: seriesField } : undefined },
        stack: splits ? true : undefined,
        curve: one.mark === 'line' || one.mark === 'area' ? one.curve : undefined,
        points: one.markers && one.mark === 'line' ? true : undefined,
        color: splits || splitColors ? undefined : solidColor(one.color, background),
      });
    }),
    palette: splitColors,
    axes: { x: x.options, y: { title: y.title, ...y.options }, y2: series.some((one) => one.right) ? { title: right?.title, ...right?.options } : undefined },
  };
}

/**
 * Lines over other marks on a continuous axis have no value at the others' positions,
 * which would break them there. Fill those in along the line itself.
 */
function bridge(data: Datum[], xField: string, field: string, temporal: boolean): void {
  const position = (row: Datum): number => (temporal ? toTime(row[xField]) : toNumber(row[xField]));
  const own = data.filter((row) => field in row).map((row) => [position(row), toNumber(row[field])] as const).sort((a, b) => a[0] - b[0]);
  for (const row of data) {
    if (field in row) continue;
    const at = position(row);
    const next = own.findIndex(([x]) => x >= at);
    if (next < 1) continue;
    const [[x0, y0], [x1, y1]] = [own[next - 1], own[next]];
    const value = y0 + ((y1 - y0) * (at - x0)) / (x1 - x0);
    if (Number.isFinite(value)) row[field] = value;
  }
}

/** Whether a chart has groups or a ramp for a legend to explain. */
export const isKeyed = ({ type, encoding }: Json): boolean => type === 'pie' || type === 'combo' || either(encoding, 'series', 'color') !== undefined;

/** A chart with its library's own list of colors, where it has groups to give them to and no colors yet. */
export const withColors = (chart: Json, colors: unknown): Json => ({ ...chart, palette: chart.palette ?? (Array.isArray(colors) && isKeyed(chart) && !chart.scheme ? palette(colors) : undefined) });

export interface PieOptions {
  /** What the values measure. */
  measure?: string;
  format?: string;
  colors?: readonly unknown[];
  background?: unknown;
}

/** A pie from its labels and values. */
export function pie(labels: readonly unknown[], values: readonly unknown[], { measure, format, colors, background }: PieOptions): Json {
  const field = columnName(measure, 'value', new Set(['label']));
  return {
    type: 'pie',
    data: values.map((value, i): Datum => ({ label: text(labels[i]) ?? `Slice ${i + 1}`, [field]: value ?? null })),
    encoding: { theta: { field, format }, color: { field: 'label' } },
    palette: colors && palette(colors.slice(0, values.length), background),
  };
}

export interface TreeNode {
  name: string;
  /** Its size, or what it has besides its children. */
  value?: number;
  children?: TreeNode[];
}

/** Everything with a size of its own, with the names on the way to it. */
function leaves(nodes: readonly TreeNode[], above: readonly string[] = []): { path: string[]; value: number | null }[] {
  return nodes.flatMap(({ name, value, children }) => {
    const path = [...above, name];
    return children?.length ? [...(value ? [{ path, value }] : []), ...leaves(children, path)] : [{ path, value: value ?? null }];
  });
}

/** A treemap or sunburst from a tree, one row per leaf. A single root says nothing the chart's total doesn't. */
export function hierarchy(type: 'treemap' | 'sunburst', nodes: readonly TreeNode[]): Json | undefined {
  let roots = nodes;
  while (roots.length === 1 && roots[0].children?.length) roots = roots[0].children;
  const found = leaves(roots);
  const depth = Math.max(0, ...found.map(({ path }) => path.length));
  if (depth === 0) return undefined;
  if (type === 'treemap') {
    const grouped = depth > 1;
    return {
      type,
      data: found.map(({ path, value }): Datum => ({ ...(grouped ? { group: path[0] } : {}), category: path[path.length - 1], value })),
      encoding: { category: { field: 'category' }, value: { field: 'value' }, group: grouped ? { field: 'group' } : undefined },
    };
  }
  const levels = Array.from({ length: depth }, (_, i) => `level ${i + 1}`);
  return {
    type,
    data: found.map(({ path, value }): Datum => ({ ...Object.fromEntries(levels.map((level, i) => [level, path[i] ?? null])), value })),
    levels,
    encoding: { value: { field: 'value' } },
  };
}

/** A radar chart, with a column to tell the series apart when there are several. */
export function radar(series: readonly { name?: string; color?: unknown; values: readonly (readonly [category: unknown, value: unknown])[] }[], options: Json): Json | undefined {
  const split = series.length > 1;
  const names = seriesNames(series);
  const field = split ? 'value' : columnName(series[0]?.name, 'value', new Set(['category']));
  const data = series.flatMap(({ values }, i) => values.map(([category, value], j): Datum => ({
    category: text(category) ?? String(j + 1), ...(split ? { series: names[i] } : {}), [field]: value ?? null,
  })));
  if (data.length === 0) return undefined;
  return {
    type: 'radar',
    data,
    encoding: { category: { field: 'category' }, value: { field }, series: split ? { field: 'series' } : undefined },
    palette: palette(series.map(({ color }) => color)),
    ...options,
  };
}

export interface GridOptions {
  /** What the cells measure. */
  name?: string;
  title?: string;
  format?: string;
  domain?: number[];
  scheme?: string;
  midpoint?: number;
  labels?: unknown;
  /** Whether to leave out the legend. */
  hidden?: boolean;
}

/** A heatmap of cells in reading order, from the top left. */
export function grid(cells: readonly { x: unknown; y: unknown; value: unknown }[], x: PlotAxis, y: PlotAxis, options: GridOptions): Json | undefined {
  const { name, title, format, domain, scheme, midpoint, labels, hidden } = options;
  const taken = new Set<string>();
  const [xField, yField, field] = [columnName(x.name, 'x', taken), columnName(y.name, 'y', taken), columnName(name ?? title, 'value', taken)];
  const data = cells.filter(({ value }) => value !== null && value !== undefined).map((cell): Datum => ({ [xField]: cell.x, [yField]: cell.y, [field]: cell.value }));
  if (data.length === 0) return undefined;
  const channel = (axis: PlotAxis, along: string): Json => {
    const type = axisType(axis, data, along, 'bar');
    const [first, last] = [data[0][along], data[data.length - 1][along]];
    // Numbers and dates start with the smallest by themselves, names with the first.
    const falls = type === 'temporal' ? toTime(first) > toTime(last) : inferType(data, along) === 'quantitative' && toNumber(first) > toNumber(last);
    return { field: along, type, title: axis.title, format: axis.format, scale: falls ? { reverse: true } : undefined };
  };
  return {
    type: 'heatmap',
    data,
    encoding: { x: channel(x, xField), y: channel(y, yField), color: { field, format, scale: domain && { domain } } },
    scheme,
    midpoint: scheme && midpoint,
    labels,
    axes: { x: x.options, y: y.options },
    legend: hidden ? false : legend(undefined, undefined, title),
  };
}

/** Boxes from raw values, or from the five numbers of each when they are `computed` already. */
export function boxes(groups: readonly { category: unknown; series?: string; values: readonly unknown[] }[], x: PlotAxis, y: PlotAxis, computed: boolean, group = 'series'): Json | undefined {
  const taken = new Set<string>();
  const [category, series, measure] = [columnName(x.name, 'category', taken), groups.some((one) => one.series !== undefined) ? columnName(group, 'series', taken) : undefined, columnName(y.name, 'value', taken)];
  const data = groups.flatMap((one) => one.values.map((value): Datum => ({ [category]: one.category, ...(series ? { [series]: one.series } : {}), [measure]: value })));
  if (data.length === 0) return undefined;
  return {
    type: 'box',
    data,
    encoding: { x: { field: category, title: x.title }, y: { field: measure, title: y.title, format: y.format, scale: axisScale(y, data.map((row) => toNumber(row[measure]))) }, series: series && { field: series } },
    whisker: computed ? 'minMax' : undefined,
    axes: { x: x.options, y: y.options },
  };
}

export const PRICES = ['open', 'high', 'low', 'close'] as const;

/** Prices of a period each, and the volume traded when that is known. `even` leaves no gaps for days off. */
export function candlestick(dates: readonly unknown[], prices: Record<(typeof PRICES)[number], readonly unknown[]> & { volume?: readonly unknown[] }, y: PlotAxis, even: boolean, { increase, decrease, ...options }: Json): Json | undefined {
  const { volume } = prices;
  // The bars for the volume are fainter.
  const color = (own: unknown): string | undefined => solidColor(own, undefined, volume ? 2.2 : undefined);
  const data = prices.close.map((_, i): Datum => ({
    date: dates[i] ?? i + 1, ...Object.fromEntries(PRICES.map((price) => [price, prices[price][i] ?? null])), ...(volume ? { volume: volume[i] ?? null } : {}),
  }));
  if (data.length === 0) return undefined;
  return {
    type: 'candlestick',
    data,
    encoding: { x: { field: 'date', type: even || inferType(data, 'date') !== 'temporal' ? 'ordinal' : 'temporal' }, ...Object.fromEntries(PRICES.map((price) => [price, { field: price, format: y.format }])), volume: volume && { field: 'volume' } },
    axes: { y: { title: y.title } },
    increaseColor: color(increase),
    decreaseColor: color(decrease),
    ...options,
  };
}

/** Moving averages drawn over prices, by the days in their names: `MA 20`. */
export const movingAverages = (names: readonly (string | undefined)[]): number[] | undefined => {
  const days = names.map((name) => Number(/\d+/.exec(name ?? '')?.[0])).filter((count) => count > 1);
  return days.length > 0 ? days : undefined;
};

/** Steps up and down, and bars for the levels reached. A single one of those at the end is the chart's own total. */
export function waterfall(steps: readonly { stage: unknown; value: unknown; total?: boolean }[], y: PlotAxis, options: Json): Json | undefined {
  if (steps.length === 0) return undefined;
  const named = steps.map(({ stage, value, total }, i) => ({ stage: text(stage) ?? `Step ${i + 1}`, value: value ?? null, total }));
  const totals = named.filter(({ total }) => total).map(({ stage }) => stage);
  const last = named[named.length - 1];
  const closing = totals.length === 1 && last.total === true;
  return {
    type: 'waterfall',
    data: (closing ? named.slice(0, -1) : named).map(({ stage, value }): Datum => ({ stage, value })),
    encoding: { stage: { field: 'stage' }, value: { field: 'value', title: y.title, format: y.format } },
    totals: totals.length > 0 && !closing ? totals : undefined,
    showTotal: closing ? true : undefined,
    totalLabel: closing && last.stage !== 'Total' ? last.stage : undefined,
    ...options,
  };
}

/** Flows between named nodes. */
export function sankey(links: readonly { source: unknown; target: unknown; value: unknown }[], format?: string): Json | undefined {
  if (links.length === 0) return undefined;
  return { type: 'sankey', data: links.map(({ source, target, value }): Datum => ({ source, target, value })), encoding: { source: { field: 'source' }, target: { field: 'target' }, value: { field: 'value', format } } };
}

/** Stages with what is left at each. */
export function funnel(stages: readonly unknown[], values: readonly unknown[], options: Json, format?: string): Json | undefined {
  if (values.length === 0) return undefined;
  return { type: 'funnel', data: values.map((value, i): Datum => ({ stage: text(stages[i]) ?? `Stage ${i + 1}`, value })), encoding: { stage: { field: 'stage' }, value: { field: 'value', format } }, ...options };
}

/** A tree given as a list of nodes that each name their parent. What a node has comes on top of its children unless it is their `sum`. */
export function treeOf(nodes: readonly { id: unknown; parent: unknown; name: unknown; value?: unknown }[], sum: boolean): TreeNode[] {
  const valued = nodes.some(({ value }) => value !== undefined && value !== null);
  const made = nodes.map(({ id, name, value }) => ({ name: text(name) ?? String(id), value: number(value), children: [] as TreeNode[] }));
  const byId = new Map(nodes.map(({ id }, i) => [toKey(id), made[i]]));
  const roots: TreeNode[] = [];
  nodes.forEach(({ parent }, i) => (byId.get(toKey(parent))?.children ?? roots).push(made[i]));
  for (const node of made) {
    if (node.children.length > 0 && sum) node.value = undefined;
    else if (!valued && node.children.length === 0) node.value = 1;
  }
  return roots;
}
