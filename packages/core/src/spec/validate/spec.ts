import type { ChartSpec, ChartType } from '../types';
import { CHART_TYPES } from '../types';
import type { Datum } from '../../types';
import { dataFields } from '../../util/profile';
import { closest, suggestions } from '../suggest';
import { dataWarnings } from '../validate.data';
import { lintSpec } from '../lint';
import { validateDashboardCore } from './dashboard';
import { validateFieldDef, validatePalette, validateThemePalette, validateValueRef } from './fieldDef';
import { validateTransform } from './transform';
import { validateChartSpecific } from './charts';
import { validateInteraction } from './interaction';
import { validateAnnotations, validateFacet, validateInsights, validateTrendline } from './overlays';
import { validateSpecChrome } from './chrome';
import { fieldRepair, isObject, REQUIRED_CHANNELS, type Reporter, type ValidationError, type ValidationResult } from './common';

/**
 * Validate a chart spec, returning friendly, path-pointed errors and warnings.
 * Designed so an agent can read the messages and fix its spec without guessing.
 *
 * Validation is defensive: malformed JSON-like input reports a validation error
 * instead of throwing, and advisory lint/data-quality findings never block
 * rendering.
 */
function validateSpecInner(spec: unknown): ValidationResult {
  const errors: ValidationError[] = [];
  const warnings: ValidationError[] = [];
  const err = (path: string, message: string, extra?: Partial<ValidationError>) => errors.push({ path, message, ...extra });
  const warn = (path: string, message: string, extra?: Partial<ValidationError>) => warnings.push({ path, message, ...extra });

  if (!isObject(spec)) return { valid: false, errors: [{ path: '', message: 'Spec must be an object.' }], warnings: [] };
  if (spec.type === 'dashboard') return validateDashboard(spec);

  const type = validateType(spec, errors, warnings);
  if (!type) return { valid: false, errors, warnings };

  validatePalette(spec.palette, 'palette', err);
  validateThemePalette(spec.theme, warn);
  validateData(type, spec.data, err, warn);

  // Validate declarative transforms, then treat the columns they produce as
  // available downstream so an encoding referencing a transform output (e.g. an
  // aggregate's `as`) doesn't warn "field not found in data".
  const knownFields = validateTransformsAndFields(spec, err, warn);
  const checkField = makeFieldChecker(knownFields, err, warn);
  const checkValueRef = (path: string, ref: unknown, label: string, required: boolean) => validateValueRef(path, ref, label, required, checkField, err);

  validateEncoding(type, spec.encoding, checkField, err, warn);
  validateChartSpecific(type, spec, { checkField, checkValueRef, err, warn });
  validateInteraction(spec, err, warn);
  validateOverlays(type, spec, err, warn);
  validateSpecChrome(spec, err);
  runLintPass(spec, errors, warnings);

  return { valid: errors.length === 0, errors, warnings };
}

function validateType(spec: Record<string, unknown>, errors: ValidationError[], warnings: ValidationError[]): ChartType | null {
  const err = (path: string, message: string, extra?: Partial<ValidationError>) => errors.push({ path, message, ...extra });
  const type = spec.type as ChartType | undefined;
  if (!type) {
    err('type', 'Missing required "type". Expected one of: ' + CHART_TYPES.join(', ') + '.');
    return null;
  }
  if (!CHART_TYPES.includes(type)) {
    const cands = suggestions(String(type), CHART_TYPES);
    const best = closest(String(type), CHART_TYPES);
    const extra: Partial<ValidationError> = {};
    if (cands.length) extra.suggestion = { kind: 'chartType', candidates: cands };
    if (best) extra.fix = [{ op: 'replace', path: '/type', value: best }];
    err('type', `Unknown chart type "${String(type)}". Expected one of: ${CHART_TYPES.join(', ')}.`, extra);
    return null;
  }
  void warnings;
  return type;
}

function validateData(type: ChartType, data: unknown, err: Reporter, warn: Reporter): void {
  if (type !== 'kpi' && type !== 'gauge' && type !== 'bullet') {
    if (data === undefined) err('data', `"${type}" requires a "data" array of records.`);
    else if (!Array.isArray(data)) err('data', '"data" must be an array of records.');
    else if (data.length === 0) warn('data', '"data" is empty — the chart will render with no marks.');
  } else if (data !== undefined && !Array.isArray(data)) err('data', '"data" must be an array of records.');

  if (Array.isArray(data)) {
    data.forEach((row, i) => {
      if (!isObject(row) || row instanceof Date) err(`data[${i}]`, 'Each data row must be a record.');
    });
  }
}

