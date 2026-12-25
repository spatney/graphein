/**
 * What a chart's options must satisfy beyond their types: ranges, requirements and
 * options that depend on one another. `shape.ts` checks names, types and allowed
 * values for every chart, so nothing here repeats that; a value of the wrong type
 * is simply left to it.
 */

import type { ChartType, SlicerType } from '../types';
import { SLICER_TYPES } from '../types';
import type { Datum } from '../../types';
import { inferType } from '../../util/data';
import { divergingSchemes } from '../../color';
import { AGG_OPS, checkNumber, enumRepair, isObject, type FieldChecker, type Limits, type Reporter, type ValueRefChecker } from './common';
import { validateConditionalFormat } from './conditional';
import { nameCounted, validateBinParams, validateFieldDef } from './fieldDef';

/** Far past any readable histogram; larger values are typos (or meant as a step). */
const MAX_BINS = 10_000;

export interface ChartValidationContext {
  checkField: FieldChecker;
  checkValueRef: ValueRefChecker;
  err: Reporter;
  warn: Reporter;
}

type Spec = Record<string, unknown>;

/** Numbers that only make sense within limits. */
const LIMITS: Partial<Record<ChartType, Readonly<Record<string, Limits>>>> = {
  radar: { levels: { min: 1, max: 12 } },
  sankey: { nodeWidth: { min: 0 }, nodePadding: { min: 0 } },
  bar: { cornerRadius: { min: 0 } },
  pie: { donut: { min: 0, max: 1 } },
  gantt: { cornerRadius: { min: 0 } },
  sunburst: { innerRadius: { min: 0, max: 0.9 } },
  bubbleMap: { maxRadius: { min: 1 } },
  radialBar: { max: { above: 0 }, sweep: { min: 30, max: 360 }, innerRadius: { min: 0, max: 0.9 } },
  waterfall: { cornerRadius: { min: 0 } },
  histogram: { cornerRadius: { min: 0 } },
  violin: { bandwidth: { above: 0 } },
  matrix: { expandDepth: { min: 0, whole: true } },
  table: { frozenColumns: { min: 0, whole: true } },
  search: { debounce: { min: 0 } },
  list: { searchThreshold: { min: 0 } },
  range: { step: { min: 0 } },
};

/** The same for options every chart shares. */
const SHARED_LIMITS: Readonly<Record<string, Limits>> = {
  'dimensions.width': { above: 0 },
  'dimensions.height': { above: 0 },
  'axes.x.ticks': { min: 0 },
  'axes.y.ticks': { min: 0 },
  'axes.y2.ticks': { min: 0 },
  'animation.duration': { min: 0 },
  'sketch.roughness': { min: 0 },
  'sketch.bowing': { min: 0 },
  'sketch.strokeWidth': { min: 0 },
  'sketch.hachureGap': { above: 0 },
  'debug.rows': { min: 0, whole: true },
};

function valueAt(spec: Spec, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (isObject(value) ? value[key] : undefined), spec);
}

/** Validate chart-specific options after the shared encoding checks. */
export function validateChartSpecific(type: ChartType, spec: Spec, ctx: ChartValidationContext): void {
  const { err } = ctx;
  for (const [path, limits] of Object.entries({ ...SHARED_LIMITS, ...LIMITS[type] })) checkNumber(path, valueAt(spec, path), limits, err);
  if (typeof spec.min === 'number' && typeof spec.max === 'number' && spec.max <= spec.min) err('max', '"max" must be greater than "min".');
  CHART_VALIDATORS[type]?.(spec, ctx);
  if (SLICER_TYPES.includes(type as SlicerType)) {
    ctx.checkField('field', spec.field);
    if (spec.param === '') err('param', '"param" must be a non-empty string (defaults to the field name).');
  }
}

const CHART_VALIDATORS: Partial<Record<ChartType, (spec: Spec, ctx: ChartValidationContext) => void>> = {
  kpi: validateKpi,
  gauge: validateGauge,
  bullet: validateBullet,
  matrix: validateMatrix,
  table: validateTable,
  pie: (spec, { err }) => {
    if (isObject(spec.labels)) checkNumber('labels.minShare', spec.labels.minShare, { min: 0, max: 1 }, err);
  },
  network: validateNetwork,
  choropleth: validateChoropleth,
  combo: validateCombo,
  histogram: validateHistogram,
  heatmap: (spec, { warn }) => warnUnusedMidpoint(spec, warn),
  sunburst: validateSunburst,
  candlestick: validateCandlestick,
  bubbleMap: validateBubbleMap,
};

function warnUnusedMidpoint({ scheme, midpoint }: Spec, warn: Reporter): void {
  if (midpoint !== undefined && !(typeof scheme === 'string' && divergingSchemes.includes(scheme.toLowerCase()))) {
    warn('midpoint', `"midpoint" only applies to a diverging "scheme": ${divergingSchemes.join(', ')}.`);
  }
}

