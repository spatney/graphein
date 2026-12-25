/** ECharts options: series by type over shared axes, with their values in lists of their own or in a common `dataset`. */

import type { Datum } from '../../types';
import { toDate, toKey, toNumber } from '../../util/data';
import type { Annotation } from '../types';
import {
  boxes, candlestick, funnel, grid, hierarchy, isKeyed, movingAverages, pie, plot, radar, sankey, singlesOut, withColors, type PlotAxis, type Series, type SeriesPoint, type TreeNode,
} from './charts';
import { page, rowsOfTiles } from './page';
import {
  backdrop, compact, either, isObject, isoDate, isUnique, legend, list, nameFrom, number, object, objects, palette, read, schemeOf, templateFormat, text, titled, type Drop, type Json,
} from './shared';

/** A series, with its path in the original. */
type Source = Json & { path: string };

const MARKS: Record<string, Series['mark']> = { line: 'line', bar: 'bar', pictorialBar: 'bar', scatter: 'scatter', effectScatter: 'scatter' };
const ON_AXES = /^(?:line|bar|pictorialBar|scatter|effectScatter|candlestick|boxplot|heatmap)$/;

/** A value without the options that may be wrapped around it. A dash stands for a missing one. */
function bare(item: unknown): unknown {
  const value = isObject(item) && !(item instanceof Date) ? item.value : item;
  return value === '-' ? null : value;
}

const labelOf = (item: unknown): string | undefined => (isObject(item) ? text(item.name) : undefined);

const transpose = (rows: readonly unknown[][]): unknown[][] => list(rows[0]).map((_, i) => rows.map((row) => row[i]));

/** A dataset as named columns, whichever of its forms it has. */
interface Sheet {
  fields: string[];
  rows: unknown[][];
}

function sheetOf(options: Json, { datasetIndex, seriesLayoutBy }: Json): Sheet | undefined {
  const sets = objects(options.dataset);
  const set = object(sets[number(datasetIndex) ?? 0]);
  const source = set.source ?? sets[0]?.source;
  const named = list(set.dimensions).map((one) => text(isObject(one) ? one.name : one) ?? '');
  if (isObject(source)) return { fields: Object.keys(source), rows: transpose(Object.values(source).map(list)) };
  if (!Array.isArray(source) || source.length === 0) return undefined;
  if (source.every(isObject)) {
    const fields = named.length > 0 ? named : [...new Set(source.slice(0, 20).flatMap(Object.keys))];
    return { fields, rows: source.map((row: Json) => fields.map((field) => row[field])) };
  }
  const cells = seriesLayoutBy === 'row' ? transpose(source.map(list)) : source.map(list);
  const headed = named.length === 0 && set.sourceHeader !== false && cells[0].every((cell) => typeof cell === 'string' || cell === null);
  return { fields: cells[0].map((cell, i) => (headed ? text(cell) : named[i]) ?? `Column ${i + 1}`), rows: headed ? cells.slice(1) : cells };
}

/** The column that an `encode` entry names or counts. */
function columnAt({ fields }: Sheet, key: unknown, otherwise: number): number {
  const [first] = list(key);
  const at = typeof first === 'string' ? fields.indexOf(first) : (number(first) ?? -1);
  return at >= 0 ? at : otherwise;
}

/** One color, or the first of a gradient. */
function colorFrom(color: unknown): unknown {
  return isObject(color) ? read(color, 'colorStops.0.color') : color;
}
const colorOf = (one: Json): unknown => colorFrom(either(one, 'itemStyle.color', 'lineStyle.color', 'areaStyle.color', 'color'));

/** Whether a series only holds up the ones stacked on it. */
const isHidden = (one: Json): boolean => /^transparent$|,\s*0\)$/.test(String(colorOf(one))) || [read(one, 'itemStyle.opacity'), read(one, 'lineStyle.opacity')].includes(0);

