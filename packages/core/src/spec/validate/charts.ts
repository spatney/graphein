import type { ChartType, SlicerType } from '../types';
import { SLICER_TYPES } from '../types';
import { AGG_OPS, DENSITIES, NEGATIVE_STYLES, SHOW_AS, enumRepair, isObject, type FieldChecker, type Reporter, type ValueRefChecker } from './common';
import { validateConditionalFormat } from './conditional';
import { validateBinParams, validateFieldDef } from './fieldDef';

const COMBO_MARKS = ['line', 'bar', 'area', 'scatter'];
const COMBO_AXES = ['left', 'right'];

export interface ChartValidationContext {
  checkField: FieldChecker;
  checkValueRef: ValueRefChecker;
  err: Reporter;
  warn: Reporter;
}

/** Dispatch validation for chart-specific options after shared encoding checks. */
export function validateChartSpecific(type: ChartType, spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const validator = CHART_VALIDATORS[type];
  if (validator) validator(spec, ctx);
  if (SLICER_TYPES.includes(type as SlicerType)) validateSlicer(type as SlicerType, spec, ctx);
}

/** Chart-only validators keyed by type; slicers share a separate branch below. */
const CHART_VALIDATORS: Partial<Record<ChartType, (spec: Record<string, unknown>, ctx: ChartValidationContext) => void>> = {
  kpi: validateKpi,
  gauge: validateGauge,
  bullet: validateBullet,
  waterfall: validateWaterfall,
  slope: validateSlope,
  dumbbell: validateDumbbell,
  matrix: validateMatrix,
  table: validateTable,
  pie: validatePie,
  choropleth: validateChoropleth,
  combo: validateCombo,
  histogram: validateHistogram,
  radar: validateRadar,
  gantt: validateGantt,
  sunburst: validateSunburst,
  candlestick: validateCandlestick,
  bubbleMap: validateBubbleMap,
  radialBar: validateRadialBar,
};

/** `key` must be a boolean when present. */
function checkBoolean(spec: Record<string, unknown>, key: string, err: ChartValidationContext['err']): void {
  if (spec[key] !== undefined && typeof spec[key] !== 'boolean') err(key, `"${key}" must be a boolean.`);
}

/** `key` must be one of `values` when present (with a "did you mean" repair). */
function checkEnum(spec: Record<string, unknown>, key: string, values: string[], err: ChartValidationContext['err']): void {
  if (spec[key] === undefined || values.includes(spec[key] as string)) return;
  err(key, `Expected ${values.map((v) => `"${v}"`).join(', ')}.`, enumRepair(key, spec[key], values));
}

/** `key` must be a finite number within [min, max] when present. */
function checkNumber(spec: Record<string, unknown>, key: string, err: ChartValidationContext['err'], min = -Infinity, max = Infinity): void {
  const value = spec[key];
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    const range = min > -Infinity && max < Infinity ? ` between ${min} and ${max}` : min > -Infinity ? ` ≥ ${min}` : '';
    err(key, `"${key}" must be a finite number${range}.`);
  }
}

/** A top-level `format` must be a number format string when present. */
function checkFormat(spec: Record<string, unknown>, err: ChartValidationContext['err']): void {
  if (spec.format !== undefined && typeof spec.format !== 'string') err('format', '"format" must be a number format string.');
}

function validateRadar(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { err } = ctx;
  checkNumber(spec, 'min', err);
  checkNumber(spec, 'max', err);
  if (typeof spec.min === 'number' && typeof spec.max === 'number' && spec.max <= spec.min) {
    err('max', '"max" must be greater than "min".');
  }
  checkNumber(spec, 'levels', err, 1, 12);
  checkEnum(spec, 'grid', ['polygon', 'circle'], err);
  checkBoolean(spec, 'fill', err);
  checkBoolean(spec, 'points', err);
  checkFormat(spec, err);
}

