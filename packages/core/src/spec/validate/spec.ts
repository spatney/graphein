import type { ChartSpec, ChartType } from '../types';
import { CHART_TYPES } from '../types';
import type { Datum } from '../../types';
import { getField, inferType, toKey } from '../../util/data';
import { dataFields } from '../../util/profile';
import { pointerSegment, type JsonPatchOp } from '../jsonpatch';
import { chartDefinition } from '../chartDefinitions';
import { channelSynonyms, closestName, suggestNames } from '../suggest';
import { foreignLibrary } from '../foreign/detect';
import { applyTransforms } from '../transform';
import type { Transform } from '../transform';
import { dataWarnings } from '../validate.data';
import { lintRows } from '../lint';
import { validateDashboardCore } from './dashboard';
import { nameCounted, validateFieldDef, validatePalette, validateThemePalette, validateValueRef } from './fieldDef';
import { validateTransform } from './transform';
import { validateChartSpecific } from './charts';
import { validateInteraction } from './interaction';
import { validateLocale } from './locale';
import { validateMarks } from './marks';
import { validateAnnotations, validateFacet, validateInsights, validateTrendline } from './overlays';
import { validateShape } from './shape';
import { fieldRepair, isObject, REQUIRED_CHANNELS, type FieldChecker, type Reporter, type ValidationError, type ValidationResult } from './common';

/** Columns of each dataset seen during one call, so a dashboard scans shared rows once. */
type ColumnCache = Map<unknown, ReadonlySet<string>>;

/**
 * Validate a chart spec, returning friendly, path-pointed errors and warnings.
 * Designed so an agent can read the messages and fix its spec without guessing.
 *
 * Validation is defensive: malformed JSON-like input reports a validation error
 * instead of throwing, and advisory lint/data-quality findings never block
 * rendering.
 */
function validateSpecInner(spec: unknown, columns: ColumnCache = new Map()): ValidationResult {
  const errors: ValidationError[] = [];
  const warnings: ValidationError[] = [];
  const err = (path: string, message: string, extra?: Partial<ValidationError>) => errors.push({ path, message, ...extra });
  const warn = (path: string, message: string, extra?: Partial<ValidationError>) => warnings.push({ path, message, ...extra });

  if (!isObject(spec)) return { valid: false, errors: [{ path: '', message: 'Spec must be an object.' }], warnings: [] };
  const library = foreignLibrary(spec);
  if (library) return { valid: false, errors: [{ path: '', message: `This is a ${library} spec. repairSpec() (or translateSpec()) turns it into a Graphein spec.` }], warnings: [] };
  if (spec.type === 'dashboard') return validateDashboardWith(spec, columns);

  const type = validateType(spec, err);
  if (!type) return { valid: false, errors, warnings };

  validatePalette(spec.palette, 'palette', err);
  validateThemePalette(spec.theme, warn);
  validateLocale(spec.locale, err, warn);
  validateData(type, spec.data, err, warn);

  const effective = validateTransforms(spec, columns, errors, err, warn);
  const checkField = makeFieldChecker(effective, err, warn);
  const checkValueRef = (path: string, ref: unknown, label: string, required: boolean) => validateValueRef(path, ref, label, required, checkField, err);

  validateEncoding(type, spec.encoding, effective.rows, checkField, err, warn);
  validateColorMap(type, spec, effective.rows, warn);
  validateChartSpecific(type, spec, { checkField, checkValueRef, err, warn });
  validateMarks(type, spec, warn);
  validateInteraction(spec, err, warn, checkField);
  validateOverlays(type, spec, checkField, err, warn);
  validateShape(type, spec, errors, warnings, checkField);
  runLintPass(spec, effective.rows, errors, warnings);

  return { valid: errors.length === 0, errors, warnings };
}

/** Options that a chart type name from another library implies beyond the type itself. */
function impliedOptions(name: string, spec: Record<string, unknown>): JsonPatchOp[] {
  const implied: [string, unknown][] = [];
  if (/^do(?:ugh)?nut/i.test(name)) implied.push(['donut', true]);
  if (/^(?:horizontal|h)[-_ ]?bar|^barh$/i.test(name)) implied.push(['orientation', 'horizontal']);
  if (/^stacked/i.test(name)) implied.push(['stack', true]);
  return implied.filter(([key]) => spec[key] === undefined).map(([key, value]) => ({ op: 'add', path: `/${key}`, value }));
}

