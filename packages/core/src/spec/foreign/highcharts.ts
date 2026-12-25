/** Highcharts options: series by type, whose defaults are in `plotOptions`, over one or more axes in each direction. */

import type { Datum } from '../../types';
import { toKey, toNumber } from '../../util/data';
import type { Annotation } from '../types';
import {
  boxes, candlestick, funnel, grid, hierarchy, isKeyed, movingAverages, pie, plot, radar, sankey, singlesOut, treeOf, waterfall, withColors, type PlotAxis, type Series, type SeriesPoint,
} from './charts';
import {
  backdrop, compact, dimensions, either, isObject, isoDate, legend, list, nameFrom, number, object, objects, palette, read, schemeOf, solidColor, templateFormat, text, titled, unitFormat, type Drop, type Json,
} from './shared';

/** A series with the defaults of its type, and its path in the original. */
interface Source extends Json {
  type: string;
  path: string;
}

const MARKS: Record<string, Series['mark']> = {
  line: 'line', spline: 'line', pareto: 'line', area: 'area', areaspline: 'area', arearange: 'area', areasplinerange: 'area', column: 'bar', bar: 'bar', columnrange: 'bar', lollipop: 'bar', columnpyramid: 'bar', cylinder: 'bar',
  scatter: 'scatter', bubble: 'scatter',
};
/** Types whose points are an interval, the last two of their values. */
const RANGES = /range$|^errorbar$/;

const DAY_UNITS = ['year', 'month', 'day'];

/** One color, or the first of a gradient. */
const colorFrom = (color: unknown): unknown => (isObject(color) ? read(color, 'stops.0.1') : color);
const nameOf = (item: unknown): string | undefined => (isObject(item) ? text(item.name) : Array.isArray(item) && typeof item[0] === 'string' ? text(item[0]) : undefined);
/** The amount of a point: a number by itself, the last of a list, or a property. */
const amountOf = (item: unknown): unknown => (isObject(item) ? (item.y ?? item.value ?? item.weight) : Array.isArray(item) ? item[item.length - 1] : item);

/** The format of labels such as `{y} °C` or `{point.y:.1f}%`. */
const labelFormat = (label: unknown): string | undefined => templateFormat(read(label, 'format') ?? read(label, 'formatter'));

/** What the labels of points print: their value, or their share of a stack where the template asks for it. */
function pointLabels(label: unknown, normalized: boolean): Json | true {
  const template = String(read(label, 'format') ?? read(label, 'formatter') ?? '');
  // A share is a fraction here, and its format does the multiplying.
  if (template.includes('percentage')) return { content: 'percent', format: `.${/\.(\d)/.exec(template)?.[1] ?? 0}%` };
  const format = labelFormat(label);
  return normalized ? compact({ content: 'value', format }) : format ? { format } : true;
}

class Options {
  readonly inverted: boolean;
  readonly series: Source[];

  constructor(readonly options: Json, readonly drop: Drop) {
    const { chart, plotOptions } = options;
    // Bars by any other library's name are upright.
    const fallback = String(read(chart, 'type') ?? (options.type === 'bar' ? 'column' : options.type) ?? 'line');
    this.series = objects(options.series).map((one, i): Source => {
      const type = String(one.type ?? fallback);
      return { ...object(read(plotOptions, 'series')), ...object(object(plotOptions)[type]), ...one, type, path: Array.isArray(options.series) ? `series[${i}]` : 'series' };
    }).filter(({ visible, isInternal }) => visible !== false && isInternal !== true);
    this.inverted = read(chart, 'inverted') === true || this.series.some(({ type }) => type === 'bar');
  }

  /** One of the axes in a direction, by its place in the list or its id. */
  axis(side: 'x' | 'y', key: unknown = 0): Json {
    const axes = objects(this.options[`${side}Axis`]);
    return object(typeof key === 'string' ? axes.find(({ id }) => id === key) : axes[number(key) ?? 0]);
  }

