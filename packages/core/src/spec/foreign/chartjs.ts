/** Chart.js configurations: a type, `data` with labels and datasets, and `options`, in the spelling of version 3 and later or of version 2. */

import type { Annotation } from '../types';
import { parseColor } from '../../color';
import { pie, plot, radar, singlesOut, type PlotAxis, type Series, type SeriesPoint } from './charts';
import { compact, either, formatHint, isObject, legend, list, number, object, objects, read, solidColor, templateFormat, text, titled, type Drop, type Json } from './shared';

const MARKS: Record<string, Series['mark']> = { bar: 'bar', horizontalBar: 'bar', line: 'line', scatter: 'scatter', bubble: 'scatter' };

/** An axis by its id. Version 2 keeps them in one list for each direction. */
function scaleOf(options: Json, id: string): Json {
  const scales = object(options.scales);
  if (isObject(scales[id])) return scales[id];
  const listed = objects(scales[`${id[0]}Axes`]);
  return object(listed.find((scale) => scale.id === id) ?? (id.length === 1 ? listed[0] : undefined));
}

const CURRENCIES: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', JPY: '¥', INR: '₹' };

/** The format of an axis's labels, from a callback, `Intl` options or a date pattern. */
function tickFormat(scale: Json): string | undefined {
  const { style, currency, maximumFractionDigits } = object(read(scale, 'ticks.format'));
  const digits = number(maximumFractionDigits);
  if (style === 'percent') return `.${digits ?? 0}%`;
  if (style === 'currency') return `${CURRENCIES[String(currency)] ?? '$'},.${digits ?? 2}f`;
  const unit = read(scale, 'time.unit');
  return templateFormat(either(scale, 'ticks.callback', 'ticks.userCallback')) ?? formatHint(typeof unit === 'string' ? read(scale, `time.displayFormats.${unit}`) : undefined);
}

function axisOf(scale: Json, name: string, grid: boolean): PlotAxis {
  const { type } = scale;
  const time = type === 'time' || type === 'timeseries';
  return {
    name,
    title: either(scale, 'title.display', 'scaleLabel.display') === false ? undefined : text(either(scale, 'title.text', 'scaleLabel.labelString', 'title')),
    format: tickFormat(scale),
    type: time ? 'temporal' : undefined,
    min: either(scale, 'min', 'ticks.min'),
    max: either(scale, 'max', 'ticks.max'),
    softMin: number(either(scale, 'suggestedMin', 'ticks.suggestedMin')) ?? (either(scale, 'beginAtZero', 'ticks.beginAtZero') === true ? 0 : undefined),
    softMax: number(either(scale, 'suggestedMax', 'ticks.suggestedMax')),
    scale: compact({ type: type === 'logarithmic' ? 'log' as const : undefined, reverse: either(scale, 'reverse', 'ticks.reverse') === true ? true : undefined }),
    options: compact({
      show: scale.display === false ? false : undefined,
      labels: read(scale, 'ticks.display') === false ? false : undefined,
      grid: grid && either(scale, 'grid.display', 'gridLines.display') === false ? false : undefined,
    }),
  };
}

/** A dataset's values as points: numbers that go with the labels, `{ x, y }` objects, `[low, high]` pairs or a record of values. */
function pointsOf(dataset: Json, labels: readonly unknown[], horizontal: boolean, keys: { x: string; y: string }): SeriesPoint[] {
  if (isObject(dataset.data)) return Object.entries(dataset.data).map(([x, y]) => ({ x, y }));
  const spread = (value: unknown): Omit<SeriesPoint, 'x'> => (Array.isArray(value) ? { y: value[0], y2: value[1] } : { y: value });
  return list(dataset.data).map((value, i) => {
    const label = labels[i] ?? i + 1;
    if (!isObject(value)) return { x: label, ...spread(value) };
    const [at, height] = horizontal ? [keys.y, keys.x] : [keys.x, keys.y];
    return { x: read(value, at) ?? label, ...spread(read(value, height)), size: value.r, label: value.label };
  });
}

/** The most opaque of a dataset's colors, when it has one for all of its marks. */
function colorOf({ borderColor, backgroundColor }: Json): unknown {
  const shared = [backgroundColor, borderColor].map((color) => (Array.isArray(color) && new Set(color).size === 1 ? color[0] : color)).filter((color) => typeof color === 'string');
  const opacity = (color: unknown): number => parseColor(String(color))?.a ?? 0;
  return shared.sort((a, b) => opacity(b) - opacity(a))[0];
}