function validateGantt(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { err } = ctx;
  checkEnum(spec, 'sort', ['data', 'start', 'end', 'duration'], err);
  checkBoolean(spec, 'labels', err);
  checkNumber(spec, 'cornerRadius', err, 0);
}

function validateSunburst(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, err } = ctx;
  const levels = spec.levels;
  if (levels === undefined) {
    err('levels', '"sunburst" requires "levels": the hierarchy fields from the innermost ring outward.');
  } else if (!Array.isArray(levels) || levels.length === 0) {
    err('levels', '"levels" must be a non-empty array of field names.');
  } else {
    levels.forEach((field, i) => checkField(`levels[${i}]`, field));
  }
  checkNumber(spec, 'innerRadius', err, 0, 0.9);
  checkBoolean(spec, 'labels', err);
  checkEnum(spec, 'sort', ['value', 'data'], err);
  checkFormat(spec, err);
}

function validateCandlestick(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { err } = ctx;
  checkEnum(spec, 'style', ['candle', 'ohlc'], err);
  for (const key of ['increaseColor', 'decreaseColor'] as const) {
    const value = spec[key];
    if (value !== undefined && (typeof value !== 'string' || value.trim() === '')) err(key, `"${key}" must be a CSS color string.`);
  }
  checkFormat(spec, err);
}

function validateBubbleMap(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { err, warn } = ctx;
  const geo = spec.geo as { type?: unknown; features?: unknown } | undefined;
  if (geo !== undefined) {
    if (!isObject(geo) || geo.type !== 'FeatureCollection' || !Array.isArray(geo.features)) {
      err('geo', '"geo" must be a GeoJSON FeatureCollection with a "features" array.');
    } else if (geo.features.length === 0) {
      warn('geo', '"geo.features" is empty — bubbles render without a basemap.');
    }
  }
  checkEnum(spec, 'projection', ['mercator', 'equirectangular', 'albers', 'identity'], err);
  checkNumber(spec, 'maxRadius', err, 1);
  checkBoolean(spec, 'labels', err);
  const encoding = spec.encoding as { label?: unknown } | undefined;
  if (spec.labels === true && !(isObject(encoding) && isObject(encoding.label))) {
    warn('labels', '"labels" names bubbles by "encoding.label" — add a label field, or nothing is labeled.');
  }
}

function validateRadialBar(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { err } = ctx;
  checkEnum(spec, 'layout', ['radial', 'polar'], err);
  checkNumber(spec, 'max', err);
  if (typeof spec.max === 'number' && spec.max <= 0) err('max', '"max" must be greater than 0.');
  checkNumber(spec, 'sweep', err, 30, 360);
  checkNumber(spec, 'innerRadius', err, 0, 0.9);
  checkBoolean(spec, 'labels', err);
  checkBoolean(spec, 'track', err);
  if (spec.format !== undefined && typeof spec.format !== 'string') err('format', '"format" must be a string (a number format such as ",.0f" or ".0%").');
}