/** The chart type a name most likely means; "map" depends on whether the data has coordinates or regions. */
function closestChartType(name: string, spec: Record<string, unknown>): string | undefined {
  const compound = /^(?:horizontal|stacked|grouped|h)[-_ ]?(bar|column|area)|^(bar)h$/i.exec(name);
  const encoding = isObject(spec.encoding) ? spec.encoding : {};
  if (/^(?:geo)?map$/i.test(name) && (encoding.longitude !== undefined || encoding.latitude !== undefined)) return 'bubbleMap';
  return closestName(compound ? (compound[1] ?? compound[2]) : name, CHART_TYPES);
}

function validateType(spec: Record<string, unknown>, err: Reporter): ChartType | null {
  const type = spec.type as ChartType | undefined;
  if (!type) {
    // What Vega-Lite calls it, in a spec that is otherwise one of ours.
    const best = typeof spec.mark === 'string' ? closestChartType(spec.mark, spec) : undefined;
    err('type', 'Missing required "type". Expected one of: ' + CHART_TYPES.join(', ') + '.', {
      ...(best ? { suggestion: { kind: 'chartType', candidates: [best] }, fix: [{ op: 'add', path: '/type', value: best }, { op: 'remove', path: '/mark' }] } : {}),
    });
    return null;
  }
  if (!CHART_TYPES.includes(type)) {
    const name = String(type);
    const best = closestChartType(name, spec);
    const candidates = suggestNames(name, CHART_TYPES);
    err('type', `Unknown chart type "${name}". Expected one of: ${CHART_TYPES.join(', ')}.`, {
      ...(best || candidates.length ? { suggestion: { kind: 'chartType', candidates: best ? [best, ...candidates.filter((value) => value !== best)] : candidates } } : {}),
      ...(best ? { fix: [{ op: 'replace', path: '/type', value: best }, ...impliedOptions(name, spec)] } : {}),
    });
    return null;
  }
  return type;
}

const MAX_ROW_ERRORS = 5;

function validateData(type: ChartType, data: unknown, err: Reporter, warn: Reporter): void {
  if (type !== 'kpi' && type !== 'gauge' && type !== 'bullet') {
    if (data === undefined) err('data', `"${type}" requires a "data" array of records.`);
    else if (!Array.isArray(data)) err('data', '"data" must be an array of records.');
    else if (data.length === 0) warn('data', '"data" is empty — the chart will render with no marks.');
  } else if (data !== undefined && !Array.isArray(data)) err('data', '"data" must be an array of records.');

  if (Array.isArray(data)) {
    let invalid = 0;
    data.forEach((row, i) => {
      if ((!isObject(row) || row instanceof Date) && ++invalid <= MAX_ROW_ERRORS) err(`data[${i}]`, 'Each data row must be a record.');
    });
    if (invalid > MAX_ROW_ERRORS) err('data', `${invalid} rows are not records; each must be an object such as { month: "2024-01", users: 42 }.`);
  }
}

interface EffectiveData {
  /** Rows after `transform`, or the raw rows when the pipeline cannot run. */
  rows: Datum[];
  /** Columns before `transform`. */
  raw: ReadonlySet<string>;
  /** Columns an encoding can use, or null when unknown. */
  fields: ReadonlySet<string> | null;
}

/** Validate the pipeline and run it once; every later check reads the rows it produces. */
function validateTransforms(spec: Record<string, unknown>, columns: ColumnCache, errors: readonly ValidationError[], err: Reporter, warn: Reporter): EffectiveData {
  const rows = (Array.isArray(spec.data) ? spec.data : []) as Datum[];
  const known = columns.get(rows) ?? new Set(dataFields(rows));
  columns.set(rows, known);
  const errorsBefore = errors.length;
  let doubtful = false;
  const fields = validateTransform(spec.transform, rows.length ? known : null, err, (...finding) => {
    doubtful = true;
    warn(...finding);
  });
  if (errors.length > errorsBefore || !Array.isArray(spec.transform) || spec.transform.length === 0) return { rows, raw: known, fields };
  try {
    const output = applyTransforms(spec.transform as Transform[], rows);
    if (rows.length && !output.length && !doubtful) {
      warn('transform', `"transform" leaves none of the ${rows.length} rows, so there is nothing to draw. Check the values its "filter" compares.`, { rule: 'transform-leaves-nothing', severity: 'warning', requiresDecision: true });
    }
    return { rows: output, raw: known, fields: output.length ? new Set(dataFields(output)) : fields };
  } catch {
    // Malformed rows, which are reported on their own.
    return { rows, raw: known, fields };
  }
}