/** What the labels of parts of a whole say, by the letters of their template: `{b}` is the name, `{c}` the value and `{d}` the share. */
function partLabels({ label }: Json): unknown {
  if (read(label, 'show') === false) return false;
  const template = read(label, 'formatter');
  const [name, value, share] = ['b', 'c', 'd'].map((letter) => typeof template === 'string' && template.includes(`{${letter}}`));
  const content = name ? (share ? 'category-percent' : value ? 'category-value' : 'category') : value ? 'value' : undefined;
  return content && { content };
}

class Options {
  constructor(readonly options: Json, readonly drop: Drop) {}

  /** One of the axes in a direction, by its place in the list. */
  axis(side: 'x' | 'y', index: unknown = 0): Json {
    return object(objects(this.options[`${side}Axis`])[number(index) ?? 0]);
  }

  /** The number format of a template, noting a function that is more than one. */
  format(owner: unknown, path: string): string | undefined {
    const formatter = read(owner, 'formatter');
    const own = templateFormat(formatter);
    if (typeof formatter === 'function' && own === undefined) this.drop(path);
    return own;
  }

  describe(side: 'x' | 'y', index: unknown, name: string, lines = true): PlotAxis {
    const axis = this.axis(side, index);
    const { type, axisLabel } = axis;
    const named = type === 'category';
    const rotate = number(read(axisLabel, 'rotate'));
    const [min, max] = [axis.min, axis.max].map((end) => (!named && (typeof end === 'number' || (typeof end === 'string' && toDate(end) !== null)) ? end : undefined));
    return {
      name: nameFrom(axis.name, name),
      title: text(axis.name),
      format: named || type === 'time' ? undefined : this.format(axisLabel, `${side}Axis.axisLabel.formatter`),
      type: named ? 'category' : type === 'time' ? 'temporal' : undefined,
      min,
      max,
      scale: compact({ type: type === 'log' ? 'log' as const : undefined, base: type === 'log' && axis.logBase !== 10 ? number(axis.logBase) : undefined, reverse: !named && axis.inverse === true ? true : undefined }),
      options: compact({
        show: axis.show === false ? false : undefined,
        labels: read(axisLabel, 'show') === false ? false : undefined,
        grid: lines && !named && read(axis, 'splitLine.show') === false ? false : undefined,
        labelAngle: side === 'x' && rotate ? Math.min(90, Math.abs(rotate)) : undefined,
      }),
    };
  }

  /** Categories of an axis, by the place its values count from. */
  categories(side: 'x' | 'y', index: unknown): string[] {
    return list(this.axis(side, index).data).map((one) => text(bare(one)) ?? '');
  }

  /** Whether the categories of an axis run against the reading order: they climb from the bottom there. */
  isBackwards(side: 'x' | 'y', index?: unknown): boolean {
    return (this.axis(side, index).inverse === true) !== (side === 'y');
  }
}

/** A mean, median or extreme that a mark asks for by name. */
function statistic(type: unknown, points: readonly SeriesPoint[]): number | undefined {
  const values = points.map(({ y }) => toNumber(y)).filter(Number.isFinite).sort((a, b) => a - b);
  if (values.length === 0) return undefined;
  const middle = values.length >> 1;
  const found: Record<string, number> = {
    average: values.reduce((sum, value) => sum + value, 0) / values.length, median: values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2, min: values[0], max: values[values.length - 1],
  };
  const value = found[String(type)];
  return value === undefined ? undefined : Number(value.toPrecision(6));
}

