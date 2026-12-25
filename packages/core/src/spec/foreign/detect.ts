/**
 * Recognizes specs written for other chart libraries by shape alone. The validator
 * imports this module without the translators, so it stays small, and it is strict:
 * anything that could still be a Graphein spec with a mistake in it is left alone.
 */

import { CHART_TYPES } from '../types';
import { isObject } from '../validate/common';

/** Chart libraries whose specs can be translated. */
export type ForeignLibrary = 'Vega-Lite' | 'Chart.js' | 'Plotly' | 'ECharts' | 'Highcharts';

const areObjects = (value: unknown): value is Record<string, unknown>[] => Array.isArray(value) && value.length > 0 && value.every(isObject);

/** Marks no chart type here shares its name with. */
const VEGA_MARK = /^(?:arc|boxplot|circle|errorband|errorbar|geoshape|image|point|rect|rule|square|text|tick|trail)$/;
const VEGA_CHANNEL = /^(?:[xy]2|[xy]Offset|column|row|facet|tooltip|detail|opacity|shape|order|text|stroke\w*|fill\w*|radius|latitude|longitude)$/;
const VEGA_OPTION = /^(?:timeUnit|bin|axis|legend|sort|stack|condition|value|datum|impute|header)$/;

/** Whether a mark and its encoding use anything that only Vega-Lite has, or that means something else there: colors split its bars, lines and areas. */
export function speaksVega(mark: unknown, encoding: unknown): boolean {
  if (isObject(mark) || VEGA_MARK.test(String(mark))) return true;
  return isObject(encoding) && Object.entries(encoding).some(([channel, def]) =>
    VEGA_CHANNEL.test(channel) || (channel === 'color' && /^(?:bar|line|area)$/.test(String(mark))) ||
    (isObject(def) && (Object.keys(def).some((key) => VEGA_OPTION.test(key)) || (def.aggregate === 'count' && def.field === undefined))));
}

function isVegaLite(spec: Record<string, unknown>, typed: boolean): boolean {
  const { data, mark } = spec;
  // Every Graphein spec lists its rows directly.
  if (isObject(data) && (data.values !== undefined || typeof data.url === 'string' || (typeof data.name === 'string' && isObject(spec.datasets)))) return true;
  if (typed) return false;
  if (/vega-lite/i.test(String(spec.$schema)) || [spec.layer, spec.concat, spec.hconcat, spec.vconcat].some(areObjects)) return true;
  if (isObject(spec.spec) && (spec.repeat !== undefined || spec.facet !== undefined)) return true;
  const marked = typeof mark === 'string' || (isObject(mark) && typeof mark.type === 'string');
  // A plain `mark` beside a list of rows is a misnamed `type`.
  return marked && (!Array.isArray(data) || speaksVega(mark, spec.encoding));
}

const TRACE = /^(?:scatter\w*|bar(?:polar)?|pie|funnel(?:area)?|box|violin|histogram\w*|heatmap\w*|contour|candlestick|ohlc|sankey|treemap|sunburst|icicle|waterfall|indicator|table|choropleth\w*|density\w*|surface|mesh3d|parcoords|parcats|splom)$/;
const TRACE_LISTS = ['x', 'y', 'z', 'values', 'labels', 'open', 'r', 'theta', 'lat', 'lon', 'locations', 'q1'];

/** Whether a value is a list, which Python also writes as the bytes of a typed array. */
const isList = (value: unknown): boolean => Array.isArray(value) || (isObject(value) && value.bdata !== undefined);

/** A Plotly trace holds its data in parallel lists. One in a figure may leave out that it is a scatter trace. */
function isTrace(value: unknown, inFigure = false): boolean {
  if (!isObject(value)) return false;
  const { type } = value;
  if (type === undefined) return (inFigure || typeof value.mode === 'string') && (isList(value.x) || isList(value.y));
  return TRACE.test(String(type)) && (type === 'indicator' || (type === 'sankey' && isObject(value.link)) || (type === 'table' && isObject(value.cells)) || TRACE_LISTS.some((key) => isList(value[key])));
}

/** Options, series properties and point properties that only Highcharts has; ECharts writes the first of these as `color`, `visualMap` and so on. */
const HIGHCHARTS_OPTION = ['chart', 'plotOptions', 'subtitle', 'colors', 'colorAxis', 'credits', 'pane', 'drilldown', 'rangeSelector'];
const HIGHCHARTS_TYPE = /^(?:column|spline|area|xrange|waterfall|solidgauge|pyramid|packedbubble|networkgraph|dependencywheel|columnrange|errorbar)/;
const HIGHCHARTS_SERIES = ['pointStart', 'pointInterval', 'pointIntervalUnit', 'keys', 'dataLabels', 'innerSize', 'stacking'];
const HIGHCHARTS_POINT = ['y', 'low', 'parent'];

/** Which library with a list of `series` this is. ApexCharts, with its lowercase `xaxis`, is neither of the two. */
function seriesLibrary(spec: Record<string, unknown>): ForeignLibrary | undefined {
  const series = Array.isArray(spec.series) ? spec.series : [spec.series];
  if (!areObjects(series) || spec.xaxis !== undefined || spec.yaxis !== undefined) return undefined;
  const dataset = [spec.dataset].flat().some(isObject);
  if (!dataset && !series.some((one) => 'data' in one || 'links' in one || 'edges' in one)) return undefined;
  const axes = [spec.xAxis, spec.yAxis].flat().filter(isObject);
  const points = series.flatMap((one) => (Array.isArray(one.data) ? one.data.slice(-1) : [])).filter(isObject);
  const highcharts = HIGHCHARTS_OPTION.some((key) => spec[key] !== undefined) || axes.some((axis) => axis.categories !== undefined || isObject(axis.title) || axis.type === 'datetime') ||
    series.some((one) => HIGHCHARTS_TYPE.test(String(one.type)) || HIGHCHARTS_SERIES.some((key) => key in one)) || points.some((point) => HIGHCHARTS_POINT.some((key) => key in point));
  return !highcharts && (dataset || series.every(({ type }) => typeof type === 'string')) ? 'ECharts' : 'Highcharts';
}

/** The library `spec` was written for; undefined for a Graphein spec and for anything unrecognized. */
export function foreignLibrary(spec: unknown): ForeignLibrary | undefined {
  if (!isObject(spec)) return undefined;
  const { type, data } = spec;
  if (isObject(data) && Array.isArray(data.datasets)) return 'Chart.js';
  const typed = type === 'dashboard' || (CHART_TYPES as readonly unknown[]).includes(type);
  if (isVegaLite(spec, typed)) return 'Vega-Lite';
  if (spec.encoding !== undefined) return undefined;
  if (data === undefined) return isTrace(spec) ? 'Plotly' : spec.series === undefined ? undefined : seriesLibrary(spec);
  if (typed) return undefined;
  const inFigure = type === undefined;
  const traces = Array.isArray(data) ? data.length > 0 && data.every((trace) => isTrace(trace, inFigure)) : isTrace(data, inFigure);
  return traces ? 'Plotly' : undefined;
}