function makeFieldChecker({ fields, raw }: EffectiveData, err: Reporter, warn: Reporter): FieldChecker {
  return (path, field) => {
    if (typeof field !== 'string' || field === '') {
      err(path, 'Field reference must be a non-empty string.');
      return;
    }
    if (!fields || fields.has(field)) return;
    const message = raw.has(field)
      ? `Field "${field}" is in the data but not in the rows "transform" produces, which have: ${[...fields].join(', ')}.`
      : `Field "${field}" was not found in any data row.`;
    warn(path, message, fieldRepair(field, fields));
  };
}

/** Move a definition given under another channel name to the required channel it stands for. */
function channelRepair(channel: string, encoding: Record<string, unknown>, required: readonly string[]): Partial<ValidationError> {
  const source = channelSynonyms(channel).find((name) => encoding[name] !== undefined && !required.includes(name));
  return source
    ? { suggestion: { kind: 'channel', candidates: [channel] }, fix: [{ op: 'add', path: `/encoding/${channel}`, value: encoding[source] }, { op: 'remove', path: `/encoding/${source}` }] }
    : {};
}

/** Every channel that some chart reads, except those validateMarks has advice about. */
const CHANNELS: ReadonlySet<string> = /* @__PURE__ */ new Set(CHART_TYPES.flatMap((type) => usedChannels(type)).filter((channel) => !/^y(?:2|Min|Max)$/.test(channel)));

function usedChannels(type: ChartType): string[] {
  const { encodingChannels, optionalChannels } = chartDefinition(type);
  return [...encodingChannels, ...optionalChannels];
}

/** Channels that split marks by a category, each of which some charts read under another name. */
const SPLITS = ['series', 'color', 'group'];

/** Warn about channels this type of chart does not read, and move a split to the channel that does it here. */
function reportUnusedChannels(type: ChartType, encoding: Record<string, unknown>, rows: readonly Datum[], warn: Reporter): void {
  const used = usedChannels(type);
  if (used.length === 0) return;
  for (const [channel, def] of Object.entries(encoding)) {
    if (!isObject(def) || used.includes(channel) || !CHANNELS.has(channel)) continue;
    const field = typeof def.field === 'string' ? def.field : '';
    const splits = SPLITS.includes(channel) && (def.type ?? inferType(rows, field)) !== 'quantitative';
    const repeats = Object.entries(encoding).some(([name, other]) => name !== channel && used.includes(name) && isObject(other) && other.field === field);
    const target = splits && !repeats ? SPLITS.find((name) => used.includes(name) && encoding[name] === undefined) : undefined;
    const remove: JsonPatchOp = { op: 'remove', path: `/encoding/${channel}` };
    warn(`encoding.${channel}`, `"${type}" has no "${channel}" channel${target ? `; it splits by "${target}"` : ', so this is ignored'}. It reads: ${used.join(', ')}.`, {
      ...(target ? { suggestion: { kind: 'channel', candidates: [target] }, fix: [{ op: 'add', path: `/encoding/${target}`, value: def }, remove] } : repeats ? { fix: [remove] } : {}),
    });
  }
}

/** Channels whose values take the colors of a palette; a chart uses the first of them it has. */
const COLORED = ['series', 'color', 'group', 'stage', 'category'];

