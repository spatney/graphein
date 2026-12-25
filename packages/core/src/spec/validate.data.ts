import type { Datum, FieldType } from '../types';
import type { ChartSpec, FieldDef } from './types';
import type { ValidationError } from './validate';
import { toPointer } from './jsonpatch';
import { textFindings, type ColumnUse } from './textValues';
import { accessor, inferType } from '../util/data';
import { countUsable, isMissingValue, usable, type ProfileField } from '../util/profile';

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Aggregates that read whether a value is there, not what it is. */
const COUNTS: ReadonlySet<unknown> = new Set(['count', 'countDistinct']);

/** Channels that say nothing about a mark when blank: its label, its range, its share done. */
const BLANK_BY_DESIGN = /^encoding\.(label|yMin|yMax|progress|volume)\./;
/** A row of a network can name a node and its group without linking it to anything. */
const BLANK_WITHOUT_LINK = /^encoding\.(target|value|group)\./;

/** Charts whose x is a scale of numbers or dates, so text there most likely was meant to be one. */
const CONTINUOUS_X: ReadonlySet<ChartSpec['type']> = new Set(['scatter', 'line', 'area']);

/** Where the format of a column's values is set, if the spec leaves it to the default. */
function openFormat(spec: ChartSpec, path: string): string | undefined {
  const owner = path === 'value.field' || path === 'field' ? '' : toPointer(path.replace(/\.?field$/, ''));
  const value = owner.split('/').slice(1).reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], spec);
  return object(value) && value.format === undefined && /^(?:value\.field|field|encoding\..*|layers\[.*|values\[.*)$/.test(path) ? `${owner}/format` : undefined;
}

const NOUNS: Record<FieldType, string> = { quantitative: 'numbers', temporal: 'dates', nominal: 'names', ordinal: 'names' };

/** A few of the values that do not read as `type`, in parentheses. */
function examplesOf(rows: readonly Datum[], field: string, type: FieldType): string {
  const read = accessor(field);
  const examples = new Set<string>();
  for (const row of rows) {
    const value = read(row);
    if (isMissingValue(value) || usable(value, type)) continue;
    const text = JSON.stringify(typeof value === 'number' ? String(value) : value) ?? typeof value;
    examples.add(text.length > 40 ? `${text.slice(0, 39)}…` : text);
    if (examples.size === 3) break;
  }
  return examples.size ? ` (${[...examples].join(', ')})` : '';
}

/** Data quality of the effective `rows` is advisory, independent of the spec's structural validity. */
export function dataWarnings(spec: ChartSpec, rows: readonly Datum[]): ValidationError[] {
  if (rows.length === 0) return textFindings(spec, rows, []);
  const references: { path: string; ref: ProfileField }[] = [];
  const add = (path: string, field: unknown, type?: FieldType) => {
    if (typeof field === 'string' && field) references.push({ path, ref: { field, ...(type ? { type } : {}) } });
  };
  if ('encoding' in spec) {
    const encoding = spec.encoding as Record<string, FieldDef | undefined>;
    for (const [channel, ref] of Object.entries(encoding ?? {})) {
      if (!ref?.field) continue;
      let type = ref.type;
      if (['value', 'theta', 'size', 'y2', 'open', 'high', 'low', 'close', 'progress', 'longitude', 'latitude'].includes(channel)) type = 'quantitative';
      if (channel === 'y' && spec.type !== 'heatmap') type = 'quantitative';
      if (channel === 'x' && spec.type === 'histogram') type = 'quantitative';
      if (channel === 'date') type = 'temporal';
      if (channel === 'color' && ['heatmap', 'calendarHeatmap', 'choropleth'].includes(spec.type)) type = 'quantitative';
      if (['series', 'category', 'group', 'source', 'target', 'stage', 'key', 'task', 'label'].includes(channel) ||
        (spec.type === 'heatmap' && (channel === 'x' || channel === 'y')) || COUNTS.has(ref.aggregate)) type = 'nominal';
      add(`encoding.${channel}.field`, ref.field, type);
    }
  }
  if (spec.type === 'sunburst' && Array.isArray(spec.levels)) {
    spec.levels.forEach((field, i) => add(`levels[${i}]`, field, 'nominal'));
  }
  if (spec.type === 'combo') {
    spec.layers.forEach((layer, i) => {
      add(`layers[${i}].encoding.y.field`, layer.encoding.y.field, 'quantitative');
    });
  }
  if (spec.type === 'kpi' || spec.type === 'gauge' || spec.type === 'bullet') {
    const addValue = (path: string, ref: unknown) => {
      if (object(ref)) add(`${path}.field`, ref.field,
        ref.aggregate === 'count' || ref.aggregate === 'countDistinct' ? 'nominal' : 'quantitative');
    };
    addValue('value', spec.value);
    if ('target' in spec) addValue('target', spec.target);
    if ('compare' in spec) addValue('compare', spec.compare);
    if ('delta' in spec) addValue('delta', spec.delta);
  }
  if (spec.type === 'matrix') {
    spec.rows.forEach((field, i) => add(`rows[${i}]`, field, 'nominal'));
    spec.columns?.forEach((field, i) => add(`columns[${i}]`, field, 'nominal'));
    spec.values.forEach((value, i) => add(`values[${i}].field`, value.field,
      value.op === 'count' || value.op === 'countDistinct' ? 'nominal' : 'quantitative'));
  }
  if (spec.type === 'table') {
    // Sparkline columns hold arrays of numbers by design; they are not scalar fields.
    spec.columns?.forEach((column, i) => {
      if (!column.sparkline) add(`columns[${i}].field`, column.field);
    });
  }
  if ('field' in spec) {
    add('field', spec.field, spec.type === 'range' ? 'quantitative' : spec.type === 'dateRange' ? 'temporal' : 'nominal');
  }
  const typeOf = (ref: ProfileField): FieldType => ref.type ?? inferType(rows, ref.field);
  const uses = references.flatMap(({ path, ref }): ColumnUse[] => {
    const type = typeOf(ref);
    const use = { path, field: ref.field, formatPath: openFormat(spec, path) };
    if (type === 'quantitative' || type === 'temporal') return [{ ...use, type }];
    // Untyped text on such an axis: numbers on a scatter plot, or dates in an order that is not the default one.
    if (path !== 'encoding.x.field' || ref.type || !CONTINUOUS_X.has(spec.type)) return [];
    return [{ ...use, type: 'temporal' }, ...(spec.type === 'scatter' ? [{ ...use, type: 'quantitative' as const }] : [])];
  });
  const findings = textFindings(spec, rows, uses);
  const readable = new Set(findings.map(({ path }) => path));
  const counted = new Map<string, ReturnType<typeof countUsable>>();
  for (const { path, ref } of references) {
    const type = typeOf(ref);
    const key = `${type} ${ref.field}`;
    const evidence = counted.get(key) ?? countUsable(rows, ref.field, type);
    counted.set(key, evidence);
    const { inspectedRows, present, missing, valid, invalid } = evidence;
    if (present === 0) continue;
    if (invalid && !readable.has(path)) findings.push({
      path, rule: 'data-invalid-values', severity: 'warning', requiresDecision: true, evidence: { ...evidence },
      message: `"${ref.field}" should hold ${NOUNS[type]}, but ${invalid} of its ${valid + invalid} values ${invalid === 1 ? 'does' : 'do'} not read as one${examplesOf(rows, ref.field, type)} and cannot be drawn. Correct or remove them, or draw another column.`,
    });
    if (missing && !BLANK_BY_DESIGN.test(path) && !(spec.type === 'network' && BLANK_WITHOUT_LINK.test(path))) findings.push({
      path, rule: 'data-missing-values', severity: 'info', requiresDecision: false, evidence: { ...evidence },
      message: `"${ref.field}" is missing in ${missing} of ${inspectedRows} rows. Missing values are not zero; sparse rows are not structural errors.`,
    });
  }
  return findings;
}
