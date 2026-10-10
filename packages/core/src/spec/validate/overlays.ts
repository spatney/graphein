import type { ChartType } from '../types';
import { chartTypesWhere } from '../chartDefinitions';
import { enumRepair, isObject, type Reporter } from './common';

const ANNOTATION_TYPES = ['line', 'band', 'zone', 'point'];
const LABEL_POSITIONS = ['start', 'middle', 'end'];
const ANNOTATABLE_TYPES = ['line', 'area', 'bar', 'scatter', 'box', 'gantt', 'candlestick'];
const INSIGHTABLE_TYPES = ['line', 'area', 'bar'];
const TRENDABLE_TYPES = ['scatter', 'line', 'area'];
const TRENDLINE_METHODS = ['linear'];
const FACETABLE_TYPES = chartTypesWhere((definition) => definition.facetable);
const FACET_SORTS = ['ascending', 'descending', 'none'];

/**
 * Validate `insights` — the auto-annotation opt-in. Accepts `true`/`false`, or an
 * `{ max?, min?, outliers? }` object of booleans. Only line/area/bar draw insights,
 * so any other host gets an advisory warning.
 */
export function validateInsights(insights: unknown, chartType: ChartType, err: Reporter, warn: Reporter): void {
  if (typeof insights !== 'boolean' && !isObject(insights)) {
    err('insights', '"insights" must be a boolean or an { max?, min?, outliers? } object.');
    return;
  }
  if (insights && !INSIGHTABLE_TYPES.includes(chartType)) {
    warn('insights', `Auto-insights are only drawn on line/area/bar charts; ignored for "${chartType}".`);
    return;
  }
  if (isObject(insights)) {
    for (const key of ['max', 'min', 'outliers'] as const) {
      if (insights[key] !== undefined && typeof insights[key] !== 'boolean') err(`insights.${key}`, `"${key}" must be a boolean.`);
    }
  }
}

/**
 * Validate `trendline` — the derived line-of-best-fit overlay. Accepts
 * `true`/`false`, or a `{ method?, groupBy?, label?, color?, strokeWidth?,
 * strokeDash? }` object. A regression needs a continuous/temporal x, so any
 * other host (e.g. a band-axis bar) gets an advisory warning.
 */
export function validateTrendline(trendline: unknown, chartType: ChartType, err: Reporter, warn: Reporter): void {
  if (typeof trendline !== 'boolean' && !isObject(trendline)) {
    err('trendline', '"trendline" must be a boolean or a { method?, groupBy?, label?, color?, strokeWidth?, strokeDash? } object.');
    return;
  }
  if (trendline && !TRENDABLE_TYPES.includes(chartType)) {
    warn('trendline', `A trendline needs a continuous or temporal x-axis (scatter/line/area); ignored for "${chartType}".`);
    return;
  }
  if (!isObject(trendline)) return;
  if (trendline.method !== undefined && !TRENDLINE_METHODS.includes(trendline.method as string)) err('trendline.method', 'Expected "linear".', enumRepair('trendline.method', trendline.method, TRENDLINE_METHODS));
  for (const key of ['groupBy', 'label'] as const) {
    if (trendline[key] !== undefined && typeof trendline[key] !== 'boolean') err(`trendline.${key}`, `"${key}" must be a boolean.`);
  }
  if (trendline.color !== undefined && typeof trendline.color !== 'string') err('trendline.color', '"color" must be a CSS color string.');
  if (trendline.strokeWidth !== undefined && (typeof trendline.strokeWidth !== 'number' || !Number.isFinite(trendline.strokeWidth) || trendline.strokeWidth < 0)) err('trendline.strokeWidth', '"strokeWidth" must be a non-negative number.');
  if (trendline.strokeDash !== undefined && (!Array.isArray(trendline.strokeDash) || trendline.strokeDash.some((n) => typeof n !== 'number'))) err('trendline.strokeDash', '"strokeDash" must be an array of numbers.');
}

/**
 * Validate `facet` — small-multiples faceting. Requires a `field`; `columns` must
 * be a positive integer; `sort` is one of ascending/descending/none. Faceting only
 * applies to line/area/bar/scatter, so any other host gets an advisory warning.
 */
export function validateFacet(facet: unknown, chartType: ChartType, err: Reporter, warn: Reporter): void {
  if (!isObject(facet)) {
    err('facet', '"facet" must be a { field, columns?, sort? } object.');
    return;
  }
  if (typeof facet.field !== 'string' || facet.field === '') err('facet.field', '"facet.field" must be a non-empty field name.');
  if (facet.columns !== undefined && (typeof facet.columns !== 'number' || !Number.isInteger(facet.columns) || facet.columns < 1)) err('facet.columns', '"facet.columns" must be a positive integer.');
  if (facet.sort !== undefined && !FACET_SORTS.includes(facet.sort as string)) err('facet.sort', 'Expected "ascending", "descending", or "none".', enumRepair('facet.sort', facet.sort, FACET_SORTS));
  if (!FACETABLE_TYPES.has(chartType)) warn('facet', `Faceting is only drawn on line/area/bar/scatter charts; ignored for "${chartType}".`);
}