/** Check a list of field names, when it is one. */
function checkFields(path: string, fields: unknown, checkField: FieldChecker): void {
  if (Array.isArray(fields)) fields.forEach((field, i) => checkField(`${path}[${i}]`, field));
}

function validateSunburst({ levels }: Spec, { checkField, err }: ChartValidationContext): void {
  if (levels === undefined) err('levels', '"sunburst" requires "levels": the hierarchy fields from the innermost ring outward.');
  else if (!Array.isArray(levels) || levels.length === 0) err('levels', '"levels" must be a non-empty array of field names.');
  else checkFields('levels', levels, checkField);
}

function validateNetwork(spec: Spec, { warn }: ChartValidationContext): void {
  if (spec.nodeSize === 'value' && isObject(spec.encoding) && !isObject(spec.encoding.value)) {
    warn('nodeSize', '"nodeSize": "value" adds up "encoding.value" — without that channel every row counts 1.');
  }
}

function validateCandlestick({ movingAverages, data, transform }: Spec, { err, warn }: ChartValidationContext): void {
  if (!Array.isArray(movingAverages)) return;
  if (movingAverages.some((periods) => !Number.isInteger(periods) || periods < 1)) {
    err('movingAverages', '"movingAverages" must be an array of whole numbers of periods, such as [20, 50].');
    return;
  }
  const rows = Array.isArray(data) && transform === undefined ? data.length : Infinity;
  for (const periods of movingAverages) {
    if (periods > rows) warn('movingAverages', `A ${periods}-period average has no value yet: the data holds ${rows} period${rows === 1 ? '' : 's'}.`);
  }
}

/** GeoJSON is checked only for the shape a map needs to draw it; what `missing` or `empty` says depends on the chart. */
function checkGeo(geo: unknown, empty: string, { err, warn }: ChartValidationContext): void {
  if (!isObject(geo) || geo.type !== 'FeatureCollection' || !Array.isArray(geo.features)) {
    err('geo', '"geo" must be a GeoJSON FeatureCollection with a "features" array.');
  } else if (geo.features.length === 0) warn('geo', `"geo.features" is empty — ${empty}.`);
}

function validateBubbleMap(spec: Spec, ctx: ChartValidationContext): void {
  if (spec.geo !== undefined) checkGeo(spec.geo, 'bubbles render without a basemap', ctx);
  if (spec.labels === true && !(isObject(spec.encoding) && isObject(spec.encoding.label))) {
    ctx.warn('labels', '"labels" names bubbles by "encoding.label" — add a label field, or nothing is labeled.');
  }
}

function validateChoropleth(spec: Spec, ctx: ChartValidationContext): void {
  const { bins, geo } = spec;
  warnUnusedMidpoint(spec, ctx.warn);
  if (Array.isArray(bins)) {
    if (bins.length === 0 || !bins.every((limit, i) => typeof limit === 'number' && Number.isFinite(limit) && (i === 0 || limit > bins[i - 1]))) {
      ctx.err('bins', '"bins" must list the limits between classes in increasing order, e.g. [10, 50, 100].');
    }
  } else if (typeof bins === 'number' && !(Number.isInteger(bins) && bins >= 2 && bins <= 20)) {
    ctx.err('bins', '"bins" must be a whole number of classes from 2 to 20, or an array of increasing limits.');
  }
  if (geo === undefined) ctx.err('geo', '"choropleth" requires a "geo" GeoJSON FeatureCollection.');
  else checkGeo(geo, 'the map will render nothing', ctx);
}

function validateKpi({ value, delta, sparkline, comparisons }: Spec, { checkField, checkValueRef, err }: ChartValidationContext): void {
  checkValueRef('value', value, 'kpi', true);
  checkValueRef('delta', delta, 'delta', false);
  if (isObject(sparkline) && sparkline.field !== undefined) checkField('sparkline.field', sparkline.field);
  if (!Array.isArray(comparisons)) return;
  comparisons.forEach((comparison, i) => {
    if (!isObject(comparison)) return;
    const path = `comparisons[${i}]`;
    if (comparison.label === undefined || comparison.label === '') err(`${path}.label`, 'Each comparison needs a non-empty "label".');
    checkValueRef(`${path}.delta`, comparison.delta, 'comparison', true);
    checkValueRef(`${path}.amount`, comparison.amount, 'comparison amount', false);
  });
}

function validateGauge({ value, target, compare, max, bands }: Spec, { checkValueRef, err }: ChartValidationContext): void {
  checkValueRef('value', value, 'gauge', true);
  checkValueRef('target', target, 'target', false);
  checkValueRef('compare', compare, 'compare', false);
  if (max === undefined) err('max', '"gauge" requires a numeric "max" (the scale\'s full-scale value).');
  if (!Array.isArray(bands)) return;
  bands.forEach((band, i) => {
    if (!isObject(band) || band.to === undefined) err(`bands[${i}].to`, 'Each band needs a finite numeric "to".');
  });
}