/** Lines and areas that a series marks. The axis they are on is the value axis unless the chart has it the other way. */
function marksOf(one: Source, points: readonly SeriesPoint[], sideways: boolean, right: boolean, drop: Drop): Annotation[] {
  const made: Annotation[] = [];
  const across = sideways ? 'xAxis' : 'yAxis';
  const placeOf = (mark: unknown): { onValue: boolean; at: unknown } | undefined => {
    if (!isObject(mark)) return undefined;
    const at = mark[across] ?? statistic(mark.type, points);
    return at !== undefined ? { onValue: true, at } : mark.xAxis !== undefined || mark.yAxis !== undefined ? { onValue: false, at: mark.xAxis ?? mark.yAxis } : undefined;
  };
  for (const [kind, marks] of [['markLine', list(read(one.markLine, 'data'))], ['markArea', list(read(one.markArea, 'data'))]] as const) {
    marks.forEach((mark, i) => {
      const [from, to] = Array.isArray(mark) ? mark.map(placeOf) : [placeOf(mark)];
      if (!from || (Array.isArray(mark) && !to)) {
        drop(`${one.path}.${kind}.data[${i}]`);
        return;
      }
      const [first] = list(mark);
      const template = either(first, 'label.formatter') ?? either(one, `${kind}.label.formatter`);
      const label = text(read(first, 'name')) ?? (typeof template === 'string' && !template.includes('{') ? text(template) : undefined);
      made.push(compact({ axis: from.onValue ? undefined : 'x' as const, scale: right && from.onValue ? 'right' as const : undefined, ...(to ? { from: from.at, to: to.at } : { value: from.at }), label }) as Annotation);
    });
  }
  return made;
}

type Drawer = (series: readonly Source[], chart: Options) => Json | undefined;