function validateKpi(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void warn;

    checkValueRef('value', spec.value, 'kpi', true);
    checkValueRef('delta', spec.delta, 'delta', false);
    if (spec.align !== undefined && !['start', 'center', 'end'].includes(spec.align as string)) {
      err('align', '"align" must be one of: start, center, end.');
    }
    if (spec.labelPosition !== undefined && !['above', 'below'].includes(spec.labelPosition as string)) {
      err('labelPosition', '"labelPosition" must be one of: above, below.');
    }
    if (spec.unit !== undefined && typeof spec.unit !== 'string') {
      err('unit', '"unit" must be a string.');
    }
    if (spec.color !== undefined && typeof spec.color !== 'string') {
      err('color', '"color" must be a string (a CSS color).');
    }
    if (spec.sparkline !== undefined && typeof spec.sparkline !== 'boolean') {
      if (!isObject(spec.sparkline)) {
        err('sparkline', '"sparkline" must be a boolean or an object with { field?, markers? }.');
      } else {
        if (spec.sparkline.field !== undefined) checkField('sparkline.field', spec.sparkline.field);
        if (spec.sparkline.markers !== undefined && typeof spec.sparkline.markers !== 'boolean') {
          err('sparkline.markers', '"sparkline.markers" must be a boolean.');
        }
      }
    }
    if (spec.comparisons !== undefined) {
      if (!Array.isArray(spec.comparisons)) {
        err('comparisons', '"comparisons" must be an array of { label, delta, amount? }.');
      } else {
        spec.comparisons.forEach((c, i) => {
          if (!isObject(c)) {
            err(`comparisons[${i}]`, 'Each comparison must be an object with a "label" and "delta".');
            return;
          }
          if (typeof c.label !== 'string' || c.label === '') {
            err(`comparisons[${i}].label`, 'Each comparison needs a non-empty "label".');
          }
          checkValueRef(`comparisons[${i}].delta`, c.delta, 'comparison', true);
          if (c.amount !== undefined) checkValueRef(`comparisons[${i}].amount`, c.amount, 'comparison amount', false);
          if (c.invert !== undefined && typeof c.invert !== 'boolean') {
            err(`comparisons[${i}].invert`, '"invert" must be a boolean.');
          }
        });
      }
    }
  
}

function validateGauge(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkField;
  void warn;

    checkValueRef('value', spec.value, 'gauge', true);
    checkValueRef('target', spec.target, 'target', false);
    checkValueRef('compare', spec.compare, 'compare', false);
    if (spec.legend !== undefined && typeof spec.legend !== 'boolean') {
      err('legend', '"legend" must be a boolean.');
    }
    const max = spec.max;
    if (max === undefined) {
      err('max', '"gauge" requires a numeric "max" (the scale\'s full-scale value).');
    } else if (typeof max !== 'number' || !Number.isFinite(max)) {
      err('max', '"max" must be a finite number.');
    }
    if (spec.min !== undefined && (typeof spec.min !== 'number' || !Number.isFinite(spec.min))) {
      err('min', '"min" must be a finite number.');
    }
    if (typeof spec.min === 'number' && typeof max === 'number' && spec.min >= max) {
      err('max', '"max" must be greater than "min".');
    }
    if (spec.bands !== undefined) {
      if (!Array.isArray(spec.bands)) {
        err('bands', '"bands" must be an array of { to, color? }.');
      } else {
        spec.bands.forEach((b, i) => {
          if (!isObject(b) || typeof b.to !== 'number' || !Number.isFinite(b.to)) {
            err(`bands[${i}].to`, 'Each band needs a finite numeric "to".');
          }
        });
      }
    }
  
}

function validateBullet(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkField;
  void warn;

    checkValueRef('value', spec.value, 'bullet', true);
    checkValueRef('target', spec.target, 'target', false);
    if (spec.min !== undefined && (typeof spec.min !== 'number' || !Number.isFinite(spec.min))) {
      err('min', '"min" must be a finite number.');
    }
    if (spec.max !== undefined && (typeof spec.max !== 'number' || !Number.isFinite(spec.max))) {
      err('max', '"max" must be a finite number.');
    }
    if (spec.ranges !== undefined) {
      if (!Array.isArray(spec.ranges)) {
        err('ranges', '"ranges" must be an array of numbers (ascending range boundaries).');
      } else {
        spec.ranges.forEach((r, i) => {
          if (typeof r !== 'number' || !Number.isFinite(r)) {
            err(`ranges[${i}]`, 'Each range boundary must be a finite number.');
          }
        });
      }
    }
  
}

