import type { Datum } from '../types';

/** Read a (possibly nested, dot-separated) field from a record. */
export function getField(datum: Datum, field: string): unknown {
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
