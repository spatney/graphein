import type { FieldType } from '../types';
import type { ChartSpec, FieldDef } from './types';
import type { ValidationError } from './validate';
import { applyTransforms } from './transform';
import { profileData, type ProfileField } from '../util/profile';

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Data quality is advisory, independent of the spec's structural validity. */
export function dataWarnings(spec: ChartSpec): ValidationError[] {
  const raw = spec.data ?? [];
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const data = spec.transform?.length ? applyTransforms(spec.transform, raw) : raw;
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
      if (['series', 'category', 'group', 'source', 'target', 'stage', 'key', 'task'].includes(channel) ||
        (spec.type === 'heatmap' && (channel === 'x' || channel === 'y'))) type = 'nominal';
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
  if (!references.length) return [];
  const profiles = profileData(data, { fields: references.map(({ ref }) => ref) }).columns;
  const findings: ValidationError[] = [];
  references.forEach(({ path }, i) => {
    const profile = profiles[i];
    if (profile.present === 0) return;
    const { inspectedRows, present, missing, valid, invalid } = profile;
    const evidence = { inspectedRows, present, missing, valid, invalid };
    if (invalid) findings.push({
      path, rule: 'data-invalid-values', severity: 'warning', requiresDecision: true, evidence,
      message: `"${profile.field}" has ${invalid} non-missing values that cannot be represented as ${profile.expectedType ?? profile.type}; ${valid} values remain usable. Choose how to handle them explicitly.`,
    });
    if (missing) findings.push({
      path, rule: 'data-missing-values', severity: 'info', requiresDecision: false, evidence,
      message: `"${profile.field}" is missing in ${missing} of ${inspectedRows} rows. Missing values are not zero; sparse rows are not structural errors.`,
    });
  });
  return findings;
}