function validateWaterfall(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkField;
  void checkValueRef;
  void warn;

    if (spec.totals !== undefined) {
      if (!Array.isArray(spec.totals)) {
        err('totals', '"totals" must be an array of stage labels to draw as absolute bars.');
      } else if (spec.totals.some((t) => typeof t !== 'string')) {
        err('totals', 'Each entry in "totals" must be a stage label string.');
      }
    }
    if (spec.showTotal !== undefined && typeof spec.showTotal !== 'boolean') {
      err('showTotal', '"showTotal" must be a boolean.');
    }
    if (spec.labels !== undefined && typeof spec.labels !== 'boolean') {
      err('labels', '"labels" must be a boolean.');
    }
    if (
      spec.cornerRadius !== undefined &&
      (typeof spec.cornerRadius !== 'number' || !Number.isFinite(spec.cornerRadius) || spec.cornerRadius < 0)
    ) {
      err('cornerRadius', '"cornerRadius" must be a non-negative number.');
    }
  
}

function validateSlope(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkField;
  void checkValueRef;
  void warn;

    if (spec.labels !== undefined && typeof spec.labels !== 'boolean') {
      err('labels', '"labels" must be a boolean.');
    }
    if (spec.colorByChange !== undefined && typeof spec.colorByChange !== 'boolean') {
      err('colorByChange', '"colorByChange" must be a boolean.');
    }
  
}

function validateDumbbell(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkField;
  void checkValueRef;
  void warn;

    if (spec.labels !== undefined && typeof spec.labels !== 'boolean') {
      err('labels', '"labels" must be a boolean.');
    }
    const SORTS = ['ascending', 'descending', 'gap'];
    if (spec.sort !== undefined && !SORTS.includes(spec.sort as string)) {
      err('sort', 'Expected "ascending", "descending", or "gap".', enumRepair('sort', spec.sort, SORTS));
    }
  
}

function validateMatrix(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkValueRef;
  void warn;

    const rows = spec.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
      err('rows', '"matrix" requires a non-empty "rows" array of field names.');
    } else {
      rows.forEach((f, i) => checkField(`rows[${i}]`, f));
    }
    const values = spec.values;
    if (!Array.isArray(values) || values.length === 0) {
      err('values', '"matrix" requires a non-empty "values" array of { field, op }.');
    } else {
      values.forEach((v, i) => {
        if (!isObject(v)) {
          err(`values[${i}]`, 'Each value must be an object { field, op }.');
          return;
        }
        checkField(`values[${i}].field`, v.field);
        if (typeof v.op !== 'string') err(`values[${i}].op`, 'Missing aggregation "op".');
        else if (!AGG_OPS.includes(v.op)) err(`values[${i}].op`, `Expected one of: ${AGG_OPS.join(', ')}.`, enumRepair(`values[${i}].op`, v.op, AGG_OPS));
        if (v.conditionalFormat !== undefined) validateConditionalFormat(`values[${i}].conditionalFormat`, v.conditionalFormat, err);
        if (v.negativeStyle !== undefined && !NEGATIVE_STYLES.includes(v.negativeStyle as string)) {
          err(`values[${i}].negativeStyle`, 'Expected "sign", "parens", "red", or "parens-red".', enumRepair(`values[${i}].negativeStyle`, v.negativeStyle, NEGATIVE_STYLES));
        }
        if (v.showAs !== undefined && !SHOW_AS.includes(v.showAs as string)) {
          err(`values[${i}].showAs`, 'Expected "value", "percentOfRow", "percentOfColumn", or "percentOfTotal".', enumRepair(`values[${i}].showAs`, v.showAs, SHOW_AS));
        }
        for (const key of ['prefix', 'suffix'] as const) {
          if (v[key] !== undefined && typeof v[key] !== 'string') err(`values[${i}].${key}`, `"${key}" must be a string.`);
        }
      });
    }
    const columns = spec.columns;
    if (columns !== undefined && !Array.isArray(columns)) {
      err('columns', '"columns" must be an array of field names.');
    } else if (Array.isArray(columns)) {
      columns.forEach((f, i) => checkField(`columns[${i}]`, f));
    }
    if (spec.density !== undefined && !DENSITIES.includes(spec.density as string)) {
      err('density', 'Expected "comfortable", "standard", or "compact".', enumRepair('density', spec.density, DENSITIES));
    }
    validateGridlines(spec, err);
    if (spec.subtotalPosition !== undefined && !SUBTOTAL_POSITIONS.includes(spec.subtotalPosition as string)) {
      err('subtotalPosition', 'Expected "top" or "bottom".', enumRepair('subtotalPosition', spec.subtotalPosition, SUBTOTAL_POSITIONS));
    }
    validateCount(spec, 'expandDepth', err);
    validateAxisSort(spec, 'columnSort', err);
    validateAxisSort(spec, 'rowSort', err);
  
}

