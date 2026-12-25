/**
 * The rows behind a frame: a spec's transforms and filters, applied in the order
 * that makes cross-filtering meaningful. Shared by the browser and headless paths.
 *
 * Params narrow the *source* rows, so a chart that aggregates in `transform`
 * re-aggregates what is left. A param on a column only the transforms produce
 * can't do that and applies to their output, where literal clauses always apply.
 * An `aggregate` on an encoding combines whatever is left at the end. A leading
 * `parse` step only says how to read the source, so selections see what it read.
 */

import type { Datum } from '../types';
import type { BaseSlicerSpec, ChartSpec } from '../spec/types';
import type { SelectionValue } from '../spec/selection';
import type { AggregateTransform, Transform } from '../spec/transform/types';
import { applyTransforms } from '../spec/transform';
import { encodingAggregate } from '../spec/encodingAggregate';
import { isSlicerType, slicerParamName } from '../spec/selectionFields';
import { accessor, toKey } from '../util/data';
import { constrainsRows, filterRows, isParamClause, valueFields } from '../interaction/predicate';
import { resolveFilterValues } from '../interaction/select';
import { sameValue, type SelectionStore } from '../interaction/store';
import { EMPTY_DATA, specLegendParam } from './runtimeShared';

export interface FrameRows {
  /** The spec to draw them with: its channels read columns that `rows` has. */
  spec: ChartSpec;
  /** Whether the values of `rows` add up to a whole. */
  additive: boolean;
  /** What `rows` would be without filters, which colors and slicer options are based on. */
  base: Datum[];
  /** The rows to draw. */
  rows: Datum[];
  /** The rows behind the drawn ones, before an `aggregate` on an encoding combined them. */
  detail: Datum[];
}

/** Resolves a visual's rows, redoing only what a new source or selection invalidates. */
export class RowPipeline {
  private source?: Datum[];
  private transform?: ChartSpec['transform'];
  private read?: Datum[];
  private transformed?: Datum[];
  private grouping?: string;
  private values: SelectionValue[] = [];
  private frame?: DrawnRows;

  resolve(spec: ChartSpec, store: SelectionStore): FrameRows {
    const source = spec.data ?? EMPTY_DATA;
    const own = isSlicerType(spec.type) ? slicerParamName(spec as BaseSlicerSpec) : specLegendParam(spec);
    // A slicer never narrows itself, and a legend already hides the series it switches off.
    const clauses = (spec.filter ?? []).filter((clause) => !isParamClause(clause) || clause.param !== own);
    const params = resolveFilterValues(clauses.filter(isParamClause), store);
    const literals = resolveFilterValues(clauses.filter((clause) => !isParamClause(clause)), store);
    const values = [...params, ...literals];
    const { steps, spec: drawn = spec, additive = true } = encodingAggregate(spec) ?? {};
    const grouping = JSON.stringify(steps);
    if (this.source !== source || this.transform !== spec.transform) this.invalidate();
    if (this.grouping !== grouping) this.frame = undefined;
    if (this.frame && sameValues(values, this.values)) return { ...this.frame, spec: drawn, additive };
    const { reading, shaping } = splitReading(spec.transform);
    this.read ??= applyTransforms(reading, source);
    this.transformed ??= applyTransforms(shaping, this.read);
    this.source = source;
    this.transform = spec.transform;
    this.grouping = grouping;
    this.values = values;
    const detail = applyFilters(shaping, this.read, this.transformed, params, literals);
    this.frame = steps ? groupRows(steps, this.transformed, detail, this.frame?.base) : { base: this.transformed, rows: detail, detail };
    return { ...this.frame, spec: drawn, additive };
  }

  /** Recompute next time even if the inputs look the same: callers may edit rows in place. */
  invalidate(): void {
    this.read = undefined;
    this.transformed = undefined;
    this.frame = undefined;
  }
}

/** The `parse` steps a pipeline starts with, and the rest of it. */
function splitReading(transform: Transform[] = []): { reading: Transform[]; shaping: Transform[] } {
  const first = transform.findIndex((step) => !('parse' in step));
  const at = first < 0 ? transform.length : first;
  return { reading: transform.slice(0, at), shaping: transform.slice(at) };
}

type DrawnRows = Pick<FrameRows, 'base' | 'rows' | 'detail'>;

function groupRows(steps: Transform[], all: Datum[], detail: Datum[], base = applyTransforms(steps, all)): DrawnRows {
  return { base, rows: detail === all ? base : inBaseOrder(applyTransforms(steps, detail), base, steps), detail };
}

function sameValues(a: readonly SelectionValue[], b: readonly SelectionValue[]): boolean {
  return a.length === b.length && a.every((value, i) => sameValue(value, b[i]));
}

function applyFilters(
  transform: Transform[] | undefined,
  source: Datum[],
  base: Datum[],
  params: readonly SelectionValue[],
  literals: readonly SelectionValue[],
): Datum[] {
  if (!params.length && !literals.length) return base;
  if (!transform?.length) return filterRows(source, [...params, ...literals]);
  const written = writtenColumns(transform);
  // A clicked mark carries the transform's value (a month), not the source's (a day).
  const picksOutput = (value: SelectionValue): boolean =>
    value.kind === 'point' && valueFields(value).some((field) => written.has(field));
  const early = params.filter((value) => constrainsRows(source, value) && !picksOutput(value));
  const late = params.filter((value) => !early.includes(value));
  const rows = early.length ? inBaseOrder(applyTransforms(transform, filterRows(source, early)), base, transform) : base;
  return filterRows(rows, [...late, ...literals]);
}

/** Steps after which rows are still the groups of an earlier aggregate, in the same order. */
const KEEPS_GROUPS = ['calculate', 'filter', 'bin', 'timeUnit'];

/**
 * An aggregate lists its groups in the order the rows mention them, so narrowing the
 * rows would shuffle a chart's categories. Keep the groups in their unfiltered order.
 */
function inBaseOrder(rows: Datum[], base: readonly Datum[], transform: readonly Transform[]): Datum[] {
  const last = transform.map((step) => 'aggregate' in step).lastIndexOf(true);
  const { groupby = [] } = (transform[last] ?? {}) as Partial<AggregateTransform>;
  if (!groupby.length || !transform.slice(last + 1).every((step) => KEEPS_GROUPS.some((kind) => kind in step))) return rows;
  const reads = groupby.map((field) => accessor(field));
  const keyOf = (row: Datum): string => reads.map((read) => toKey(read(row))).join('\u0000');
  const position = new Map(base.map((row, i) => [keyOf(row), i]));
  const place = new Map(rows.map((row) => [row, position.get(keyOf(row)) ?? base.length]));
  return [...rows].sort((a, b) => place.get(a)! - place.get(b)!);
}

/** The columns a transform pipeline writes (every step names them `as`, except `parse`, which works in place). */
function writtenColumns(transform: readonly Transform[]): Set<string> {
  const columns = new Set<string>();
  const visit = (value: unknown): void => {
    if (value == null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'as') for (const name of [child].flat()) columns.add(String(name));
      else visit(child);
    }
  };
  for (const step of transform) {
    visit(step);
    if ('fold' in step && !step.as) columns.add('key').add('value');
    if ('parse' in step) for (const name of Object.keys(step.parse)) columns.add(name);
  }
  return columns;
}