  describe(side: 'x' | 'y', key: unknown, name: string, lines = true): PlotAxis {
    const axis = this.axis(side, key);
    const { type, title, labels } = axis;
    const named = Array.isArray(axis.categories) || type === 'category';
    const dated = type === 'datetime';
    const end = (at: unknown): unknown => (named ? undefined : dated && typeof at === 'number' ? isoDate(at) : at);
    const format = named || dated ? undefined : labelFormat(labels);
    if (typeof read(labels, 'formatter') === 'function' && format === undefined && !named) this.drop(`${side}Axis.labels.formatter`);
    const here = this.series.filter((one) => (one[`${side}Axis`] ?? 0) === (key ?? 0)).map((one) => one.tooltip).find((own) => either(own, 'valueSuffix', 'valuePrefix') !== undefined);
    const { valuePrefix, valueSuffix, valueDecimals } = object(here ?? this.options.tooltip);
    // Words after a value suit a tooltip, not every label of an axis.
    const unit = String(valueSuffix ?? '').trim().length <= 5;
    const angle = number(read(labels, 'rotation'));
    return {
      name: nameFrom(title, name),
      title: text(title),
      format: format ?? (side === 'y' && !named && unit ? unitFormat(valuePrefix, valueSuffix, undefined, number(valueDecimals)) : undefined),
      type: named ? 'category' : dated ? 'temporal' : undefined,
      min: end(axis.min),
      max: end(axis.max),
      softMin: number(axis.softMin),
      softMax: number(axis.softMax),
      scale: compact({ type: type === 'logarithmic' ? 'log' as const : undefined, reverse: !named && axis.reversed === true ? true : undefined }),
      options: compact({
        show: axis.visible === false ? false : undefined,
        labels: read(labels, 'enabled') === false ? false : undefined,
        grid: lines && side === 'y' && axis.gridLineWidth === 0 ? false : undefined,
        tickValues: Array.isArray(axis.tickPositions) && !named && !dated ? axis.tickPositions.filter((tick): tick is number => typeof tick === 'number') : undefined,
        labelAngle: side === 'x' && angle && !this.inverted ? Math.min(90, Math.abs(angle)) : undefined,
      }),
    };
  }

  /** What a place along the x-axis is called: a category, or the date of a number of milliseconds. */
  placer(one: Json): (at: unknown, i: number) => unknown {
    const { categories, type } = this.axis('x', one.xAxis);
    const names = list(categories).map((name) => text(isObject(name) ? name.name : name));
    const [start, step] = [number(one.pointStart) ?? 0, number(one.pointInterval) ?? 1];
    const unit = DAY_UNITS.indexOf(String(one.pointIntervalUnit));
    return (given, i) => {
      const from = new Date(start);
      const at = given ?? (unit < 0 ? start + i * step : Date.UTC(from.getUTCFullYear() + (unit === 0 ? i * step : 0), from.getUTCMonth() + (unit === 1 ? i * step : 0), from.getUTCDate() + (unit === 2 ? i * step : 0)));
      if (typeof at !== 'number') return at;
      // Stock charts don't say that their axis has dates.
      return names.length > 0 ? (names[at] ?? at) : type === 'datetime' || at > 1e11 ? isoDate(at) : at;
    };
  }

  pointsOf(one: Source): SeriesPoint[] {
    const placed = this.placer(one);
    const ranged = RANGES.test(one.type);
    const named = this.axis('x', one.xAxis).type === 'category';
    return list(one.data).map((item, i): SeriesPoint => {
      if (isObject(item)) {
        const { x, y, low, high, z, name } = item;
        const label = MARKS[one.type] === 'scatter' ? text(name) : undefined;
        return { x: placed(x ?? (named || (typeof name === 'string' && !Array.isArray(this.axis('x', one.xAxis).categories)) ? text(name) : undefined), i), ...(ranged ? { y: low, y2: high } : { y }), size: z, label };
      }
      if (!Array.isArray(item)) return { x: placed(undefined, i), y: item };
      const [first, second, third] = item;
      if (ranged) return item.length > 2 ? { x: placed(first, i), y: second, y2: third } : { x: placed(undefined, i), y: first, y2: second };
      return { x: placed(first, i), y: second, size: one.type === 'bubble' ? third : undefined };
    });
  }

  /** Reference lines and bands of the axes. */
  references(): Annotation[] {
    return (['x', 'y'] as const).flatMap((side) => objects(this.options[`${side}Axis`]).flatMap((axis, index) => {
      const place = side === 'x' ? this.placer({ xAxis: index }) : (at: unknown): unknown => at;
      const right = side === 'y' && (axis.opposite === true || index > 0);
      return [...objects(axis.plotLines), ...objects(axis.plotBands)].map(({ value, from, to, color, label }) => compact({
        axis: side === 'x' ? 'x' as const : undefined, scale: right ? 'right' as const : undefined, ...(value === undefined ? { from: place(from, 0), to: place(to, 0) } : { value: place(value, 0) }), label: text(label), color: solidColor(color),
      }) as Annotation);
    }));
  }
}

