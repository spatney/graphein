/**
 * Predicate engine — pure, dependency-free matching of data rows against a
 * resolved {@link SelectionValue}.
 *
 * Used by both consumers of a selection: **filter** (keep matching rows) and
 * **highlight** (test each mark to decide emphasis vs. dim). Kept side-effect
 * free so it unit-tests in node and runs cheaply per mark.
 */

import type { Datum } from '../types';
import type {
  FilterClause,
  LiteralPredicate,
  SelectionValue,
} from '../spec/selection';
import { accessor, hasField, toDate, toKey, toNumber } from '../util/data';
import { isTemporalValue, temporalRangeBound } from '../util/calendar';
import { foldText } from '../util/text';

/**
 * What an empty selection resolves to when its param declares `empty: 'none'`:
 * a constraint no row satisfies. Compared by identity.
 */
export const MATCH_NOTHING: SelectionValue = Object.freeze({ kind: 'point', fields: [], tuples: [] });

/** A selection with no constraint (null, empty set/point/text) matches all. */
export function isEmptyValue(value: SelectionValue | null | undefined): boolean {
  if (value == null) return true;
  switch (value.kind) {
    case 'point':
      return value.tuples.length === 0 || value.fields.length === 0;
    case 'set':
      return value.values.length === 0;
    case 'text':
      return value.query.trim() === '';
    case 'range':
      return value.min == null && value.max == null;
  }
}

/** Coerce a value to a comparable number (numeric first, then temporal). */
function toComparable(value: unknown): number {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  const n = toNumber(value);
  if (!Number.isNaN(n)) return n;
  const d = toDate(value);
  return d ? d.getTime() : NaN;
}

function temporalAwareKey(value: unknown, temporal: boolean): string {
  if (!temporal) return toKey(value);
  const date = toDate(value);
  return date ? toKey(date) : toKey(value);
}

function selectionValueHasTemporal(value: unknown): boolean {
  return isTemporalValue(value);
}

function rangeMatcher(
  minValue: unknown,
  maxValue: unknown,
  maxExclusive = false,
): (value: unknown) => boolean {
  const numericMin = minValue != null ? toComparable(minValue) : -Infinity;
  const numericMax = maxValue != null ? toComparable(maxValue) : Infinity;
  const lower = minValue != null ? temporalRangeBound(minValue, 'min') : { time: -Infinity, exclusive: false };
  const upper = maxValue != null ? temporalRangeBound(maxValue, 'max') : { time: Infinity, exclusive: false };
  const hasTemporalBounds = !Number.isNaN(lower.time) && !Number.isNaN(upper.time);
  return (value) => {
    if (hasTemporalBounds && isTemporalValue(value)) {
      const date = toDate(value);
      if (!date) return false;
      const c = date.getTime();
      return c >= lower.time && (upper.exclusive || maxExclusive ? c < upper.time : c <= upper.time);
    }
    if (Number.isNaN(numericMin) || Number.isNaN(numericMax)) return false;
    const c = toComparable(value);
    return !Number.isNaN(c) && c >= numericMin && (maxExclusive ? c < numericMax : c <= numericMax);
  };
}

function pointKey(reads: readonly ((d: Datum) => unknown)[], temporalFields: readonly boolean[], row: Datum): string {
  let key = '';
  for (let i = 0; i < reads.length; i++) {
    if (i) key += '\u0000';
    key += temporalAwareKey(reads[i](row), temporalFields[i]);
  }
  return key;
}

function tupleKey(tuple: readonly unknown[], temporalFields: readonly boolean[]): string {
  let key = '';
  for (let i = 0; i < tuple.length; i++) {
    if (i) key += '\u0000';
    key += temporalAwareKey(tuple[i], temporalFields[i]);
  }
  return key;
}

/**
 * Compile a row → boolean tester for a selection value, hoisting accessors and
 * lookup sets out of the per-row path so it's cheap to call across many marks.
 * An empty/null constraint compiles to a constant `true`.
 */
