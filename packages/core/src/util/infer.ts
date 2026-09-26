import type { Datum, FieldType } from '../types';
import { looksTemporalString } from './calendar';

function readField(datum: Datum, field: string): unknown {
  if (datum == null || typeof datum !== 'object') return undefined;
  if (field in datum) return datum[field];
  if (field.indexOf('.') === -1) return undefined;
  let cur: unknown = datum;
  for (const part of field.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function finiteNumericString(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') return false;
  const n = Number(trimmed);
  return Number.isFinite(n);
}

/** Infer the channel type of a single scalar using Graphein's canonical classifier. */
export function inferValueType(value: unknown): FieldType | undefined {
  if (value == null) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? 'quantitative' : undefined;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : 'temporal';
  if (typeof value === 'boolean') return 'nominal';
  if (typeof value === 'string') {
    if (value.trim() === '') return undefined;
    if (finiteNumericString(value)) return 'quantitative';
    if (looksTemporalString(value)) return 'temporal';
    return 'nominal';
  }
  return 'nominal';
}

/** Infer a field type from non-empty sampled values: numbers first, then dates, else nominal. */
export function inferFieldType(data: readonly Datum[], field: string, sample = 200): FieldType {
  const limit = Math.max(0, Math.floor(sample));
  let total = 0;
  let numbers = 0;
  let dates = 0;
  for (let i = 0; i < data.length && total < limit; i++) {
    const t = inferValueType(readField(data[i], field));
    if (!t) continue;
    total++;
    if (t === 'quantitative') numbers++;
    else if (t === 'temporal') dates++;
  }
  if (total === 0) return 'nominal';
  if (numbers / total >= 0.8) return 'quantitative';
  if (dates / total >= 0.8) return 'temporal';
  return 'nominal';
}

/** Infer types for every scalar field present in the first rows of the dataset. */
export function inferFieldTypes(data: readonly Datum[]): Record<string, FieldType> {
  const fields = new Set<string>();
  const visit = (row: Datum, prefix: string) => {
    if (row == null || typeof row !== 'object' || row instanceof Date || Array.isArray(row)) return;
    for (const key of Object.keys(row)) {
      const path = prefix ? `${prefix}.${key}` : key;
      fields.add(path);
      const value = row[key];
      if (value && typeof value === 'object' && !(value instanceof Date) && !Array.isArray(value)) {
        visit(value as Datum, path);
      }
    }
  };
  for (let i = 0; i < Math.min(data.length, 20); i++) visit(data[i], '');
  const out: Record<string, FieldType> = {};
  for (const field of fields) out[field] = inferFieldType(data, field);
  return out;
}