type Drawer = (series: readonly Source[], chart: Options) => Json | undefined;

const cartesian: Drawer = (all, chart) => {
  const { options, inverted, drop } = chart;
  const isRight = ({ yAxis }: Json): boolean => chart.axis('y', yAxis).opposite === true || (number(yAxis) ?? 0) > 0;
  const drawable = all.filter(({ type }) => MARKS[type] || type === 'errorbar');
  const own = drawable.filter(({ type }) => type !== 'errorbar' && !/^area.*range$/.test(type));
  // Intervals go with the series they are around.
  const around = new Map<Source, Source>();
  for (const one of drawable.filter((other) => !own.includes(other))) {
    const before = own.filter((other) => !around.has(other) && chart.pointsOf(other).length === chart.pointsOf(one).length);
    const [match] = one.linkedTo === ':previous' ? before.filter((other) => all.indexOf(other) < all.indexOf(one)).slice(-1) : before;
    if (match) around.set(match, one);
    else if (one.type === 'errorbar' || own.length > 0) drop(one.path);
    else own.push(one);
  }
  if (own.length === 0) return undefined;
  const [first] = own;
  const { reversed } = chart.axis('x', first.xAxis);
  // Upright charts start from the left, and those on their side from the top.
  const backwards = inverted && !own.some(({ type }) => type === 'bar') ? reversed === false : reversed === (own.some(({ type }) => type === 'bar') ? false : true);
  let labels: Json | true = true;
  const normalize = own.some(({ stacking }) => stacking === 'percent');
  const series = own.map((one): Series => {
    const { type, stacking, dataLabels, step, marker, path } = one;
    const mark = MARKS[type];
    const edges = around.get(one);
    const interval = edges && new Map(chart.pointsOf(edges).map(({ x, y, y2 }) => [toKey(x), { yMin: y, yMax: y2 }]));
    const points = chart.pointsOf(one).map((point): SeriesPoint => ({ ...point, ...interval?.get(toKey(point.x)) }));
    const tints = list(one.data).map((item) => colorFrom(read(item, 'color')));
    if (own.length === 1 && singlesOut(tints)) points.forEach((point, i) => { point.tint = tints[i] ?? colorFrom(one.color) ?? list(options.colors)[0]; });
    else if (tints.some((tint) => tint !== undefined)) drop(`${path}.data.color`);
    const shown = read(list(dataLabels)[0], 'enabled') === true;
    if (shown && labels === true) labels = pointLabels(list(dataLabels)[0], normalize);
    return {
      name: text(one.name),
      mark,
      points: backwards && MARKS[type] === 'bar' ? points.reverse() : points,
      color: colorFrom(one.color),
      curve: step ? (step === 'center' ? 'step' : step === 'right' ? 'stepBefore' : 'stepAfter') : type.includes('spline') ? 'monotone' : undefined,
      markers: mark === 'line' && read(marker, 'enabled') === true,
      stack: stacking ? String(one.stack ?? '') : undefined,
      right: isRight(one),
      labels: shown,
    };
  });
  const [left, right] = [own.find((one) => !isRight(one)), own.find(isRight)];
  const position = chart.describe('x', first.xAxis, 'x', false);
  const named = position.type === 'category' || own.some((one) => list(one.data).some((item) => nameOf(item) !== undefined && MARKS[one.type] !== 'scatter')) || (position.type === undefined && own.every(({ type }) => MARKS[type] === 'bar'));
  const spec = plot({
    series,
    x: { ...position, name: position.name === 'x' && named ? 'category' : position.name, type: named ? 'category' : position.type },
    y: chart.describe('y', (left ?? first).yAxis, named ? 'value' : 'y'),
    right: right && chart.describe('y', right.yAxis, 'value'),
    horizontal: inverted,
    normalize,
    background: read(options, 'chart.backgroundColor'),
  });
  if (!spec) return undefined;
  if (spec.labels) spec.labels = labels;
  const annotations = chart.references().map((one) => (one.scale === 'right' && spec.type !== 'combo' ? compact({ ...one, scale: undefined }) : one));
  const zooms = either(options, 'chart.zoomType', 'chart.zooming.type') !== undefined && ['line', 'area', 'scatter'].includes(String(spec.type));
  return { ...spec, annotations: annotations.length > 0 ? annotations : undefined, zoom: zooms ? true : undefined };
};

