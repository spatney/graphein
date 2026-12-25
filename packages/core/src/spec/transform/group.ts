import type { Datum } from '../../types';
import { accessor, toKey } from '../../util/data';

export interface RowGroup {
  /** The original (not stringified) `groupby` values. */
  keys: unknown[];
  rows: Datum[];
}

/** Partition rows by `groupby` in first-seen order; without fields, everything is one group. */
export function groupRows(data: readonly Datum[], groupby: readonly string[] = []): RowGroup[] {
  if (groupby.length === 0) return [{ keys: [], rows: data as Datum[] }];
  const reads = groupby.map((field) => accessor(field));
  const groups = new Map<string, RowGroup>();
  for (const row of data) {
    const keys = reads.map((read) => read(row));
    const id = keys.map(toKey).join('\u0000');
    const group = groups.get(id);
    if (group) group.rows.push(row);
    else groups.set(id, { keys, rows: [row] });
  }
  return [...groups.values()];
}

/** A new row holding a group's key columns. */
export function groupKeyRow(groupby: readonly string[], keys: readonly unknown[]): Datum {
  const out: Datum = {};
  groupby.forEach((field, i) => (out[field] = keys[i]));
  return out;
}