function markOf(dataset: Json, type: string, path: string, drop: Drop): Series['mark'] {
  const mark = MARKS[type] ?? 'bar';
  if (type === 'scatter' && dataset.showLine === true) return 'line';
  if (mark !== 'line') return mark;
  if (dataset.showLine === false) return 'scatter';
  // "+1" and dataset numbers fill the space to another line.
  if (typeof dataset.fill === 'number' || /^[-+]\d/.test(String(dataset.fill))) drop(`${path}.fill`);
  else if (dataset.fill) return 'area';
  return 'line';
}

const STEPS: Record<string, Series['curve']> = { true: 'stepBefore', before: 'stepBefore', after: 'stepAfter', middle: 'step' };

function curveOf(dataset: Json, options: Json): Series['curve'] {
  const stepped = STEPS[String(dataset.stepped ?? dataset.steppedLine)];
  const tension = either(dataset, 'tension', 'lineTension') ?? read(options, 'elements.line.tension');
  return stepped ?? (Number(tension) > 0 || dataset.cubicInterpolationMode === 'monotone' ? 'monotone' : undefined);
}

/** Lines and boxes of the annotation plugin that mark a level of one axis. */
function annotationsOf(options: Json, labels: readonly unknown[], horizontal: boolean, drop: Drop): Annotation[] {
  const source = read(options, 'plugins.annotation.annotations') ?? read(options, 'annotation.annotations');
  const entries: [string, unknown][] = isObject(source) ? Object.entries(source) : list(source).map((one, i) => [String(i), one]);
  return entries.flatMap(([key, one]) => {
    const { xMin, xMax, yMin, yMax, scaleID, value, borderColor, backgroundColor, label } = object(one);
    const across = String(scaleID)[0] === 'x' || xMin !== undefined;
    const [from, to] = (scaleID === undefined ? (across ? [xMin, xMax] : [yMin, yMax]) : [value, value]).map((at) => (across !== horizontal && typeof at === 'number' ? labels[at] ?? at : at));
    if (from === undefined || to === undefined || (xMin !== undefined && yMin !== undefined && xMin !== xMax)) {
      drop(`options.plugins.annotation.annotations.${key}`);
      return [];
    }
    const named = read(label, 'display') === false || read(label, 'enabled') === false ? undefined : text(read(label, 'content'));
    return [compact({ axis: across !== horizontal ? 'x' as const : undefined, ...(from === to ? { value: from } : { from, to }), label: named, color: solidColor(from === to ? borderColor : backgroundColor) }) as Annotation];
  });
}