const SUBTOTAL_POSITIONS = ['top', 'bottom'];
const GRIDLINES = ['horizontal', 'vertical', 'both', 'none'];
const SPARKLINE_TYPES = ['line', 'area', 'bar'];

function validateGridlines(spec: Record<string, unknown>, err: Reporter): void {
  if (spec.gridlines !== undefined && !GRIDLINES.includes(spec.gridlines as string)) {
    err('gridlines', 'Expected "horizontal", "vertical", "both", or "none".', enumRepair('gridlines', spec.gridlines, GRIDLINES));
  }
}

function validateCount(spec: Record<string, unknown>, key: string, err: Reporter): void {
  const value = spec[key];
  if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 0)) {
    err(key, `"${key}" must be a non-negative integer.`);
  }
}

/** `columnSort` / `rowSort`: `{ by: 'value' | 'label', valueIndex?, order? }`. */
function validateAxisSort(spec: Record<string, unknown>, key: 'columnSort' | 'rowSort', err: Reporter): void {
  const sort = spec[key];
  if (sort === undefined) return;
  if (!isObject(sort)) {
    err(key, `"${key}" must be an object { by, valueIndex?, order? }.`);
    return;
  }
  if (sort.by !== 'value' && sort.by !== 'label') err(`${key}.by`, 'Expected "value" or "label".');
  if (sort.valueIndex !== undefined &&
    (typeof sort.valueIndex !== 'number' || !Number.isInteger(sort.valueIndex) || sort.valueIndex < 0)) {
    err(`${key}.valueIndex`, '"valueIndex" must be a non-negative integer.');
  }
  if (sort.order !== undefined && sort.order !== 'asc' && sort.order !== 'desc') err(`${key}.order`, 'Expected "asc" or "desc".');
}

function validateSparkline(path: string, sparkline: unknown, err: Reporter): void {
  if (sparkline === undefined || typeof sparkline === 'boolean') return;
  if (!isObject(sparkline)) {
    err(path, '"sparkline" must be a boolean or an object { type?, color?, domain? }.');
    return;
  }
  if (sparkline.type !== undefined && !SPARKLINE_TYPES.includes(sparkline.type as string)) {
    err(`${path}.type`, 'Expected "line", "area", or "bar".', enumRepair(`${path}.type`, sparkline.type, SPARKLINE_TYPES));
  }
  if (sparkline.color !== undefined && typeof sparkline.color !== 'string') err(`${path}.color`, '"color" must be a color string.');
  if (sparkline.domain !== undefined && sparkline.domain !== 'row' && sparkline.domain !== 'column') {
    err(`${path}.domain`, 'Expected "row" or "column".');
  }
}