function validateTransformsAndFields(spec: Record<string, unknown>, err: Reporter, warn: Reporter): Set<string> | null {
  const data = spec.data;
  const fieldsInData = Array.isArray(data) && data.length > 0 ? new Set(dataFields(data as Datum[])) : null;
  const transformOutputs = validateTransform(spec.transform, fieldsInData, err, warn);
  return fieldsInData && transformOutputs.size > 0 ? new Set([...fieldsInData, ...transformOutputs]) : fieldsInData;
}

function makeFieldChecker(knownFields: Set<string> | null, err: Reporter, warn: Reporter): (path: string, field: unknown) => void {
  return (path, field) => {
    if (typeof field !== 'string' || field === '') {
      err(path, 'Field reference must be a non-empty string.');
      return;
    }
    if (knownFields && !knownFields.has(field)) warn(path, `Field "${field}" was not found in any data row.`, fieldRepair(field, knownFields));
  };
}

/** Validate every present encoding channel, then ensure required channels exist. */
function validateEncoding(type: ChartType, encoding: unknown, checkField: (path: string, field: unknown) => void, err: Reporter, warn: Reporter): void {
  if (isObject(encoding)) {
    for (const [ch, channel] of Object.entries(encoding)) validateFieldDef(`encoding.${ch}`, channel, checkField, err, warn);
  }
  if (REQUIRED_CHANNELS[type].length === 0) return;
  if (!isObject(encoding)) {
    err('encoding', `"${type}" requires an "encoding" object.`);
    return;
  }
  for (const ch of REQUIRED_CHANNELS[type]) {
    if (!isObject(encoding[ch])) err(`encoding.${ch}`, `"${type}" requires the "${ch}" channel.`);
  }
}

function validateOverlays(type: ChartType, spec: Record<string, unknown>, err: Reporter, warn: Reporter): void {
  if (spec.annotations !== undefined) validateAnnotations(spec.annotations, type, err, warn);
  if (spec.insights !== undefined) validateInsights(spec.insights, type, err, warn);
  if (spec.trendline !== undefined) validateTrendline(spec.trendline, type, err, warn);
  if (spec.facet !== undefined) validateFacet(spec.facet, type, err, warn);
}

/** Best-practice lint pass (advisory). Never blocks rendering. */
function runLintPass(spec: Record<string, unknown>, errors: ValidationError[], warnings: ValidationError[]): void {
  try {
    for (const finding of lintSpec(spec as unknown as ChartSpec)) warnings.push(finding);
    if (errors.length === 0) {
      for (const finding of dataWarnings(spec as unknown as ChartSpec)) warnings.push(finding);
    }
  } catch {
    // Linting is best-effort; a rule bug must never break validation.
  }
}

/**
 * Validate a chart or dashboard spec, returning path-pointed structural errors
 * and advisory warnings. This function is pure and defensive: any unexpected
 * validator failure is converted into a root validation error rather than being
 * thrown to callers.
 */
export function validateSpec(spec: unknown): ValidationResult {
  try {
    return validateSpecInner(spec);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { valid: false, errors: [{ path: '', message: `Validation failed: ${message}` }], warnings: [] };
  }
}

/**
 * Validate a {@link DashboardSpec}: view-id uniqueness, grid placement, each
 * view's nested spec (recursively, inheriting the dashboard's data so a view
 * doesn't error on "missing data"), the cross-interaction surface, and explicit
 * link references. Messages are path-pointed (e.g. `views[2].spec.encoding.x`).
 *
 * Like {@link validateSpec}, this function is defensive and reports unexpected
 * validator failures as root validation errors.
 */
export function validateDashboard(spec: Record<string, unknown>): ValidationResult {
  try {
    return validateDashboardCore(spec, validateSpec);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { valid: false, errors: [{ path: '', message: `Dashboard validation failed: ${message}` }], warnings: [] };
  }
}

/**
 * Validate a spec and return it typed as a {@link ChartSpec}. Throws a readable
 * error listing every structural validation problem when the spec is invalid.
 */
export function assertValidSpec(spec: unknown): ChartSpec {
  const { valid, errors } = validateSpec(spec);
  if (!valid) {
    const detail = errors.map((e) => `  - ${e.path || '(root)'}: ${e.message}`).join('\n');
    throw new Error(`Invalid Graphein chart spec:\n${detail}`);
  }
  return spec as ChartSpec;
}