const cartesian: Drawer = (all, chart) => {
  const { options, drop } = chart;
  const sources = all.filter(({ type }) => MARKS[String(type ?? 'line')]);
  const [{ xAxisIndex, yAxisIndex }] = sources;
  const sideways = chart.axis('y', yAxisIndex).type === 'category' && chart.axis('x', xAxisIndex).type !== 'category';
  const [along, across] = sideways ? (['y', 'x'] as const) : (['x', 'y'] as const);
  const placeIndex = sideways ? yAxisIndex : xAxisIndex;
  const placeAxis = chart.axis(along, placeIndex);
  const categories = chart.categories(along, placeIndex);
  // Pairs bring their own places, which are numbers on an axis that doesn't say otherwise.
  const paired = sources.some(({ data }) => Array.isArray(bare(list(data)[0])));
  const named = placeAxis.type === 'category' || categories.length > 0 || (placeAxis.type === undefined && !paired);
  const placed = (at: unknown): unknown => {
    if (named) return typeof at === 'number' ? (categories[at] ?? at) : text(at);
    return placeAxis.type === 'time' && typeof at === 'number' ? isoDate(at) : at;
  };
  let place = 'category';
  const visual = objects(options.visualMap)[0];
  const shaded = visual && sources.length === 1 && MARKS[String(sources[0].type)] === 'scatter' ? visual : undefined;
  if (visual && !shaded) drop('visualMap');

  const pointsOf = (one: Source, i: number): { name?: string; points: SeriesPoint[] } => {
    const sheet = one.data === undefined ? sheetOf(options, one) : undefined;
    if (sheet) {
      const at = columnAt(sheet, read(one.encode, along), 0);
      const value = columnAt(sheet, read(one.encode, across), Math.min(i + 1, sheet.fields.length - 1));
      place = sheet.fields[at];
      return { name: sheet.fields[value], points: sheet.rows.map((row) => ({ x: placed(row[at]), y: row[value] === '-' ? null : row[value] })) };
    }
    const scattered = MARKS[String(one.type)] === 'scatter';
    // Which part of each value a point's color or size comes from; both follow the position by default.
    const third = number(shaded?.dimension) ?? 2;
    const sized = scattered && one.symbolSize !== undefined && typeof one.symbolSize !== 'number' && !Array.isArray(one.symbolSize);
    const own = list(one.data).map((item) => read(item, 'itemStyle.color'));
    const tinted = sources.length === 1 && !scattered && singlesOut(own);
    if (!tinted && own.some((color) => color !== undefined)) drop(`${one.path}.data.itemStyle`);
    return {
      points: list(one.data).map((item, j): SeriesPoint => {
        const value = bare(item);
        const tint = tinted ? colorFrom(read(item, 'itemStyle.color')) ?? colorOf(one) ?? list(options.color)[0] : undefined;
        if (!Array.isArray(value)) return { x: named ? (categories[j] ?? labelOf(item) ?? j + 1) : j, y: value, tint };
        const [x, y] = sideways ? [value[1], value[0]] : value;
        return { x: placed(x), y: y === '-' ? null : y, size: sized ? value[2] : undefined, color: shaded ? value[third] : undefined, label: scattered ? labelOf(item) : undefined };
      }),
    };
  };

  const annotations: Annotation[] = [];
  let extremes = false;
  let format: string | undefined;
  const right = (one: Json): boolean => {
    const index = one[`${across}AxisIndex`];
    return chart.axis(across, index).position === 'right' || (number(index) ?? 0) > 0;
  };
  const series = sources.map((one, i): Series & { source: Source } => {
    const { path, type, areaStyle, stack, smooth, step, showSymbol, symbol, label } = one;
    const { name, points } = pointsOf(one, i);
    const mark = MARKS[String(type ?? 'line')] === 'line' && isObject(areaStyle) ? 'area' : MARKS[String(type ?? 'line')];
    annotations.push(...marksOf(one, points, sideways, right(one), drop));
    extremes ||= objects(read(one.markPoint, 'data')).some((mark) => mark.type === 'max' || mark.type === 'min');
    if (read(label, 'show') === true) format ??= chart.format(label, `${path}.label.formatter`);
    return {
      source: one,
      name: text(one.name) ?? name,
      mark,
      points: chart.isBackwards(along, placeIndex) && named ? points.reverse() : points,
      color: colorOf(one),
      curve: step ? (step === 'end' ? 'stepAfter' : step === 'middle' ? 'step' : 'stepBefore') : smooth ? 'monotone' : undefined,
      markers: mark === 'line' && (showSymbol === true || (typeof symbol === 'string' && symbol !== 'none')),
      stack: stack === undefined || stack === null || stack === false ? undefined : String(stack),
      right: right(one),
      labels: read(label, 'show') === true,
    };
  });

  // An invisible series lifts what is stacked on it off the axis, as long as that is one thing at each place.
  const floating = series.filter(({ source, stack }) => stack !== undefined && isHidden(source)).filter((base) => {
    const above = series.filter((one) => one !== base && one.stack === base.stack);
    const lifted = above.map(({ points }) => points.filter(({ y }) => Number.isFinite(toNumber(y))));
    if (lifted.length === 0 || !isUnique(lifted.flat().map(({ x }) => x))) return false;
    const floor = new Map(base.points.map(({ x, y }) => [toKey(x), toNumber(y)]));
    above.forEach((one, i) => {
      one.points = lifted[i].map((point) => {
        const low = floor.get(toKey(point.x)) ?? 0;
        return { ...point, y: low, y2: low + toNumber(point.y), label: one.labels ? point.y : undefined };
      });
      one.stack = undefined;
      one.labels = false;
      if (one.mark === 'line') one.mark = 'area';
    });
    return true;
  });
  const drawn = series.filter((one) => !floating.includes(one));
  const other = drawn.find((one) => one.right)?.source[`${across}AxisIndex`];
  const spec = plot({
    series: drawn,
    x: { ...chart.describe(along, placeIndex, named ? place : 'x', drawn.every(({ mark }) => mark !== 'bar')), type: named ? 'category' : placeAxis.type === 'time' ? 'temporal' : undefined },
    y: chart.describe(across, sources.find((one) => !right(one))?.[`${across}AxisIndex`], named ? 'value' : 'y'),
    right: other === undefined ? undefined : chart.describe(across, other, 'value'),
    horizontal: sideways,
    background: options.backgroundColor,
    names: { color: text(shaded?.text) ?? text(shaded?.name), label: floating.length > 0 ? 'amount' : undefined },
  });
  if (!spec) return undefined;
  if (shaded) {
    const [min, max] = [number(shaded.min), number(shaded.max)];
    const { color } = object(spec.encoding);
    if (isObject(color) && min !== undefined && max !== undefined) color.scale = { domain: [min, max] };
    spec.scheme = schemeOf(either(shaded, 'inRange.color', 'color'));
  }
  if (spec.labels && format) spec.labels = { format };
  const simple = ['line', 'area', 'scatter'].includes(String(spec.type));
  return {
    ...spec,
    insights: extremes && ['line', 'area', 'bar'].includes(String(spec.type)) ? true : undefined,
    annotations: annotations.length > 0 ? annotations : undefined,
    zoom: list(options.dataZoom).length > 0 && simple ? true : undefined,
  };
};

