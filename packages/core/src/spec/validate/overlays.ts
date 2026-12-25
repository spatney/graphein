import type { ChartType } from '../types';
import { chartTypesWhere } from '../chartDefinitions';
import { toPointer } from '../jsonpatch';
import { checkNumber, isObject, type FieldChecker, type Reporter } from './common';

const ANNOTATABLE_TYPES = ['line', 'area', 'bar', 'scatter', 'combo', 'histogram', 'box', 'violin', 'gantt', 'candlestick'];
const INSIGHTABLE_TYPES = ['line', 'area', 'bar'];
const TRENDABLE_TYPES = ['scatter', 'line', 'area'];
const REGRESSIONS = ['linear', 'polynomial', 'exponential', 'logarithmic', 'power'];
/** Which methods each trendline option applies to. */
const TRENDLINE_TUNING: Record<string, readonly string[]> = {
  degree: ['polynomial'],
  span: ['loess'],
  window: ['movingAverage'],
  confidence: REGRESSIONS,
  forecast: REGRESSIONS,
};
const FACETABLE_TYPES = chartTypesWhere((definition) => definition.facetable);

/** `insights` marks peaks and outliers, which only line/area/bar can show. */
export function validateInsights(chartType: ChartType, warn: Reporter): void {
  if (!INSIGHTABLE_TYPES.includes(chartType)) warn('insights', `Auto-insights are only drawn on line/area/bar charts; ignored for "${chartType}".`);
}

/** A regression needs a continuous or temporal x, so any other host (e.g. a band-axis bar) ignores `trendline`. */
export function validateTrendline(trendline: unknown, chartType: ChartType, err: Reporter, warn: Reporter): void {
  if (!TRENDABLE_TYPES.includes(chartType)) {
    warn('trendline', `A trendline needs a continuous or temporal x-axis (scatter/line/area); ignored for "${chartType}".`);
  } else if (isObject(trendline) && typeof trendline.strokeWidth === 'number' && trendline.strokeWidth < 0) {
    err('trendline.strokeWidth', '"strokeWidth" must be a non-negative number.');
  }
  if (isObject(trendline)) validateTrendlineTuning(trendline, err, warn);
}

function validateTrendlineTuning(trendline: Record<string, unknown>, err: Reporter, warn: Reporter): void {
  const number = (key: string, valid: (value: number) => boolean, expected: string): void => {
    const value = trendline[key];
    if (typeof value === 'number' && Number.isFinite(value) && !valid(value)) err(`trendline.${key}`, `"${key}" must be ${expected}.`);
  };
  number('degree', (n) => Number.isInteger(n) && n >= 2 && n <= 6, 'a whole number from 2 to 6');
  number('span', (n) => n > 0 && n <= 1, 'above 0 and at most 1');
  number('window', (n) => Number.isInteger(n) && n >= 2, 'a whole number of at least 2');
  number('forecast', (n) => n >= 0, 'zero or more steps');
  number('confidence', (n) => n > 0 && n < 1, 'true or a level between 0 and 1');
  const method = String(trendline.method ?? 'linear');
  for (const [key, methods] of Object.entries(TRENDLINE_TUNING)) {
    if (trendline[key] && !methods.includes(method)) {
      warn(`trendline.${key}`, `"${key}" has no effect on a "${method}" trendline; it applies to: ${methods.join(', ')}.`);
    }
  }
}

/** `facet` needs a `field` and a whole number of `columns`; only some chart types can draw panels. */
export function validateFacet(facet: unknown, chartType: ChartType, checkField: FieldChecker, err: Reporter, warn: Reporter): void {
  if (!isObject(facet)) {
    err('facet', '"facet" must be a { field, columns?, sort?, format? } object.');
    return;
  }
  if (typeof facet.field !== 'string' || facet.field === '') err('facet.field', '"facet.field" must be a non-empty field name.');
  else checkField('facet.field', facet.field);
  if (facet.columns !== undefined && (typeof facet.columns !== 'number' || !Number.isInteger(facet.columns) || facet.columns < 1)) err('facet.columns', '"facet.columns" must be a positive integer.');
  if (!FACETABLE_TYPES.has(chartType)) warn('facet', `Faceting is only drawn on ${[...FACETABLE_TYPES].join('/')} charts; ignored for "${chartType}".`);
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
    warn('annotations', `Annotations are only drawn on cartesian, combo, histogram, gantt and candlestick charts; ignored for "${chartType}".`);
    return;
  }
  annotations.forEach((ann, i) => {
    if (isObject(ann)) validateAnnotation(`annotations[${i}]`, ann, err, warn);
  });
}

/** Names of a directed line in other libraries, with the axis they imply. */
const DIRECTED_LINES: Record<string, 'x' | 'y'> = { vline: 'x', vertical: 'x', hline: 'y', horizontal: 'y' };

const isPosition = (v: unknown): boolean => typeof v === 'number' || typeof v === 'string' || v instanceof Date;

function validateAnnotation(p: string, ann: Record<string, unknown>, err: Reporter, warn: Reporter): void {
  const lineAxis = typeof ann.type === 'string' ? DIRECTED_LINES[ann.type.toLowerCase()] : undefined;
  if (lineAxis) {
    err(`${p}.type`, `Expected "line", "band", "zone", or "point"; write a ${lineAxis === 'x' ? 'vertical' : 'horizontal'} line as { type: "line", axis: "${lineAxis}" }.`, {
      fix: [{ op: 'replace', path: toPointer(`${p}.type`), value: 'line' }, { op: 'add', path: toPointer(`${p}.axis`), value: lineAxis }],
    });
  }
  checkNumber(`${p}.fillOpacity`, ann.fillOpacity, { min: 0, max: 1 }, err);
  for (const key of ['strokeWidth', 'markerRadius'] as const) checkNumber(`${p}.${key}`, ann[key], { min: 0 }, err);
  if (ann.type === 'point') {
    if (!isPosition(ann.x) || !isPosition(ann.y)) err(p, 'A point annotation needs both "x" and "y" (number, category, or date).');
    return;
  }
  if (lineAxis || ann.type === 'line' || (ann.type === undefined && ann.value !== undefined)) {
    if (!isPosition(ann.value)) err(`${p}.value`, 'A reference line needs a "value" (number, category, or date).');
  } else if (!isPosition(ann.from) || !isPosition(ann.to)) {
    err(p, 'A band/zone needs both "from" and "to" (number, category, or date).');
  }
  if (ann.value !== undefined && (ann.from !== undefined || ann.to !== undefined)) warn(p, 'Provide either "value" (a line) or "from"/"to" (a band) — not both.');
}