function validateTable(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkValueRef;
  void warn;

    const columns = spec.columns;
    if (columns !== undefined) {
      if (!Array.isArray(columns)) {
        err('columns', '"columns" must be an array of column definitions.');
      } else {
        columns.forEach((c, i) => {
          if (!isObject(c)) err(`columns[${i}]`, 'Each column must be an object.');
          else {
            checkField(`columns[${i}].field`, c.field);
            if (c.conditionalFormat !== undefined) validateConditionalFormat(`columns[${i}].conditionalFormat`, c.conditionalFormat, err);
            if (c.negativeStyle !== undefined && !NEGATIVE_STYLES.includes(c.negativeStyle as string)) {
              err(`columns[${i}].negativeStyle`, 'Expected "sign", "parens", "red", or "parens-red".', enumRepair(`columns[${i}].negativeStyle`, c.negativeStyle, NEGATIVE_STYLES));
            }
            for (const key of ['prefix', 'suffix', 'group'] as const) {
              if (c[key] !== undefined && typeof c[key] !== 'string') err(`columns[${i}].${key}`, `"${key}" must be a string.`);
            }
            for (const key of ['hidden', 'sortable', 'wrap'] as const) {
              if (c[key] !== undefined && typeof c[key] !== 'boolean') err(`columns[${i}].${key}`, `"${key}" must be a boolean.`);
            }
            if (c.total !== undefined && c.total !== false && (typeof c.total !== 'string' || !AGG_OPS.includes(c.total))) {
              err(`columns[${i}].total`, `Expected false or one of: ${AGG_OPS.join(', ')}.`);
            }
            validateSparkline(`columns[${i}].sparkline`, c.sparkline, err);
          }
        });
      }
    }
    if (spec.density !== undefined && !DENSITIES.includes(spec.density as string)) {
      err('density', 'Expected "comfortable", "standard", or "compact".', enumRepair('density', spec.density, DENSITIES));
    }
    validateGridlines(spec, err);
    validateCount(spec, 'frozenColumns', err);
    if (spec.totals !== undefined && typeof spec.totals !== 'boolean') {
      if (!isObject(spec.totals)) {
        err('totals', '"totals" must be a boolean or an object { label? }.');
      } else if (spec.totals.label !== undefined && typeof spec.totals.label !== 'string') {
        err('totals.label', '"label" must be a string.');
      }
    }
  
}

function validatePie(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkField;
  void checkValueRef;
  void warn;

    const labels = spec.labels;
    if (labels !== undefined && typeof labels !== 'boolean') {
      if (!isObject(labels)) {
        err('labels', '"labels" must be a boolean or a { show?, placement?, content?, minShare?, connector? } object.');
      } else {
        if (labels.show !== undefined && typeof labels.show !== 'boolean') {
          err('labels.show', '"show" must be a boolean.');
        }
        if (labels.placement !== undefined && !['inside', 'outside', 'auto'].includes(labels.placement as string)) {
          err('labels.placement', 'Expected "inside", "outside", or "auto".');
        }
        if (
          labels.content !== undefined &&
          !['percent', 'value', 'category', 'category-percent', 'category-value'].includes(labels.content as string)
        ) {
          err('labels.content', 'Expected "percent", "value", "category", "category-percent", or "category-value".');
        }
        if (
          labels.minShare !== undefined &&
          (typeof labels.minShare !== 'number' || labels.minShare < 0 || labels.minShare > 1)
        ) {
          err('labels.minShare', '"minShare" must be a number between 0 and 1.');
        }
        if (labels.connector !== undefined && !['slice', 'muted'].includes(labels.connector as string)) {
          err('labels.connector', 'Expected "slice" or "muted".');
        }
      }
    }
  
}

function validateChoropleth(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkField;
  void checkValueRef;

    const geo = spec.geo as { type?: unknown; features?: unknown } | undefined;
    if (!isObject(geo)) {
      err('geo', '"choropleth" requires a "geo" GeoJSON FeatureCollection.');
    } else if (geo.type !== 'FeatureCollection' || !Array.isArray(geo.features)) {
      err('geo', '"geo" must be a GeoJSON FeatureCollection with a "features" array.');
    } else if (geo.features.length === 0) {
      warn('geo', '"geo.features" is empty — the map will render nothing.');
    }
  
}