/** Bars around a center: rings when the values run along the angle, wedges when they run outwards. */
const rings: Drawer = ([one, ...others], { options, drop }) => {
  others.forEach(({ path }) => drop(path));
  const [radius, angle] = [objects(options.radiusAxis)[0], objects(options.angleAxis)[0]];
  const wedges = angle?.type === 'category';
  const names = list((wedges ? angle : radius)?.data).map((name) => text(bare(name)));
  const data = list(one.data).map((item, i): Datum => ({ category: names[i] ?? labelOf(item) ?? String(i + 1), value: bare(item) }));
  return { type: 'radialBar', data, encoding: { category: { field: 'category' }, value: { field: 'value' } }, layout: wedges ? 'polar' : undefined, max: number((wedges ? radius : angle)?.max) };
};

const slices: Drawer = ([one], { options, drop }) => {
  const sheet = one.data === undefined ? sheetOf(options, one) : undefined;
  const items = sheet
    ? sheet.rows.map((row) => ({ name: row[columnAt(sheet, read(one.encode, 'itemName'), 0)], value: row[columnAt(sheet, read(one.encode, 'value'), 1)] }))
    : list(one.data).map((item) => ({ name: labelOf(item), value: bare(item), color: read(item, 'itemStyle.color') }));
  if (items.length === 0) return undefined;
  const given = list(options.color ?? one.color);
  const colors = items.map((item, i) => (item as Json).color ?? given[i]);
  const chart = pie(items.map(({ name }) => name), items.map(({ value }) => value), { measure: text(one.name), colors });
  const [inner, outer] = list(one.radius).length > 1 ? list(one.radius).map((size) => parseFloat(String(size))) : [0, 1];
  if (one.roseType) {
    const { theta, color } = object(chart.encoding);
    return { ...chart, type: 'radialBar', layout: 'polar', encoding: { category: color, value: theta } };
  }
  if (typeof read(one, 'label.formatter') === 'function') drop(`${one.path}.label.formatter`);
  return { ...chart, donut: inner > 0 && outer > inner ? Math.round((inner / outer) * 100) / 100 || true : undefined, labels: partLabels(one) };
};

/** Lines over axes with limits of their own, which only compare as shares of those. */
const spokes: Drawer = (series, { options }) => {
  const indicators = objects(read(objects(options.radar)[0], 'indicator'));
  const limits = indicators.map(({ max }) => number(max));
  const same = limits.every((max) => max === limits[0]);
  const lines = series.flatMap((one) => objects(one.data).map((item) => ({ name: text(item.name) ?? text(one.name), color: colorOf(item), filled: (item.areaStyle ?? one.areaStyle) !== undefined, values: list(item.value) })));
  const chart = radar(lines.map(({ values, ...line }) => ({ ...line, values: values.map((value, i) => [indicators[i]?.name ?? indicators[i]?.text, same || !limits[i] ? value : Number((toNumber(value) / limits[i]).toPrecision(4))] as const) })), {
    max: same ? limits[0] : 1, fill: lines.some(({ filled }) => filled) ? undefined : false,
  });
  const { value } = object(chart?.encoding);
  if (!same && isObject(value)) value.format = '.0%';
  return chart;
};