const slices: Drawer = ([one], { options }) => {
  const items = list(one.data).filter((item) => amountOf(item) !== null);
  const given = list(one.colors ?? options.colors);
  const chart = pie(items.map((item, i) => nameOf(item) ?? `Slice ${i + 1}`), items.map(amountOf), { measure: text(one.name), colors: items.map((item, i) => colorFrom(read(item, 'color')) ?? given[i]) });
  const [label] = list(one.dataLabels);
  const template = String(read(label, 'format') ?? '');
  const [name, share] = [/point\.name|\{key\}/.test(template), template.includes('percentage')];
  const content = name ? (share ? 'category-percent' : /[.{](?:y|value)\b/.test(template) ? 'category-value' : 'category') : template && !share ? 'value' : undefined;
  const hole = parseFloat(String(one.innerSize));
  return { ...chart, donut: hole > 0 ? (String(one.innerSize).endsWith('%') ? Math.min(0.95, hole / 100) : true) : undefined, labels: read(label, 'enabled') === false ? false : content && { content } };
};

const cells: Drawer = ([one], chart) => {
  const scale = object(objects(chart.options.colorAxis)[0]);
  const [min, max] = [number(scale.min), number(scale.max)];
  const names = (side: 'x' | 'y'): string[] => list(chart.axis(side).categories).map((name) => text(name) ?? '');
  const [xs, ys] = [names('x'), names('y')];
  const points = list(one.data).map((item) => (isObject(item) ? [item.x, item.y, item.value] : list(item)));
  // Rows climb from the bottom, unless the axis is reversed.
  const down = chart.axis('y').reversed === true ? 1 : -1;
  points.sort((a, b) => down * (toNumber(a[1]) - toNumber(b[1])) || toNumber(a[0]) - toNumber(b[0]));
  const at = (labels: readonly string[], place: unknown): unknown => labels[Number(place)] ?? place;
  const [label] = list(one.dataLabels);
  const format = labelFormat(label);
  const colors = list(scale.stops).map((stop) => list(stop)[1]);
  return grid(points.map(([x, y, value]) => ({ x: at(xs, x), y: at(ys, y), value })), chart.describe('x', 0, 'x', false), chart.describe('y', 0, 'y', false), {
    name: text(one.name), domain: min !== undefined && max !== undefined && min < max ? [min, max] : undefined, scheme: schemeOf(colors.length > 0 ? colors : [scale.minColor, scale.maxColor]), labels: read(label, 'enabled') === true ? (format ? { format } : true) : undefined,
  });
};

const candles: Drawer = (series, chart) => {
  const one = series.find(({ type }) => type === 'candlestick' || type === 'ohlc')!;
  const rows = list(one.data).map((item) => (isObject(item) ? [item.x, item.open, item.high, item.low, item.close] : list(item)));
  const placed = chart.placer(one);
  const [open, high, low, close] = [1, 2, 3, 4].map((column) => rows.map((row) => (row.length > 4 ? row[column] : row[column - 1])));
  const volume = series.find(({ type }) => type === 'column');
  const averages = movingAverages(series.filter(({ type }) => MARKS[type] === 'line').map(({ name }) => text(name)));
  const dates = rows.map((row, i) => placed(row.length > 4 ? row[0] : undefined, i));
  return candlestick(dates, { open, high, low, close, volume: volume && list(volume.data).map((item) => amountOf(item)) }, chart.describe('y', one.yAxis, 'price'), chart.axis('x', one.xAxis).type !== 'datetime', {
    style: one.type === 'ohlc' ? 'ohlc' : undefined, movingAverages: averages, increase: one.upColor, decrease: one.color,
  });
};

const spreads: Drawer = (all, chart) => {
  const series = all.filter(({ type }) => type === 'boxplot');
  return boxes(series.flatMap((one) => {
    const placed = chart.placer(one);
    return list(one.data).map((item, i) => {
      const values = isObject(item) ? ['low', 'q1', 'median', 'q3', 'high'].map((name) => item[name]) : list(item).slice(-5);
      return { category: nameOf(item) ?? placed(isObject(item) ? item.x : undefined, i), series: series.length > 1 ? text(one.name) : undefined, values };
    });
  }), chart.describe('x', 0, 'category', false), chart.describe('y', 0, 'value'), true);
};

const steps: Drawer = ([one], chart) => {
  const placed = chart.placer(one);
  let level = 0;
  return waterfall(list(one.data).map((item, i) => {
    const total = read(item, 'isSum') === true || read(item, 'isIntermediateSum') === true;
    const value = amountOf(item);
    if (!total) level += toNumber(value) || 0;
    return { stage: nameOf(item) ?? placed(undefined, i), value: total ? level : value, total };
  }), chart.describe('y', one.yAxis, 'value'), { increaseColor: solidColor(one.upColor), decreaseColor: solidColor(one.color) });
};

const flows: Drawer = ([one]) => sankey(list(one.data).map((item) => {
  const keys = list(one.keys).length > 0 ? list(one.keys).map(String) : ['from', 'to', 'weight'];
  const at = (key: string): unknown => (isObject(item) ? item[key] : list(item)[keys.indexOf(key)]);
  return { source: at('from'), target: at('to'), value: at('weight') ?? 1 };
}));

const network: Drawer = (series, chart) => {
  const spec = flows(series, chart);
  if (!spec) return undefined;
  const { source, target } = object(spec.encoding);
  return { ...spec, type: 'network', data: (spec.data as Datum[]).map((row) => ({ source: row.source, target: row.target })), encoding: { source, target } };
};

const branches: Drawer = ([one]) => {
  const items = list(one.data).map((item) => (isObject(item) ? { id: item.id ?? item.name, parent: item.parent, name: item.name, value: item.value } : { id: list(item)[0], parent: undefined, name: list(item)[0], value: list(item)[1] }));
  return hierarchy(one.type === 'sunburst' ? 'sunburst' : 'treemap', treeOf(items, true));
};

/** One value on a dial, or a ring for each of several. */
const dials: Drawer = (series, chart) => {
  const axis = chart.axis('y');
  const max = number(axis.max) ?? 100;
  const { format } = chart.describe('y', 0, 'value');
  const { data, name, dataLabels } = series[0];
  if (series.length > 1) return { type: 'radialBar', data: series.map((one, i) => ({ category: text(one.name) ?? `Series ${i + 1}`, value: amountOf(list(one.data)[0]) ?? null })), encoding: { category: { field: 'category' }, value: { field: 'value', format } }, max };
  const value = number(amountOf(list(data)[0]));
  if (value === undefined) return undefined;
  const min = number(axis.min) ?? 0;
  // Bands leave their colors to the arc, whether they are given by limits or as stops between 0 and 1.
  const bands = objects(axis.plotBands).map(({ to, color }) => compact({ to: number(to) ?? max, color: solidColor(color) })).sort((a, b) => a.to - b.to);
  const stops = list(axis.stops).filter(Array.isArray).map(([stop, color]) => compact({ to: min + Number(stop) * (max - min), color: solidColor(color) }));
  const zones = bands.length > 0 ? bands : stops;
  return { type: 'gauge', value, min: min || undefined, max, label: text(name) ?? text(axis.title), format: labelFormat(list(dataLabels)[0]) ?? format, bands: zones.length > 0 ? zones : undefined };
};

/** Bars between two dates or numbers, with a lane for each category. */
const schedule: Drawer = (series, chart) => {
  const lanes = list(chart.axis('y').categories).map((name) => text(name));
  const split = series.length > 1;
  const date = (at: unknown): unknown => (typeof at === 'number' ? isoDate(at) : at);
  const partial = series.some((one) => objects(one.data).some((item) => (item.partialFill ?? item.completed) !== undefined));
  const data = series.flatMap((one) => objects(one.data).map((item): Datum => {
    const done = item.partialFill ?? item.completed;
    return { task: lanes[Number(item.y)] ?? text(item.name) ?? null, ...(split ? { group: text(one.name) ?? null } : {}), start: date(item.x ?? item.start) ?? null, end: date(item.x2 ?? item.end) ?? null, ...(partial ? { progress: read(done, 'amount') ?? done ?? null } : {}) };
  }));
  if (data.length === 0) return undefined;
  return { type: 'gantt', data, encoding: { task: { field: 'task' }, start: { field: 'start', type: 'temporal' }, end: { field: 'end', type: 'temporal' }, group: split ? { field: 'group' } : undefined, progress: partial ? { field: 'progress' } : undefined } };
};

/** Bars that count the values of another series. */
const counts: Drawer = (series, { series: all }) => {
  const [one] = series.filter(({ type }) => type === 'histogram');
  const base = all.find((other, i) => other !== one && (other.id === one.baseSeries || i === one.baseSeries));
  const data = list(base?.data).map((item): Datum => ({ value: isObject(item) ? item.y : Array.isArray(item) ? item[1] : item }));
  return data.length > 0 ? { type: 'histogram', data, encoding: { x: { field: 'value' } } } : undefined;
};

const target: Drawer = ([one], chart) => {
  const [item] = objects(one.data);
  const ranges = objects(chart.axis('y').plotBands).map(({ to }) => number(to)).filter((to): to is number => to !== undefined && to < 1e6);
  return item && { type: 'bullet', value: item.y, target: item.target, ranges: ranges.length > 0 ? ranges : undefined, label: text(list(chart.axis('x').categories)[0]) ?? text(one.name), format: chart.describe('y', 0, 'value').format };
};

const stages: Drawer = ([one], { options }) => {
  const items = list(one.data);
  return funnel(items.map(nameOf), items.map(amountOf), { palette: palette(list(one.colors ?? options.colors).slice(0, items.length)) });
};

const DRAWERS: Record<string, Drawer> = {
  pie: slices, variablepie: slices, heatmap: cells, candlestick: candles, ohlc: candles, boxplot: spreads, waterfall: steps, sankey: flows, dependencywheel: flows, networkgraph: network, treemap: branches, sunburst: branches, gauge: dials, solidgauge: dials,
  xrange: schedule, gantt: schedule, histogram: counts, bullet: target,
  funnel: stages, pyramid: stages,
  packedbubble: (series) => hierarchy('treemap', series.map((one) => ({ name: text(one.name) ?? '', children: objects(one.data).map(({ name, value }) => ({ name: text(name) ?? '', value: number(value) })) }))),
};


/** Lines around a center, or wedges for columns. */
const round: Drawer = (series, chart) => {
  const wedges = MARKS[series[0].type] === 'bar';
  const shown = wedges ? series.slice(0, 1) : series;
  if (wedges) series.slice(1).forEach(({ path }) => chart.drop(path));
  const { min, max } = chart.axis('y');
  const spec = radar(shown.map((one) => ({ name: text(one.name), color: colorFrom(one.color), values: chart.pointsOf(one).map(({ x, y }) => [x, y] as const) })), {
    min: number(min) || undefined, max: number(max), fill: !wedges && series.every(({ type }) => MARKS[type] !== 'area') ? false : undefined,
  });
  return spec && wedges ? { ...spec, type: 'radialBar', layout: 'polar', min: undefined, palette: undefined } : spec;
};

export function translateHighcharts(options: Json, drop: Drop): Json | undefined {
  const chart = new Options(options, drop);
  const { series } = chart;
  const lead = series.find(({ type }) => DRAWERS[type]);
  // A pie in the corner of other marks repeats what they show.
  const plotted = series.filter(({ type }) => MARKS[type]);
  const isRound = read(options, 'chart.polar') === true && plotted.length > 0;
  const drawer = isRound ? round : lead && !(MARKS[series[0].type] && lead.type === 'pie') ? DRAWERS[lead.type] : plotted.length > 0 ? cartesian : undefined;
  const members = drawer === cartesian || isRound ? series.filter(({ type }) => MARKS[type] || type === 'errorbar') : drawer === candles || drawer === counts ? series : series.filter(({ type }) => type === lead?.type);
  const spec = drawer?.(members, chart);
  if (!spec) return undefined;
  if (drawer !== counts) series.filter((one) => !members.includes(one)).forEach(({ path }) => drop(path));
  if (drawer === slices) members.slice(1).forEach(({ path }) => drop(path));
  if (objects(read(options, 'drilldown.series')).length > 0) drop('drilldown');
  if (typeof read(options, 'tooltip.formatter') === 'function') drop('tooltip.formatter');

  const { enabled, align, verticalAlign, layout } = object(options.legend);
  const side = align === 'left' || align === 'right' ? (layout === 'vertical' ? align : undefined) : verticalAlign === 'bottom' ? 'bottom' : undefined;
  const { width, height, backgroundColor } = object(options.chart);
  return withColors({
    ...spec,
    title: titled(options.title, read(options, 'subtitle.text')),
    description: text(either(options, 'accessibility.description', 'chart.description')),
    legend: spec.legend ?? (isKeyed(spec) && spec.type !== 'heatmap' ? legend(enabled, side, read(options, 'legend.title.text')) : undefined),
    dimensions: dimensions(width, height),
    ...backdrop(backgroundColor),
  }, options.colors);
}