function validateCombo(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkValueRef;

    const layers = spec.layers;
    if (!Array.isArray(layers) || layers.length === 0) {
      err('layers', '"combo" requires a non-empty "layers" array (each with a "mark" and a "y" encoding).');
    } else {
      let hasBar = false;
      layers.forEach((layer, i) => {
        const base = `layers[${i}]`;
        if (!isObject(layer)) {
          err(base, 'Each combo layer must be an object { mark, encoding: { y }, axis? }.');
          return;
        }
        if (typeof layer.mark !== 'string' || !COMBO_MARKS.includes(layer.mark)) {
          err(`${base}.mark`, `Expected "mark" to be one of: ${COMBO_MARKS.join(', ')}.`, enumRepair(`${base}.mark`, layer.mark, COMBO_MARKS));
        } else if (layer.mark === 'bar') {
          hasBar = true;
        }
        const enc = layer.encoding;
        if (!isObject(enc) || !isObject(enc.y)) {
          err(`${base}.encoding.y`, 'Each combo layer requires an "encoding.y" field definition.');
        } else {
          validateFieldDef(`${base}.encoding.y`, enc.y, checkField, err, warn);
        }
        if (layer.axis !== undefined && !COMBO_AXES.includes(layer.axis as string)) {
          err(`${base}.axis`, 'Expected "left" or "right".', enumRepair(`${base}.axis`, layer.axis, COMBO_AXES));
        }
      });
      // Bars need a categorical x — warn when paired with a quantitative axis.
      const xType = isObject(spec.encoding) && isObject(spec.encoding.x) ? spec.encoding.x.type : undefined;
      if (hasBar && xType === 'quantitative') {
        warn('encoding.x', 'Combo bar layers read against a categorical x; a quantitative x will be treated as categories.');
      }
    }
  
}

function validateHistogram(spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, checkValueRef, err, warn } = ctx;
  void checkField;
  void checkValueRef;
  void warn;

    const bin = spec.bin;
    if (bin !== undefined) {
      if (!isObject(bin)) {
        err('bin', '"bin" must be an object { maxbins?, step?, extent?, nice? }.');
      } else {
        validateBinParams('bin', bin, err);
      }
    }
    if (spec.density !== undefined && typeof spec.density !== 'boolean') {
      err('density', '"density" must be a boolean.');
    }
    if (spec.cornerRadius !== undefined && (typeof spec.cornerRadius !== 'number' || spec.cornerRadius < 0)) {
      err('cornerRadius', '"cornerRadius" must be a non-negative number.');
    }
  
}

function validateSlicer(type: SlicerType, spec: Record<string, unknown>, ctx: ChartValidationContext): void {
  const { checkField, err } = ctx;

    checkField('field', spec.field);
    if (spec.param !== undefined && (typeof spec.param !== 'string' || spec.param === '')) {
      err('param', '"param" must be a non-empty string (defaults to the field name).');
    }
    if (spec.as !== undefined && spec.as !== 'filter' && spec.as !== 'highlight') {
      err('as', 'Expected "filter" or "highlight".');
    }
    const numberField = (key: string, min?: number) => {
      const v = spec[key];
      if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || (min != null && v < min))) {
        err(key, `"${key}" must be a finite number${min != null ? ` ≥ ${min}` : ''}.`);
      }
    };
    const boolField = (key: string) => {
      if (spec[key] !== undefined && typeof spec[key] !== 'boolean') {
        err(key, `"${key}" must be a boolean.`);
      }
    };
    if (type === 'dropdown') boolField('multiple');
    if (type === 'search') numberField('debounce', 0);
    if (type === 'list') {
      numberField('searchThreshold', 0);
      boolField('selectAll');
    }
    if (type === 'range') {
      numberField('min');
      numberField('max');
      numberField('step', 0);
      const lo = spec.min;
      const hi = spec.max;
      if (typeof lo === 'number' && typeof hi === 'number' && lo >= hi) {
        err('max', '"max" must be greater than "min".');
      }
    }
    if (type === 'dateRange') boolField('presets');
  
}