/**
 * Validate `annotations` — reference lines, bands, and threshold zones. A `line`
 * needs a `value`; a `band`/`zone` needs `from` and `to`. Annotations only draw
 * on cartesian charts, so a non-cartesian host gets an advisory warning.
 */
export function validateAnnotations(annotations: unknown, chartType: ChartType, err: Reporter, warn: Reporter): void {
  if (!Array.isArray(annotations)) {
    err('annotations', '"annotations" must be an array of reference lines/bands.');
    return;
  }
  if (!ANNOTATABLE_TYPES.includes(chartType)) {
    warn('annotations', `Annotations are only drawn on cartesian, gantt and candlestick charts; ignored for "${chartType}".`);
    return;
  }
  annotations.forEach((ann, i) => validateAnnotation(`annotations[${i}]`, ann, err, warn));
}

function isScalarValue(v: unknown): boolean {
  return typeof v === 'number' || typeof v === 'string' || v instanceof Date;
}

function validateAnnotation(p: string, ann: unknown, err: Reporter, warn: Reporter): void {
  if (!isObject(ann)) {
    err(p, 'Each annotation must be an object.');
    return;
  }
  validateAnnotationKind(p, ann, err);
  if (ann.type === 'point') validatePointAnnotation(p, ann, err);
  else validateLineOrBandAnnotation(p, ann, err, warn);
  validateAnnotationStyle(p, ann, err);
}

function validateAnnotationKind(p: string, ann: Record<string, unknown>, err: Reporter): void {
  if (ann.type !== undefined && !ANNOTATION_TYPES.includes(ann.type as string)) err(`${p}.type`, 'Expected "line", "band", "zone", or "point".', enumRepair(`${p}.type`, ann.type, ANNOTATION_TYPES));
  if (ann.axis !== undefined && ann.axis !== 'x' && ann.axis !== 'y') err(`${p}.axis`, 'Expected "x" or "y".', enumRepair(`${p}.axis`, ann.axis, ['x', 'y']));
}

function validatePointAnnotation(p: string, ann: Record<string, unknown>, err: Reporter): void {
  if (!isScalarValue(ann.x) || !isScalarValue(ann.y)) err(p, 'A point annotation needs both "x" and "y" (number, category, or date).');
  if (ann.markerRadius !== undefined && (typeof ann.markerRadius !== 'number' || !Number.isFinite(ann.markerRadius))) err(`${p}.markerRadius`, '"markerRadius" must be a finite number.');
}

function validateLineOrBandAnnotation(p: string, ann: Record<string, unknown>, err: Reporter, warn: Reporter): void {
  const isLine = ann.type === 'line' || (ann.type === undefined && ann.value !== undefined);
  if (isLine) {
    if (!isScalarValue(ann.value)) err(`${p}.value`, 'A reference line needs a "value" (number, category, or date).');
  } else if (!isScalarValue(ann.from) || !isScalarValue(ann.to)) {
    err(p, 'A band/zone needs both "from" and "to" (number, category, or date).');
  }
  if (ann.value !== undefined && (ann.from !== undefined || ann.to !== undefined)) warn(p, 'Provide either "value" (a line) or "from"/"to" (a band) — not both.');
}

function validateAnnotationStyle(p: string, ann: Record<string, unknown>, err: Reporter): void {
  if (ann.label !== undefined && typeof ann.label !== 'string') err(`${p}.label`, '"label" must be a string.');
  if (ann.color !== undefined && typeof ann.color !== 'string') err(`${p}.color`, '"color" must be a color string.');
  for (const key of ['strokeWidth', 'fillOpacity'] as const) {
    if (ann[key] !== undefined && (typeof ann[key] !== 'number' || !Number.isFinite(ann[key]))) err(`${p}.${key}`, `"${key}" must be a finite number.`);
  }
  if (ann.strokeDash !== undefined && (!Array.isArray(ann.strokeDash) || ann.strokeDash.some((n) => typeof n !== 'number' || !Number.isFinite(n)))) err(`${p}.strokeDash`, '"strokeDash" must be an array of numbers.');
  if (ann.labelPosition !== undefined && !LABEL_POSITIONS.includes(ann.labelPosition as string)) err(`${p}.labelPosition`, 'Expected "start", "middle", or "end".', enumRepair(`${p}.labelPosition`, ann.labelPosition, LABEL_POSITIONS));
}
