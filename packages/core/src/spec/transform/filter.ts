/** The `filter` transform: keep rows satisfying a declarative JSON predicate. */

import type { Datum } from '../../types';
import type { FilterPredicate, FilterTransform } from './types';
import { accessor, toKey, toNumber, toTime } from '../../util/data';
import { dateOnlyPeriod, isTemporalValue, temporalInstant } from '../../util/calendar';
import { foldText } from '../../util/text';

const YEAR = /^\d{4}$/;

/** A bound read once: its number, and the period it names in epoch ms (`end` exclusive). NaN where it has none. */
interface Bound {
  number: number;
  start: number;
  end: number;
}

function readBound(raw: unknown): Bound {
  const number = raw instanceof Date ? NaN : toNumber(raw);
  const period = dateOnlyPeriod(typeof raw === 'number' ? String(raw) : raw);
  if (period) return { number, start: period.start.getTime(), end: period.endExclusive.getTime() };
  const start = typeof raw === 'number' ? raw : toTime(raw);
  return { number, start, end: start + 1 };
}

/** Epoch ms of a row value. Plain numbers are epochs, except four digits, which only a year writes. */
function instantOf(value: unknown): number {
  if (typeof value !== 'number') return temporalInstant(value);
  return YEAR.test(String(value)) ? temporalInstant(String(value)) : value;
}

/**
 * Compare a row value to the bounds: as numbers when every side is numeric, else
 * as dates. A value that can be read as neither never matches.
 */
function comparison(
  bounds: readonly Bound[],
  numeric: (value: number) => boolean,
  temporal: (time: number) => boolean,
): (value: unknown) => boolean {
  const boundIsNumber = bounds.every((bound) => !Number.isNaN(bound.number));
  const boundIsDate = bounds.every((bound) => !Number.isNaN(bound.start));
  return (value) => {
    if (boundIsNumber && !(value instanceof Date)) {
      const number = toNumber(value);
      if (!Number.isNaN(number)) return numeric(number);
    }
    if (!boundIsDate) return false;
    const time = instantOf(value);
    return !Number.isNaN(time) && temporal(time);
  };
}

function rangeTest(left: unknown, right: unknown): (value: unknown) => boolean {
  const bounds = [left, right].filter((bound) => bound != null).map(readBound);
  // A missing end leaves the range open; a reversed pair is the same interval.
  const lowest = (key: 'number' | 'start'): number => (left == null ? -Infinity : Math.min(...bounds.map((bound) => bound[key])));
  const highest = (key: 'number' | 'end'): number => (right == null ? Infinity : Math.max(...bounds.map((bound) => bound[key])));
  const [min, max, start, end] = [lowest('number'), highest('number'), lowest('start'), highest('end')];
  return comparison(
    bounds,
    (value) => value >= min && value <= max,
    (time) => time >= start && time < end,
  );
}

/** Match by key, and dates by instant, so a `Date` equals the ISO string (or year number) for the same moment. */
function membershipTest(wanted: readonly unknown[]): (value: unknown) => boolean {
  const keys = new Set(wanted.map(toKey));
  const instants = new Set(
    wanted.map((value) => (typeof value === 'number' ? String(value) : value)).filter(isTemporalValue).map(temporalInstant),
  );
  if (instants.size === 0) return (value) => keys.has(toKey(value));
  return (value) => keys.has(toKey(value)) || instants.has(temporalInstant(value));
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
  const test = compileLeaf(pred);
  return (row) => test(read(row));
}

function compileLeaf(pred: Extract<FilterPredicate, { field: string }>): (value: unknown) => boolean {
  if ('equals' in pred) return membershipTest([pred.equals]);
  if ('ne' in pred) {
    const same = membershipTest([pred.ne]);
    return (value) => !same(value);
  }
  if ('oneOf' in pred) return membershipTest(pred.oneOf);
  if ('contains' in pred) {
    const query = foldText(String(pred.contains));
    return (value) => value != null && foldText(String(value)).includes(query);
  }
  if ('valid' in pred) {
    const wantValid = pred.valid !== false;
    return (value) => (value != null && !Number.isNaN(value instanceof Date ? value.getTime() : value)) === wantValid;
  }
  if ('range' in pred) return rangeTest(pred.range[0], pred.range[1]);
  // `gt` and `lt` are the exact complements of `lte` and `gte`: a date-only bound stands for its whole period.
  if ('gt' in pred) {
    const bound = readBound(pred.gt);
    return comparison([bound], (value) => value > bound.number, (time) => time >= bound.end);
  }
  if ('gte' in pred) {
    const bound = readBound(pred.gte);
    return comparison([bound], (value) => value >= bound.number, (time) => time >= bound.start);
  }
  if ('lt' in pred) {
    const bound = readBound(pred.lt);
    return comparison([bound], (value) => value < bound.number, (time) => time < bound.start);
  }
  if ('lte' in pred) {
    const bound = readBound(pred.lte);
    return comparison([bound], (value) => value <= bound.number, (time) => time < bound.end);
  }
  return () => false;
}

/** Apply a {@link FilterTransform}, returning a new array of matching rows. */
export function applyFilter(transform: FilterTransform, data: Datum[]): Datum[] {
  const test = compilePredicate(transform.filter);
  return data.filter(test);
}