const cells: Drawer = ([one], chart) => {
  const { options } = chart;
  const visual = object(objects(options.visualMap)[0]);
  const [min, max] = [number(visual.min), number(visual.max)];
  const shade = { scheme: schemeOf(either(visual, 'inRange.color', 'color')), domain: min !== undefined && max !== undefined && min < max ? [min, max] : undefined };
  const values = list(one.data).map(bare).filter(Array.isArray);
  if (one.coordinateSystem === 'calendar') {
    const data = values.map(([date, value]): Datum => ({ date: typeof date === 'number' ? isoDate(date) : date, value }));
    return data.length > 0 ? { type: 'calendarHeatmap', data, encoding: { date: { field: 'date', type: 'temporal' }, color: { field: 'value', scale: shade.domain && { domain: shade.domain } } }, scheme: shade.scheme } : undefined;
  }
  const [xs, ys] = [chart.categories('x', one.xAxisIndex), chart.categories('y', one.yAxisIndex)];
  const at = (names: readonly string[], place: unknown): number => (typeof place === 'number' ? place : names.indexOf(String(place)));
  const [right, down] = [chart.isBackwards('x', one.xAxisIndex) ? -1 : 1, chart.isBackwards('y', one.yAxisIndex) ? -1 : 1];
  const sorted = [...values].sort((a, b) => down * (at(ys, a[1]) - at(ys, b[1])) || right * (at(xs, a[0]) - at(xs, b[0])));
  const { label } = one;
  const format = chart.format(label, `${one.path}.label.formatter`);
  return grid(sorted.map(([x, y, value]) => ({ x: typeof x === 'number' ? (xs[x] ?? x) : x, y: typeof y === 'number' ? (ys[y] ?? y) : y, value: value === '-' ? null : value })), chart.describe('x', one.xAxisIndex, 'x', false), chart.describe('y', one.yAxisIndex, 'y', false), {
    ...shade, name: text(one.name), labels: read(label, 'show') === true ? (format ? { format } : true) : undefined,
  });
};

/** Prices as open, close, low and high, with the volume and moving averages of other series. */
const candles: Drawer = (series, chart) => {
  const one = series.find(({ type }) => type === 'candlestick')!;
  const sheet = one.data === undefined ? sheetOf(chart.options, one) : undefined;
  const rows = sheet ? sheet.rows : list(one.data).map((item) => list(bare(item)));
  const at = sheet ? ['open', 'close', 'lowest', 'highest'].map((_, i) => columnAt(sheet, list(read(one.encode, 'y'))[i], i + 1)) : rows[0]?.length > 4 ? [1, 2, 3, 4] : [0, 1, 2, 3];
  const [open, close, low, high] = at.map((column) => rows.map((row) => row[column]));
  const days = chart.categories('x', one.xAxisIndex);
  const dates = days.length > 0 ? days : rows.map(([date]) => (typeof date === 'number' ? isoDate(date) : date));
  const volume = series.find(({ type }) => type === 'bar');
  const lines = series.filter(({ type }) => type === 'line');
  const averages = movingAverages(lines.map(({ name }) => text(name)));
  if (!averages) lines.forEach(({ path }) => chart.drop(path));
  return candlestick(dates, { open, high, low, close, volume: volume && list(volume.data).map((item) => { const value = bare(item); return Array.isArray(value) ? value[1] : value; }) }, chart.describe('y', one.yAxisIndex, 'price'), chart.axis('x', one.xAxisIndex).type !== 'time', {
    movingAverages: averages, increase: read(one, 'itemStyle.color'), decrease: read(one, 'itemStyle.color0'),
  });
};

