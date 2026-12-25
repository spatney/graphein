/** The `window` transform: running and row-relative calculations within a group. */

import type { Datum } from '../../types';
import type { WindowOp, WindowTransform } from './types';
import { accessor, toNumber } from '../../util/data';
import { sum } from '../../util/math';
import { groupRows } from './group';
import { compareKeys, orderKeys, sortRows } from './order';

/**
 * Apply a {@link WindowTransform}. Rows keep their input order; `sort` only sets
 * the order the calculation walks. Ops run in sequence, so a later one can read
 * a column an earlier one wrote.
 */
export function applyWindow(transform: WindowTransform, data: Datum[]): Datum[] {
  const out = data.map((row) => ({ ...row }));
  for (const group of groupRows(out, transform.groupby)) {
    const rows = transform.sort ? sortRows(group.rows, transform.sort) : group.rows;
    for (const op of transform.window) {
      const results = compute(op, rows, transform.sort);
      rows.forEach((row, i) => (row[op.as] = results[i]));
    }
  }
  return out;
}

function compute(op: WindowOp, rows: readonly Datum[], sort: WindowTransform['sort']): unknown[] {
  const values = op.field === undefined ? [] : rows.map(accessor(op.field));
  switch (op.op) {
    case 'rowNumber':
      return rows.map((_, i) => i + 1);
    case 'rank':
    case 'denseRank':
      return ranks(op, rows, sort);
    case 'lag':
    case 'lead': {
      const shift = (op.offset ?? 1) * (op.op === 'lag' ? -1 : 1);
      return rows.map((_, i) => values[i + shift] ?? null);
    }
    case 'delta':
    case 'pctChange': {
      const numbers = values.map(toNumber);
      const offset = op.offset ?? 1;
      return numbers.map((value, i) => {
        const before = i >= offset ? numbers[i - offset] : NaN;
        return finiteOrNull(op.op === 'delta' ? value - before : (value - before) / Math.abs(before));
      });
    }
    case 'cumsum': {
      let total: number | null = null;
      return values.map(toNumber).map((value) => (total = Number.isNaN(value) ? total : (total ?? 0) + value));
    }
    case 'share': {
      const numbers = values.map(toNumber);
      const total = sum(numbers.filter((value) => !Number.isNaN(value)));
      return numbers.map((value) => finiteOrNull(value / total));
    }
    case 'movingAverage':
      return movingAverage(values.map(toNumber), op.frame ?? 1);
  }
}

const finiteOrNull = (value: number): number | null => (Number.isFinite(value) ? value : null);

/**
 * Ranks start at 1 and ties share one. A `field` ranks its largest value first;
 * without it the rank follows the window's `sort`.
 */
function ranks({ op, field }: WindowOp, rows: readonly Datum[], sort: WindowTransform['sort']): (number | null)[] {
  const keys = field === undefined ? [sort ?? []].flat() : [{ field, order: 'descending' as const }];
  const ordered = field === undefined ? rows : sortRows(rows, keys);
  const columns = keys.map((key) => orderKeys(ordered.map(accessor(key.field))));
  const position = new Map<Datum, number | null>();
  let rank = 0;
  ordered.forEach((row, i) => {
    const tied = i > 0 && columns.every((column) => sameKey(column[i], column[i - 1]));
    if (!tied) rank = op === 'denseRank' ? rank + 1 : i + 1;
    position.set(row, columns.length > 0 && columns[0][i] === null ? null : rank);
  });
  return rows.map((row) => position.get(row)!);
}

function sameKey(a: number | string | null, b: number | string | null): boolean {
  return a === b || (a !== null && b !== null && compareKeys(a, b) === 0);
}

/** Mean of the usable values in each row's frame; frames shrink at the edges. */
function movingAverage(values: readonly number[], frame: number | [number, number]): (number | null)[] {
  const [before, after] = Array.isArray(frame) ? frame : [frame - 1, 0];
  const length = before + after + 1;
  let total = 0;
  let count = 0;
  let stale = length;
  const add = (i: number, sign: 1 | -1): void => {
    if (i < 0 || i >= values.length || Number.isNaN(values[i])) return;
    total += sign * values[i];
    count += sign;
  };
  return values.map((_, i) => {
    if (stale++ >= length) {
      // Re-sum once per frame length: adding and removing values forever would accumulate rounding error.
      stale = 1;
      total = 0;
      count = 0;
      for (let j = i - before; j <= i + after && j < values.length; j++) add(j, 1);
    } else {
      add(i - before - 1, -1);
      add(i + after, 1);
    }
    return count > 0 ? total / count : null;
  });
}