/** Check that a palette with a color per value names values there are. Some may well be missing from today's rows. */
function validateColorMap(type: ChartType, { palette, encoding }: Record<string, unknown>, rows: readonly Datum[], warn: Reporter): void {
  if (!isObject(palette) || !isObject(encoding) || rows.length === 0) return;
  const used = usedChannels(type);
  const fieldOf = (channel: string | undefined): string | undefined => {
    const def = channel === undefined ? undefined : encoding[channel];
    return isObject(def) && typeof def.field === 'string' ? def.field : undefined;
  };
  const valuesOf = (field: string): Set<string> => new Set(rows.map((row) => toKey(getField(row, field))));
  const names = Object.keys(palette);
  const field = fieldOf(COLORED.find((channel) => used.includes(channel) && fieldOf(channel) !== undefined));
  if (field === undefined) {
    const axis = used.includes('color') ? fieldOf('x') : undefined;
    if (axis === undefined) return;
    const meant = names.some((name) => valuesOf(axis).has(name));
    warn('palette', `"palette" has a color per value, but no channel colors by a field.${meant ? ` Add "encoding.color" with "${axis}".` : ''}`,
      meant ? { fix: [{ op: 'add', path: '/encoding/color', value: { field: axis } }] } : {});
    return;
  }
  const values = valuesOf(field);
  const unknown = names.filter((name) => !values.has(name));
  for (const name of unknown) {
    const best = closestName(name, [...values].filter((value) => palette[value] === undefined));
    if (best === undefined) continue;
    warn(`palette.${name}`, `"${name}" is not a value of "${field}". Did you mean "${best}"?`, {
      suggestion: { kind: 'enum', candidates: [best] },
      fix: [{ op: 'add', path: `/palette/${pointerSegment(best)}`, value: palette[name] }, { op: 'remove', path: `/palette/${pointerSegment(name)}` }],
    });
  }
  if (unknown.length === names.length) warn('palette', `None of the names in "palette" is a value of "${field}", so it colors nothing.`, {});
}

/** Validate every present encoding channel, then ensure required channels exist. */
function validateEncoding(type: ChartType, encoding: unknown, rows: readonly Datum[], checkField: FieldChecker, err: Reporter, warn: Reporter): void {
  if (isObject(encoding)) {
    for (const [ch, channel] of Object.entries(encoding)) {
      // `series: split ? {…} : undefined` is how code leaves a channel out.
      if (channel === undefined) continue;
      const path = `encoding.${ch}`;
      validateFieldDef(path, nameCounted(path, channel, Object.values(encoding), err), checkField, err, warn);
    }
  }
  const required = REQUIRED_CHANNELS[type];
  if (isObject(encoding)) reportUnusedChannels(type, encoding, rows, warn);
  if (required.length === 0) return;
  if (!isObject(encoding)) {
    err('encoding', `"${type}" requires an "encoding" object.`);
    return;
  }
  // One definition can only stand in for one channel, so later ones see what earlier ones took.
  const unused = { ...encoding };
  for (const ch of required) {
    // A malformed definition is already reported as such.
    if (encoding[ch] !== undefined) continue;
    const repair = channelRepair(ch, unused, required);
    err(`encoding.${ch}`, `"${type}" requires the "${ch}" channel.`, repair);
    const taken = repair.fix?.[1]?.path.split('/').pop();
    if (taken) delete unused[taken];
  }
}

/** What the option types cannot express about parts any chart may carry; validateShape checks the rest. */
function validateOverlays(type: ChartType, spec: Record<string, unknown>, checkField: FieldChecker, err: Reporter, warn: Reporter): void {
  if (spec.annotations !== undefined) validateAnnotations(spec.annotations, type, err, warn);
  if (spec.insights) validateInsights(type, warn);
  if (spec.trendline) validateTrendline(spec.trendline, type, err, warn);
  if (spec.facet !== undefined) validateFacet(spec.facet, type, checkField, err, warn);
  if (isObject(spec.debug) && typeof spec.debug.rows === 'number' && spec.debug.rows < 0) err('debug.rows', '"rows" must not be negative.');
}

/** Best-practice lint pass (advisory). Never blocks rendering. */
function runLintPass(spec: Record<string, unknown>, rows: Datum[], errors: ValidationError[], warnings: ValidationError[]): void {
  try {
    warnings.push(...lintRows(spec as unknown as ChartSpec, rows));
    if (errors.length === 0) warnings.push(...dataWarnings(spec as unknown as ChartSpec, rows));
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
  return validateSafely(spec);
}

function validateSafely(spec: unknown, columns?: ColumnCache): ValidationResult {
  try {
    return validateSpecInner(spec, columns);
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
  return validateDashboardWith(spec, new Map());
}

function validateDashboardWith(spec: Record<string, unknown>, columns: ColumnCache): ValidationResult {
  try {
    return validateDashboardCore(spec, (child) => validateSafely(child, columns));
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
