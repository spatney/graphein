/**
 * Selection wiring — turn a single "pick" into a published selection value, and
 * resolve a spec's `highlight`/`filter` against the store.
 *
 * The interaction models describe *what* a click picks (a {@link SelectionValue}
 * for one mark); this module applies the param's toggle/accumulate semantics and
 * publishes the result. It also resolves the consuming side: the emphasis a chart
 * draws (from `highlight`) and the row predicates it filters by (from `filter`).
 */

import type { Datum } from '../types';
import type {
  FilterClause,
  PointSelection,
  SelectionDef,
  SelectionParam,
  SelectionValue,
} from '../spec/selection';
import type { HighlightConfig } from '../spec/selection';
import { accessor, toKey } from '../util/data';
import { isTemporalValue, temporalInstant } from '../util/calendar';
import { sameValue, type SelectionStore } from './store';
import type { Emphasis } from './types';
import {
  columnPresent,
  constrainsRows,
  isEmptyValue,
  isParamClause,
  literalToValue,
  makeMatcher,
  MATCH_NOTHING,
  valueFields,
} from './predicate';

/** Default dim alpha applied to non-matching marks during highlight. */
export const DIM_ALPHA = 0.22;

/** What a selectable visual needs to publish picks to the store. */
export interface SelectConfig {
  store: SelectionStore;
  param: string;
  def: SelectionDef;
  /** The rows the visual drew, for identity fields its picks don't carry. */
  rows?: readonly Datum[];
}

function tupleKey(tuple: readonly unknown[]): string {
  return tuple
    .map((x) => (isTemporalValue(x) ? String(temporalInstant(x)) : toKey(x)))
    .join('\u0000');
}

function sameFields(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((f, i) => f === b[i]);
}

/** Merge a fresh point pick into the current value (toggle + accumulate). */
function togglePoint(
  current: SelectionValue | null,
  pick: PointSelection,
): SelectionValue | null {
  if (!current || current.kind !== 'point' || !sameFields(current.fields, pick.fields)) {
    return pick.tuples.length ? pick : null;
  }
  const byKey = new Map(current.tuples.map((t) => [tupleKey(t), t]));
  // One pick can cover several tuples; it deselects only when all of them are in.
  const deselect = pick.tuples.every((t) => byKey.has(tupleKey(t)));
  for (const t of pick.tuples) {
    if (deselect) byKey.delete(tupleKey(t));
    else byKey.set(tupleKey(t), t);
  }
  const tuples = [...byKey.values()];
  return tuples.length ? { kind: 'point', fields: current.fields, tuples } : null;
}

/**
 * Key a pick by the identity fields its param declares. A pick that only uses
 * declared fields stays whole (a chart may pick fewer levels than it lists).
 * Otherwise the declared fields come from the pick or, when the chart doesn't
 * encode them, from the rows under the mark.
 */
function keyByFields(pick: SelectionValue, fields: readonly string[] | undefined, rows: readonly Datum[] = []): SelectionValue {
  if (!fields?.length) return pick;
  const picked = valueFields(pick);
  if (picked.every((field) => fields.includes(field))) return pick;
  let keys = fields;
  let tuples: unknown[][];
  if (pick.kind === 'point' && fields.every((field) => picked.includes(field))) {
    const columns = fields.map((field) => picked.indexOf(field));
    tuples = pick.tuples.map((tuple) => columns.map((i) => tuple[i]));
  } else {
    keys = fields.filter((field) => columnPresent(rows, field));
    const reads = keys.map((field) => accessor(field));
    tuples = rows.filter(makeMatcher(pick)).map((row) => reads.map((read) => read(row)));
  }
  if (!keys.length || !tuples.length) return pick;
  return { kind: 'point', fields: [...keys], tuples: [...new Map(tuples.map((t) => [tupleKey(t), t])).values()] };
}

/**
 * Publish a pick to the store, applying the param's semantics:
 * - a `null` pick (clicked empty space) clears the selection;
 * - `fields` keys the selection by those columns;
 * - `point` params with `toggle` (the default) accumulate / deselect;
 * - everything else replaces the value (single-select, brush, slicer).
 */