const spreads: Drawer = (all, chart) => {
  const series = all.filter(({ type }) => type === 'boxplot');
  const [{ xAxisIndex, yAxisIndex }] = series;
  const sideways = chart.axis('y', yAxisIndex).type === 'category';
  const [along, across] = sideways ? (['y', 'x'] as const) : (['x', 'y'] as const);
  const names = chart.categories(along, sideways ? yAxisIndex : xAxisIndex);
  // Without data of their own, the boxes sum up rows of raw values in the first dataset.
  const raw = series.every(({ data }) => data === undefined);
  const groups = series.flatMap((one) => (raw ? list(read(objects(chart.options.dataset)[0], 'source')) : list(one.data)).map((item, i) => ({
    category: names[i] ?? labelOf(item) ?? String(i + 1), series: series.length > 1 ? text(one.name) : undefined, values: list(bare(item)).slice(raw ? 0 : -5),
  })));
  return boxes(groups, chart.describe(along, 0, 'category', false), chart.describe(across, 0, 'value'), !raw);
};

const stages: Drawer = ([one], { options }) => {
  const items = list(one.data).map((item) => ({ name: labelOf(item), value: bare(item) }));
  const direction = one.sort === 'none' ? 0 : one.sort === 'ascending' ? 1 : -1;
  items.sort((a, b) => direction * (toNumber(a.value) - toNumber(b.value)));
  return funnel(items.map(({ name }) => name), items.map(({ value }) => value), { palette: palette(list(options.color).slice(0, items.length)) });
};

const dial: Drawer = ([one], chart) => {
  const [item, ...others] = list(one.data);
  if (others.length > 0) chart.drop(`${one.path}.data[1]`);
  const value = number(bare(item));
  if (value === undefined) return undefined;
  const [min, max] = [number(one.min) ?? 0, number(one.max) ?? 100];
  const stops = list(read(one, 'axisLine.lineStyle.color')).filter(Array.isArray);
  return {
    type: 'gauge',
    value,
    min: min || undefined,
    max,
    label: labelOf(item) ?? text(one.name),
    format: chart.format(one.detail, `${one.path}.detail.formatter`),
    bands: stops.length > 1 && stops.every(([stop]) => typeof stop === 'number') ? stops.map(([stop, color]) => compact({ to: Number((min + Number(stop) * (max - min)).toPrecision(6)), color: typeof color === 'string' ? color : undefined })) : undefined,
  };
};

/** Links between nodes that are listed apart from them, by name, id or number. */
function linksOf(one: Json): { source: string; target: string; value: unknown }[] {
  const nodes = objects(one.nodes ?? one.data);
  const names = new Map<string, string>();
  nodes.forEach(({ id, name }, i) => {
    const own = text(name) ?? String(id ?? i);
    for (const key of [i, id, name]) if (key !== undefined && !names.has(`${typeof key} ${String(key)}`)) names.set(`${typeof key} ${String(key)}`, own);
  });
  const nameAt = (end: unknown): string => names.get(`${typeof end} ${String(end)}`) ?? String(end);
  return objects(one.links ?? one.edges).map(({ source, target, value }) => ({ source: nameAt(source), target: nameAt(target), value: value ?? null }));
}

const network: Drawer = ([one]) => {
  const links = linksOf(one);
  if (links.length === 0) return undefined;
  const valued = links.every(({ value }) => typeof value === 'number');
  const arrows = list(one.edgeSymbol).includes('arrow');
  return {
    type: 'network',
    data: links.map(({ source, target, value }): Datum => ({ source, target, ...(valued ? { value } : {}) })),
    encoding: { source: { field: 'source' }, target: { field: 'target' }, value: valued ? { field: 'value' } : undefined },
    layout: one.layout === 'circular' ? 'circular' : undefined,
    directed: arrows ? true : undefined,
  };
};

const branches = (items: unknown): TreeNode[] => objects(items).map(({ name, value, children }) => ({ name: text(name) ?? '', value: list(children).length > 0 ? undefined : number(list(value)[0]), children: branches(children) }));