export function makeMatcher(
  value: SelectionValue | null | undefined,
): (row: Datum) => boolean {
  if (value === MATCH_NOTHING) return () => false;
  if (isEmptyValue(value)) return () => true;
  const v = value as SelectionValue;
  switch (v.kind) {
    case 'point': {
      const reads = v.fields.map((f) => accessor(f));
      const temporalFields = v.fields.map((_, i) => v.tuples.some((t) => selectionValueHasTemporal(t[i])));
      const keys = v.tuples
        .filter((t) => t.length === v.fields.length)
        .map((t) => tupleKey(t, temporalFields));
      const want = new Set(keys);
      return (row) => want.has(pointKey(reads, temporalFields, row));
    }
    case 'set': {
      const read = accessor(v.field);
      const temporal = v.values.some(selectionValueHasTemporal);
      const want = new Set(v.values.map((x) => temporalAwareKey(x, temporal)));
      return (row) => want.has(temporalAwareKey(read(row), temporal));
    }
    case 'range': {
      const read = accessor(v.field);
      const test = rangeMatcher(v.min, v.max, v.maxExclusive);
      return (row) => test(read(row));
    }
    case 'text': {
      const read = accessor(v.field);
      const q = foldText(v.query.trim());
      return (row) => {
        const raw = read(row);
        return raw != null && foldText(String(raw)).includes(q);
      };
    }
  }
}

/** Does `row` satisfy `value`? An empty/null constraint always matches. */
export function matchesValue(row: Datum, value: SelectionValue | null | undefined): boolean {
  return makeMatcher(value)(row);
}

/** The data field(s) a selection value constrains. */
export function valueFields(value: SelectionValue): string[] {
  return value.kind === 'point' ? value.fields : [value.field];
}

/** True when at least one row carries `field` as a column. */
export function columnPresent(rows: readonly Datum[], field: string): boolean {
  for (const row of rows) if (hasField(row, field)) return true;
  return false;
}

/** Whether a selection says anything about these rows: they carry every column it constrains. */
export function constrainsRows(rows: readonly Datum[], value: SelectionValue): boolean {
  return valueFields(value).every((field) => columnPresent(rows, field));
}

/** Keep only the rows matching *every* provided selection (logical AND). */
export function filterRows(
  rows: readonly Datum[],
  values: ReadonlyArray<SelectionValue | null | undefined>,
): Datum[] {
  if (values.includes(MATCH_NOTHING)) return [];
  const active = values.filter((v): v is SelectionValue => !isEmptyValue(v));
  if (active.length === 0) return rows as Datum[];
  // Skip a clause whose field(s) this dataset doesn't contain: a cross-filter on
  // a column the data lacks is "not applicable" (Power-BI style — a slicer only
  // affects visuals built on a field), not "match nothing". Otherwise fanning a
  // page-wide filter onto a pre-aggregated view would blank it entirely.
  const matchers = active
    .filter((v) => constrainsRows(rows, v))
    .map((v) => makeMatcher(v));
  if (matchers.length === 0) return rows as Datum[];
  return rows.filter((row) => matchers.every((m) => m(row)));
}

/** Convert a literal `filter` predicate into a {@link SelectionValue}. */
export function literalToValue(pred: LiteralPredicate): SelectionValue {
  if ('equals' in pred) return { kind: 'set', field: pred.field, values: [pred.equals] };
  if ('oneOf' in pred) return { kind: 'set', field: pred.field, values: pred.oneOf };
  if ('contains' in pred) return { kind: 'text', field: pred.field, query: pred.contains };
  return { kind: 'range', field: pred.field, min: pred.range[0], max: pred.range[1] };
}

/** True when a filter clause is a named-param reference (vs. a literal). */
export function isParamClause(clause: FilterClause): clause is { param: string } {
  return typeof (clause as { param?: unknown }).param === 'string';
}
