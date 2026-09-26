/** The `filter` transform: keep rows satisfying a declarative JSON predicate. */

import type { Datum } from '../../types';
import type { FilterPredicate, FilterTransform } from './types';
import { accessor, toDate, toKey, toNumber } from '../../util/data';
import { isTemporalValue, temporalRangeBound } from '../../util/calendar';

/** Coerce a value to a comparable number (numeric first, then temporal). */
function toComparable(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  const n = toNumber(value);
  if (!Number.isNaN(n)) return n;
  const d = toDate(value);
  return d ? d.getTime() : NaN;
}

function compareBound(value: unknown, bound: unknown, op: 'gt' | 'gte' | 'lt' | 'lte'): boolean {
  if (isTemporalValue(value)) {
    const date = toDate(value);
    const b = temporalRangeBound(bound, op === 'lt' || op === 'lte' ? 'max' : 'min');
    if (!date || Number.isNaN(b.time)) return false;
    const c = date.getTime();
    if (op === 'gt') return c > b.time;
    if (op === 'gte') return c >= b.time;
    if (b.exclusive) return c < b.time;
    return op === 'lt' ? c < b.time : c <= b.time;
  }
  const t = toComparable(bound);
  const c = toComparable(value);
  if (Number.isNaN(c) || Number.isNaN(t)) return false;
  if (op === 'gt') return c > t;
  if (op === 'gte') return c >= t;
  if (op === 'lt') return c < t;
  return c <= t;
}

function inRange(value: unknown, left: unknown, right: unknown): boolean {
  if (isTemporalValue(value)) {
    const date = toDate(value);
    const leftMin = temporalRangeBound(left, 'min');
    const leftMax = temporalRangeBound(left, 'max');
    const rightMin = temporalRangeBound(right, 'min');
    const rightMax = temporalRangeBound(right, 'max');
    if (!date || Number.isNaN(leftMin.time) || Number.isNaN(leftMax.time) ||
      Number.isNaN(rightMin.time) || Number.isNaN(rightMax.time)) return false;
    const [lower, upper] = leftMin.time <= rightMin.time
      ? [leftMin, rightMax]
      : [rightMin, leftMax];
    const c = date.getTime();
    return c >= lower.time && (upper.exclusive ? c < upper.time : c <= upper.time);
  }
  const a = toComparable(left);
  const b = toComparable(right);
  const min = Math.min(a, b);
  const max = Math.max(a, b);
  const c = toComparable(value);
  return !Number.isNaN(c) && c >= min && c <= max;
}

/**
 * Compile a {@link FilterPredicate} into a fast `row → boolean` tester, hoisting
 * accessors and lookup sets out of the per-row path. An unrecognized leaf shape
 * compiles to "match nothing" (validation flags it as an error first).
 */
export function compilePredicate(pred: FilterPredicate): (row: Datum) => boolean {
  if ('and' in pred) {
    const parts = pred.and.map(compilePredicate);
    return (row) => parts.every((p) => p(row));
  }
  if ('or' in pred) {
    const parts = pred.or.map(compilePredicate);
    return (row) => parts.some((p) => p(row));
  }
  if ('not' in pred) {
    const inner = compilePredicate(pred.not);
    return (row) => !inner(row);
  }

  const read = accessor(pred.field);
  if ('equals' in pred) {
    const want = toKey(pred.equals);
    return (row) => toKey(read(row)) === want;
  }
  if ('ne' in pred) {
    const want = toKey(pred.ne);
    return (row) => toKey(read(row)) !== want;
  }
  if ('oneOf' in pred) {
    const want = new Set(pred.oneOf.map((x) => toKey(x)));
    return (row) => want.has(toKey(read(row)));
  }
  if ('contains' in pred) {
    const q = String(pred.contains).toLowerCase();
    return (row) => {
      const raw = read(row);
      return raw != null && String(raw).toLowerCase().includes(q);
    };
  }
  if ('valid' in pred) {
    const wantValid = pred.valid !== false;
    return (row) => {
      const raw = read(row);
      const ok = raw != null && !(typeof raw === 'number' && Number.isNaN(raw));
      return ok === wantValid;
    };
  }
  if ('range' in pred) {
    return (row) => inRange(read(row), pred.range[0], pred.range[1]);
  }
  if ('gt' in pred) {
    return (row) => compareBound(read(row), pred.gt, 'gt');
  }
  if ('gte' in pred) {
    return (row) => compareBound(read(row), pred.gte, 'gte');
  }
  if ('lt' in pred) {
    return (row) => compareBound(read(row), pred.lt, 'lt');
  }
  if ('lte' in pred) {
    return (row) => compareBound(read(row), pred.lte, 'lte');
  }
  return () => false;
}

/** Apply a {@link FilterTransform}, returning a new array of matching rows. */
export function applyFilter(transform: FilterTransform, data: Datum[]): Datum[] {
  const test = compilePredicate(transform.filter);
  return data.filter(test);
}