export function translateChartjs(input: Json, drop: Drop): Json | undefined {
  const options = object(input.options);
  const datasets = objects(object(input.data).datasets);
  const type = String(input.type ?? datasets[0]?.type ?? 'bar');
  const labels = list(object(input.data).labels).map((label) => (typeof label === 'number' ? label : text(label) ?? ''));
  const heading = either(options, 'plugins.title', 'title');
  const below = object(read(options, 'plugins.subtitle'));
  const key = object(either(options, 'plugins.legend', 'legend'));
  const tooltip = object(either(options, 'plugins.tooltip', 'tooltips'));
  if (isObject(tooltip.callbacks)) drop('options.plugins.tooltip.callbacks');
  const common = {
    title: titled(read(heading, 'display') === false ? undefined : heading, below.display === false ? undefined : below.text),
    tooltip: tooltip.enabled === false ? false : undefined,
  };
  const keyed = legend(key.display, key.position, read(key, 'title.text'));

  if (type === 'pie' || type === 'doughnut' || type === 'polarArea') {
    datasets.slice(1).forEach((_, i) => drop(`data.datasets[${i + 1}]`));
    const [first = {}] = datasets;
    const values = isObject(first.data) ? Object.values(first.data) : list(first.data);
    if (values.length === 0) return undefined;
    for (const setting of ['circumference', 'rotation']) if (options[setting] !== undefined) drop(`options.${setting}`);
    const chart = pie(isObject(first.data) ? Object.keys(first.data) : labels, values, { measure: text(first.label), colors: Array.isArray(first.backgroundColor) ? first.backgroundColor : undefined });
    if (type === 'polarArea') {
      const { theta, color } = object(chart.encoding);
      return { ...chart, ...common, type: 'radialBar', layout: 'polar', encoding: { category: color, value: theta } };
    }
    const cutout = parseFloat(String(either(options, 'cutout', 'cutoutPercentage') ?? first.cutout));
    const hole = /px/.test(String(options.cutout)) || !(cutout > 0 && cutout < 100) ? true : cutout / 100;
    return { ...chart, ...common, donut: type === 'doughnut' ? hole : undefined, legend: keyed };
  }

  if (type === 'radar') return spider(datasets, labels, options, { ...common, legend: datasets.length > 1 ? keyed : undefined });
  if (!MARKS[type]) return undefined;

  const horizontal = options.indexAxis === 'y' || type === 'horizontalBar' || datasets.some(({ indexAxis }) => indexAxis === 'y');
  const ids = [...new Set(datasets.map((dataset) => String((horizontal ? dataset.xAxisID : dataset.yAxisID) ?? (horizontal ? 'x' : 'y'))))];
  // Without a side of its own, every axis but the first goes across from it.
  const opposite = ids.filter((id) => /right|top/.test(String(scaleOf(options, id).position)));
  const onRight = (id: string): boolean => ids.length > 1 && (opposite.length > 0 ? opposite.includes(id) : id !== ids[0] && scaleOf(options, id).position !== 'left');
  const along = scaleOf(options, horizontal ? 'y' : 'x');
  const across = scaleOf(options, ids.find((id) => !onRight(id)) ?? ids[0] ?? 'y');
  const keys = { x: String(read(options, 'parsing.xAxisKey') ?? 'x'), y: String(read(options, 'parsing.yAxisKey') ?? 'y') };
  const series = datasets.map((dataset, i): Series => {
    const path = `data.datasets[${i}]`;
    const mark = markOf(dataset, String(dataset.type ?? type), path, drop);
    const tints = Array.isArray(dataset.backgroundColor) ? dataset.backgroundColor : [];
    const tinted = datasets.length === 1 && mark === 'bar' && singlesOut(tints);
    if (!tinted && new Set(tints).size > 1) drop(`${path}.backgroundColor`);
    const own = { x: String(read(dataset, 'parsing.xAxisKey') ?? keys.x), y: String(read(dataset, 'parsing.yAxisKey') ?? keys.y) };
    return {
      name: text(dataset.label),
      mark,
      points: pointsOf(dataset, labels, horizontal, own).map((point, at) => (tinted ? { ...point, tint: tints[at] } : point)),
      color: colorOf(dataset),
      curve: curveOf(dataset, options),
      markers: Number(dataset.pointRadius) > 0,
      stack: across.stacked || along.stacked ? String(dataset.stack ?? '') : undefined,
      right: onRight(String((horizontal ? dataset.xAxisID : dataset.yAxisID) ?? (horizontal ? 'x' : 'y'))),
      labels: isObject(read(options, 'plugins.datalabels')) && read(options, 'plugins.datalabels.display') !== false,
    };
  });
  const loose = labels.length === 0;
  const spatial = along.type === 'linear' || along.type === 'logarithmic' || (along.type === undefined && loose && series.every(({ mark }) => mark !== 'bar'));
  const position = axisOf(along, loose ? (horizontal ? keys.y : keys.x) : 'label', spatial || along.type === 'time');
  const chart = plot({
    series,
    x: { ...position, type: position.type ?? (spatial ? undefined : 'category') },
    y: axisOf(across, loose ? 'y' : 'value', true),
    right: ids.length > 1 ? axisOf(scaleOf(options, ids.find(onRight) ?? ''), 'value', true) : undefined,
    horizontal,
    normalize: read(options, 'plugins.stacked100.enable') === true,
  });
  if (!chart) return undefined;
  const annotations = annotationsOf(options, labels, horizontal, drop);
  const zooms = isObject(read(options, 'plugins.zoom')) && ['line', 'area', 'scatter'].includes(String(chart.type)) && !horizontal;
  return { ...chart, ...common, legend: series.length > 1 ? keyed : undefined, annotations: annotations.length ? annotations : undefined, zoom: zooms ? true : undefined };
}

function spider(datasets: readonly Json[], labels: readonly unknown[], options: Json, common: Json): Json | undefined {
  const scale = object(either(options, 'scales.r', 'scale'));
  return radar(datasets.map((dataset) => ({ name: text(dataset.label), color: colorOf(dataset), values: list(dataset.data).map((value, i) => [labels[i], value] as const) })), {
    min: number(either(scale, 'min', 'ticks.min', 'suggestedMin', 'ticks.suggestedMin')) || undefined,
    max: number(either(scale, 'max', 'ticks.max', 'suggestedMax', 'ticks.suggestedMax')),
    fill: datasets.every(({ fill }) => fill === false) ? false : undefined,
    ...common,
  });
}
