/** The `pivot`, `lookup` and `impute` transforms: widen, join and complete rows. */

import type { Datum } from '../../types';
import type { ImputeTransform, LookupTransform, PivotTransform } from './types';
import { aggregateRaw, aggregateValues } from '../../pivot';
import { formatLocalISODate } from '../../util/calendar';
import { accessor, toKey, toNumber } from '../../util/data';
import { groupKeyRow, groupRows } from './group';
import { compareKeys, orderKeys } from './order';

const columnName = (value: unknown): string => (value instanceof Date ? formatLocalISODate(value) : toKey(value));

/** Apply a {@link PivotTransform}. Every output row carries every new column (null where nothing matched). */
export function applyPivot(transform: PivotTransform, data: Datum[]): Datum[] {
  const { pivot, value, groupby, op = 'sum' } = transform;
  const readName = accessor(pivot);
  const readValue = accessor(value);
  const names = new Set<string>();
  for (const row of data) names.add(columnName(readName(row)));
  names.delete('');
  return groupRows(data, groupby).map((group) => {
    const cells = new Map<string, unknown[]>();
    for (const row of group.rows) {
      const name = columnName(readName(row));
      const values = cells.get(name);
      if (values) values.push(readValue(row));
      else cells.set(name, [readValue(row)]);
    }
    const out = groupKeyRow(groupby, group.keys);
    for (const name of names) out[name] = cells.has(name) ? aggregateRaw(cells.get(name)!, op) : null;
    return out;
  });
}

/** Apply a {@link LookupTransform}: a left join, so unmatched rows stay with null columns. */
export function applyLookup(transform: LookupTransform, data: Datum[]): Datum[] {
  const { from, as = from.fields } = transform;
  const readKey = accessor(from.key);
  const index = new Map<string, Datum>();
  for (const row of from.data) {
    const key = toKey(readKey(row));
    if (!index.has(key)) index.set(key, row);
  }
  const read = accessor(transform.lookup);
  const reads = from.fields.map((field) => accessor(field));
  return data.map((row) => {
    const match = index.get(toKey(read(row)));
    const out: Datum = { ...row };
    reads.forEach((readField, i) => (out[as[i] ?? from.fields[i]] = match ? (readField(match) ?? null) : null));
    return out;
  });
}

/**
 * Apply an {@link ImputeTransform}: every group gets a row for every `key` seen
 * anywhere in the data. Rows come out group by group, ordered by key.
 */
export function applyImpute(transform: ImputeTransform, data: Datum[]): Datum[] {
  const { impute, key, groupby = [] } = transform;
  const allKeys = groupRows(data, [key]).map((group) => group.keys[0]);
  const positions = orderKeys(allKeys);
  const ordered = allKeys
    .map((value, i) => ({ value, position: positions[i] }))
    .filter((entry): entry is { value: unknown; position: number | string } => entry.position !== null)
    .sort((a, b) => compareKeys(a.position, b.position));
  const spacing = ordered.map(({ position }, i) => (typeof position === 'number' ? position : i));

  return groupRows(data, groupby).flatMap((group) => {
    const byKey = new Map<string, Datum[]>();
    for (const { keys, rows } of groupRows(group.rows, [key])) byKey.set(toKey(keys[0]), rows);
    const rows: Datum[] = [];
    const at: number[] = [];
    ordered.forEach(({ value }, i) => {
      for (const row of byKey.get(toKey(value)) ?? [{ ...groupKeyRow(groupby, group.keys), [key]: value }]) {
        rows.push(row);
        at.push(spacing[i]);
      }
    });
    const values = rows.map(accessor(impute));
    const filled = fill(values, at, transform);
    const complete = rows.map((row, i) => (filled[i] === values[i] ? row : { ...row, [impute]: filled[i] }));
    return [...complete, ...(byKey.get('') ?? [])];
  });
}

function fill(values: readonly unknown[], at: readonly number[], { method = 'value', value = null }: ImputeTransform): unknown[] {
  const missing = values.map((v) => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v)));
  if (method === 'value' || method === 'mean') {
    const constant = method === 'value' ? value : aggregateValues(values, 'mean');
    return values.map((v, i) => (missing[i] ? constant : v));
  }
  const following: number[] = [];
  for (let i = values.length - 1, next = -1; i >= 0; i--) following[i] = missing[i] ? next : (next = i);
  let previous = -1;
  return values.map((v, i) => {
    if (!missing[i]) {
      previous = i;
      return v;
    }
    if (previous < 0) return null;
    if (method === 'previous') return values[previous];
    const next = following[i];
    if (next < 0) return null;
    const from = toNumber(values[previous]);
    const share = at[next] === at[previous] ? 0 : (at[i] - at[previous]) / (at[next] - at[previous]);
    const result = from + (toNumber(values[next]) - from) * share;
    return Number.isFinite(result) ? result : null;
  });
}