/** Bands that flow along a date: `[date, value, name]`. */
const stream: Drawer = ([one]) => {
  const rows = list(one.data).filter(Array.isArray);
  const names = [...new Set(rows.map(([, , name]) => String(name)))];
  return plot({
    series: names.map((name): Series => ({ name, mark: 'area', stack: '', points: rows.filter((row) => String(row[2]) === name).map(([x, y]) => ({ x, y })) })), x: { name: 'x' }, y: { name: 'value' },
  });
};

const DRAWERS: Record<string, Drawer> = {
  heatmap: cells, candlestick: candles, boxplot: spreads, pie: slices, radar: spokes, funnel: stages, gauge: dial, graph: network, themeRiver: stream,
  sankey: ([one]) => sankey(linksOf(one)),
  treemap: ([one]) => hierarchy('treemap', branches(one.data)),
  sunburst: ([one]) => hierarchy('sunburst', branches(one.data)),
};

function legendOf(options: Json): ReturnType<typeof legend> {
  const [source = {}] = objects(options.legend);
  const { show, orient, left, top, bottom } = source;
  const side = orient === 'vertical' ? (left !== undefined && left !== 'right' ? 'left' : 'right') : bottom !== undefined || top === 'bottom' ? 'bottom' : undefined;
  return legend(show, side);
}

export function translateEcharts(options: Json, drop: Drop): Json | undefined {
  const chart = new Options(options, drop);
  const series = objects(options.series).map((one, i): Source => ({ ...one, path: Array.isArray(options.series) ? `series[${i}]` : 'series' }));
  const [prices] = series.filter(({ type }) => type === 'candlestick');
  const panels = new Map<string, Source[]>();
  for (const one of series) {
    const type = String(one.type ?? 'line');
    // Volume goes with the prices, whichever part of the page it is on.
    const at = prices && type === 'bar' ? prices : one;
    const key = ON_AXES.test(type) ? `grid ${number(chart.axis('x', at.xAxisIndex).gridIndex) ?? 0}` : type === 'radar' ? type : one.path;
    panels.set(key, [...(panels.get(key) ?? []), one]);
  }
  if (typeof read(options, 'tooltip.formatter') === 'function') drop('tooltip.formatter');

  const drawn = [...panels.values()].flatMap((members) => {
    const lead = members.find(({ type }) => DRAWERS[String(type)]);
    const drawer = lead ? DRAWERS[String(lead.type)] : members.every(({ coordinateSystem }) => coordinateSystem === 'polar') ? rings : members.some(({ type }) => MARKS[String(type ?? 'line')]) ? cartesian : undefined;
    const spec = drawer?.(members, chart);
    members.filter(({ type }) => !spec || (lead ? type !== lead.type && lead !== prices : !MARKS[String(type ?? 'line')])).forEach(({ path }) => drop(path));
    if (!spec) return [];
    const own = spec.legend ?? (isKeyed(spec) && spec.type !== 'heatmap' ? legendOf(options) : undefined);
    return [compact(withColors({ ...spec, title: panels.size > 1 && members.length === 1 ? text(members[0].name) : undefined, legend: own }, options.color))];
  });
  if (drawn.length === 0) return undefined;
  const [heading] = list(options.title);
  const title = read(heading, 'show') === false ? undefined : titled(heading, read(heading, 'subtext'));
  const around = { title, ...(options.darkMode === true ? { theme: 'dark' } : backdrop(options.backgroundColor)) };
  if (drawn.length === 1) return { ...drawn[0], ...around };
  // Parts of one page are above each other when they share a width, and beside each other otherwise.
  const tops = new Set(objects(options.grid).map(({ top }) => String(top)));
  const rows = tops.size > 1 ? drawn.map((spec) => [{ spec }]) : [drawn.map((spec) => ({ spec }))];
  return page(rowsOfTiles(rows), { ...around, interactions: 'none' });
}