export function applyPick(cfg: SelectConfig, pick: SelectionValue | null): void {
  const { store, param, def } = cfg;
  if (pick == null) {
    store.set(param, null);
    return;
  }
  const value = keyByFields(pick, def.fields, cfg.rows);
  if (def.type === 'point' && def.toggle !== false) {
    const current = store.get(param);
    if (value.kind === 'point') return store.set(param, togglePoint(current, value));
    // A bin can't accumulate, but clicking it again still clears it.
    if (sameValue(current, value)) return store.set(param, null);
  }
  store.set(param, value);
}

/** Publish one click to each of a visual's params, as a single change. */
export function publishPick(
  store: SelectionStore,
  params: readonly SelectionParam[],
  pickFor: (param: SelectionParam) => SelectionValue | null,
  rows?: readonly Datum[],
): void {
  inBatch(store, () => {
    for (const param of params) applyPick({ store, param: param.name, def: param.select, rows }, pickFor(param));
  });
}

function inBatch(store: SelectionStore, fn: () => void): void {
  if (store.batch) store.batch(fn);
  else fn();
}

/** What `setSelection` accepts per param: a selection, the bare values to select, or null to clear. */
export type SelectionInput = SelectionValue | readonly unknown[] | null;

/** How bare values become a param's selection. */
export interface SelectionShape {
  kind: 'set' | 'range' | 'text';
  field: string;
}

function toSelection(input: SelectionInput, { kind, field }: SelectionShape): SelectionValue | null {
  if (!Array.isArray(input)) return input as SelectionValue | null;
  if (input.length === 0) return null;
  if (kind === 'text') return { kind, field, query: String(input[0]) };
  if (kind === 'set') return { kind, field, values: [...input] };
  const [min, max] = input.map((bound) => (bound instanceof Date ? bound.toISOString() : bound));
  return { kind, field, min, max };
}

/** Set several params at once, so linked visuals redraw a single time. */
export function setSelections(
  store: SelectionStore,
  values: Readonly<Record<string, SelectionInput>>,
  shapeOf: (param: string) => SelectionShape,
): void {
  inBatch(store, () => {
    for (const [name, input] of Object.entries(values)) store.set(name, toSelection(input, shapeOf(name)));
  });
}

/** A param's active constraint, or null when it imposes none. */
function constraintOf(store: SelectionStore | undefined, param: string): SelectionValue | null {
  const value = store?.get(param) ?? null;
  if (!isEmptyValue(value)) return value;
  return store?.definition?.(param)?.empty === 'none' ? MATCH_NOTHING : null;
}

/** Resolve a `highlight` reference (one param or a union of several) into the
 * emphasis to draw this frame. With multiple params a row is emphasized if it
 * matches *any* active selection; emphasis is null when none are active. Given
 * `rows`, a selection on a column they don't carry is ignored, as in a filter. */
export function resolveEmphasis(
  highlight: HighlightConfig | HighlightConfig[] | undefined,
  store: SelectionStore | undefined,
  dim: number = DIM_ALPHA,
  rows?: readonly Datum[],
): Emphasis | null {
  if (!highlight || !store) return null;
  const configs = Array.isArray(highlight) ? highlight : [highlight];
  const matchers: Array<(row: Datum) => boolean> = [];
  for (const cfg of configs) {
    const value = constraintOf(store, cfg.param);
    if (value && (!rows || constrainsRows(rows, value))) matchers.push(makeMatcher(value));
  }
  if (matchers.length === 0) return null;
  return { match: (row: Datum) => matchers.some((m) => m(row)), dim };
}

/** Resolve a `filter` list into concrete selection values (params + literals). */
export function resolveFilterValues(
  filter: FilterClause[] | undefined,
  store: SelectionStore | undefined,
): SelectionValue[] {
  if (!filter || filter.length === 0) return [];
  const out: SelectionValue[] = [];
  for (const clause of filter) {
    const value = isParamClause(clause) ? constraintOf(store, clause.param) : literalToValue(clause);
    if (value) out.push(value);
  }
  return out;
}

/** The set of param names a spec reacts to (for change-driven redraws). */
export function dependentParams(
  highlight: HighlightConfig | HighlightConfig[] | undefined,
  filter: FilterClause[] | undefined,
  ownParams: readonly string[] = [],
): Set<string> {
  const names = new Set<string>(ownParams);
  for (const cfg of highlight ? (Array.isArray(highlight) ? highlight : [highlight]) : []) {
    names.add(cfg.param);
  }
  for (const clause of filter ?? []) {
    if (isParamClause(clause)) names.add(clause.param);
  }
  return names;
}