function validateBullet({ value, target }: Spec, { checkValueRef }: ChartValidationContext): void {
  checkValueRef('value', value, 'bullet', true);
  checkValueRef('target', target, 'target', false);
}

function validateMatrix({ data, rows, columns, values, columnSort, rowSort }: Spec, { checkField, err }: ChartValidationContext): void {
  if (!Array.isArray(rows) || rows.length === 0) err('rows', '"matrix" requires a non-empty "rows" array of field names.');
  checkFields('rows', rows, checkField);
  checkFields('columns', columns, checkField);
  for (const [key, sort] of Object.entries({ columnSort, rowSort })) {
    if (isObject(sort)) checkNumber(`${key}.valueIndex`, sort.valueIndex, { min: 0, whole: true }, err);
  }
  if (!Array.isArray(values) || values.length === 0) {
    err('values', '"matrix" requires a non-empty "values" array of { field, op }.');
    return;
  }
  values.forEach((value, i) => {
    if (!isObject(value)) return;
    const path = `values[${i}]`;
    checkField(`${path}.field`, value.field);
    if (value.op === undefined) {
      // Summing is what every other visual does with a number; text can only be counted.
      const numeric = typeof value.field === 'string' && Array.isArray(data) && inferType(data as Datum[], value.field) === 'quantitative';
      err(`${path}.op`, `Each value needs an aggregation "op", one of: ${AGG_OPS.join(', ')}.`, {
        fix: [{ op: 'add', path: `/values/${i}/op`, value: numeric ? 'sum' : 'count' }], ...(numeric ? {} : { fixLevel: 'data' }),
      });
    }
    validateConditionalFormat(`${path}.conditionalFormat`, value.conditionalFormat, err);
  });
}

function validateTable({ columns, sort, selectBy }: Spec, { checkField, err }: ChartValidationContext): void {
  if (Array.isArray(columns)) {
    columns.forEach((column, i) => {
      if (!isObject(column)) return;
      checkField(`columns[${i}].field`, column.field);
      checkNumber(`columns[${i}].width`, column.width, { above: 0 }, err);
      validateConditionalFormat(`columns[${i}].conditionalFormat`, column.conditionalFormat, err);
    });
  }
  if (isObject(sort)) checkField('sort.field', sort.field);
  if (Array.isArray(selectBy)) checkFields('selectBy', selectBy, checkField);
  else if (selectBy !== undefined) checkField('selectBy', selectBy);
}

function validateCombo({ layers, encoding }: Spec, ctx: ChartValidationContext): void {
  const { checkField, err, warn } = ctx;
  if (!Array.isArray(layers) || layers.length === 0) {
    err('layers', '"combo" requires a non-empty "layers" array (each with a "mark" and a "y" encoding).');
    return;
  }
  const x = isObject(encoding) ? encoding.x : undefined;
  layers.forEach((layer, i) => {
    const path = `layers[${i}]`;
    if (!isObject(layer)) {
      err(path, 'Each combo layer must be an object { mark, encoding: { y }, axis? }.');
      return;
    }
    if (typeof layer.mark !== 'string') err(`${path}.mark`, `Each combo layer needs a "mark", one of: ${COMBO_MARKS.join(', ')}.`, enumRepair(`${path}.mark`, layer.mark, COMBO_MARKS));
    const { y, series } = isObject(layer.encoding) ? layer.encoding : ({} as Spec);
    if (!isObject(y)) err(`${path}.encoding.y`, 'Each combo layer requires an "encoding.y" field definition.');
    else validateFieldDef(`${path}.encoding.y`, nameCounted(`${path}.encoding.y`, y, [x], err), checkField, err, warn);
    if (series !== undefined) validateFieldDef(`${path}.encoding.series`, series, checkField, err, warn);
    if (layer.stack === true && !isObject(series)) {
      warn(`${path}.stack`, '"stack" needs an "encoding.series" on the layer — without it there is one bar per category and nothing to stack.');
    }
  });
  if (isObject(x) && x.type === 'quantitative' && layers.some((layer) => isObject(layer) && layer.mark === 'bar')) {
    warn('encoding.x', 'Combo bar layers read against a categorical x; a quantitative x will be treated as categories.');
  }
}

const COMBO_MARKS = ['line', 'bar', 'area', 'scatter'];

function validateHistogram({ bin, stack, encoding }: Spec, { err, warn }: ChartValidationContext): void {
  if (isObject(bin)) {
    validateBinParams('bin', bin, err);
    if (typeof bin.maxbins === 'number' && bin.maxbins > MAX_BINS) {
      err('bin.maxbins', `"maxbins" can be at most ${MAX_BINS.toLocaleString('en-US')}; a histogram draws 2,000 bars at most. Use "step" for an exact bin width.`);
    }
  }
  if (stack === true && !(isObject(encoding) && isObject(encoding.series))) {
    warn('stack', '"stack" needs "encoding.series" — without it there is one distribution and nothing to stack.');
  }
}
