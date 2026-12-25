import type { Datum } from '../types';
import { temporalInstant } from '../util/calendar';
import { accessor, extentOf, getField, toKey, toNumber } from '../util/data';
import { quantileSorted, sortedFinite, stableSum } from '../util/math';

/**
 * How values combine into one. `avg` is an alias of `mean`; `stdev` and
 * `variance` are sample statistics (n − 1); `p10`…`p99` are percentiles;
 * `range` is max − min; `mode` is the most frequent value. `count` counts
 * non-null values (or rows without a `field`). `min`, `max`, `first`, `last`
 * and `mode` also work on dates and text.
 */
export type AggOp =
  | 'sum'
  | 'mean'
  | 'avg'
  | 'min'
  | 'max'
  | 'range'
  | 'count'
  | 'countDistinct'
  | 'median'
  | 'mode'
  | 'stdev'
  | 'variance'
  | 'p10'
  | 'p25'
  | 'p75'
  | 'p90'
  | 'p95'
  | 'p99'
  | 'first'
  | 'last';

export interface PivotValueDef {
  field: string;
  op: AggOp;
  label?: string;
}

export interface PivotOptions {
  rows?: string[];
  columns?: string[];
  values: PivotValueDef[];
  includeRowSubtotals?: boolean;
  includeColumnSubtotals?: boolean;
  includeGrandTotals?: boolean;
  sort?: 'asc' | 'desc' | 'none';
}

export interface PivotHeaderNode {
  key: string;
  path: string[];
  depth: number;
  children: PivotHeaderNode[];
  isSubtotal?: boolean;
  isGrandTotal?: boolean;
  span: number;
}

export interface PivotCell {
  values: (number | null)[];
}

export interface PivotFlatRow {
  path: string[];
  depth: number;
  isSubtotal?: boolean;
  isGrandTotal?: boolean;
  label: string;
  cellsByColumnKey: Map<string, PivotCell>;
}

export interface PivotResult {
  rowTree: PivotHeaderNode[];
  columnTree: PivotHeaderNode[];
  columnLeaves: PivotHeaderNode[];
  rows: PivotFlatRow[];
  values: PivotValueDef[];
  valueAt(rowPath: string[], colPath: string[], valueIndex: number): number | null;
}

export type GroupedMap<T> = Map<string, GroupedMap<T> | T[]>;

const GRAND_TOTAL_LABEL = 'Grand Total';
const SUBTOTAL_LABEL = 'Total';
const PATH_SEPARATOR = '\u0000';

/** Ops whose result is one of the inputs, so they also order dates and pick text. */
export const PICKS_A_VALUE: ReadonlySet<AggOp> = new Set<AggOp>(['min', 'max', 'first', 'last', 'mode']);

/** A value as a number for `op`: dates count as instants where the op picks rather than sums. */
function measure(value: unknown, op: AggOp): number | null {
  const number = coerceFinite(value);
  if (number !== null || typeof value !== 'string' || !PICKS_A_VALUE.has(op)) return number;
  const instant = temporalInstant(value);
  return Number.isNaN(instant) ? null : instant;
}

/** Sample variance (n − 1), or null below two values. Welford's update avoids squaring large sums. */
function sampleVariance(numbers: readonly number[]): number | null {
  let mean = 0;
  let squares = 0;
  let n = 0;
  for (const value of numbers) {
    const delta = value - mean;
    mean += delta / ++n;
    squares += delta * (value - mean);
  }
  return n > 1 ? squares / (n - 1) : null;
}

/** Summarize finite numbers. Percentile names carry their rank: `p95` is the 0.95 quantile. */
function summarizeNumbers(numbers: readonly number[], op: AggOp): number | null {
  if (numbers.length === 0) return null;
  switch (op) {
    case 'sum':
      return stableSum(numbers);
    case 'mean':
    case 'avg':
      return stableSum(numbers, numbers.length);
    case 'min':
    case 'max':
    case 'range': {
      const [min, max] = extentOf(numbers)!;
      return op === 'range' ? max - min : op === 'min' ? min : max;
    }
    case 'variance':
      return sampleVariance(numbers);
    case 'stdev': {
      const variance = sampleVariance(numbers);
      return variance === null ? null : Math.sqrt(variance);
    }
    default:
      return quantileSorted(sortedFinite(numbers), op === 'median' ? 0.5 : Number(op.slice(1)) / 100);
  }
}

/** The most frequent non-missing value; ties go to the one seen first. */
function modeOf(values: readonly unknown[]): unknown {
  const counts = new Map<string, { value: unknown; count: number }>();
  for (const value of values) countValue(counts, value);
  return mostFrequent(counts);
}

function countValue(counts: Map<string, { value: unknown; count: number }>, value: unknown): void {
  if (isMissingAggregateValue(value)) return;
  const key = toKey(value);
  const entry = counts.get(key);
  if (entry) entry.count++;
  else counts.set(key, { value, count: 1 });
}

function mostFrequent(counts: Map<string, { value: unknown; count: number }>): unknown {
  let best: { value: unknown; count: number } | undefined;
  for (const entry of counts.values()) if (!best || entry.count > best.count) best = entry;
  return best?.value ?? null;
}

/**
 * Aggregate values to a number (null when none are usable). `min`, `max`,
 * `first`, `last` and `mode` over dates return epoch milliseconds, ready for a
 * date format.
 */
export function aggregateValues(values: readonly unknown[], op: AggOp): number | null {
  if (op === 'count') {
    return values.filter((value) => value !== null && value !== undefined).length;
  }
  if (op === 'countDistinct') {
    const distinct = new Set(values.filter((value) => !isMissingAggregateValue(value)).map(toKey));
    return distinct.size === 0 ? null : distinct.size;
  }
  if (op === 'first' || op === 'last' || op === 'mode') return measure(aggregateRaw(values, op), op);
  const numbers: number[] = [];
  for (const value of values) {
    const number = measure(value, op);
    if (number !== null) numbers.push(number);
  }
  return summarizeNumbers(numbers, op);
}

/**
 * {@link aggregateValues} for derived columns: `min`, `max`, `first`, `last` and
 * `mode` keep the value itself, so dates stay dates and text stays text.
 */
export function aggregateRaw(values: readonly unknown[], op: AggOp): unknown {
  switch (op) {
    case 'first':
      return plainNumber(values.find((value) => value !== null && value !== undefined));
    case 'last': {
      let i = values.length - 1;
      while (i >= 0 && (values[i] === null || values[i] === undefined)) i--;
      return plainNumber(values[i]);
    }
    case 'mode':
      return plainNumber(modeOf(values));
    case 'min':
    case 'max':
      return extremeOf(values, op === 'min' ? -1 : 1);
    default:
      return aggregateValues(values, op);
  }
}

/** Numeric text such as "10" becomes a number, like every other aggregate; ids such as "0010" stay text. */
function plainNumber(value: unknown): unknown {
  return typeof value === 'string' && String(Number(value)) === value && value !== 'NaN' ? Number(value) : (value ?? null);
}

/** The smallest (sign −1) or largest (+1) value: numeric when any value is, then chronological, then alphabetical. */
function extremeOf(values: readonly unknown[], sign: 1 | -1): unknown {
  let number: number | null = null;
  let instant = NaN;
  let date: unknown = null;
  let text: string | null = null;
  for (const value of values) {
    if (isMissingAggregateValue(value)) continue;
    const time = temporalInstant(value);
    const numeric = Number.isNaN(time) ? coerceFinite(value) : null;
    if (numeric !== null) {
      if (number === null || (numeric - number) * sign > 0) number = numeric;
    } else if (!Number.isNaN(time)) {
      if (Number.isNaN(instant) || (time - instant) * sign > 0) {
        instant = time;
        date = value;
      }
    } else if (typeof value === 'string' && (text === null || (value > text ? 1 : -1) === sign)) text = value;
  }
  return number ?? date ?? text;
}

/**
 * Resolve a value reference — either a literal number or a field aggregated over
 * `data` — to a single number (or null). Shared by the single-value visuals
 * (`kpi`, `gauge`) and by the runtime's update value-tween, which needs
 * the previously-displayed value to interpolate from. The parameter is typed
 * structurally (rather than importing `ValueRef`) to avoid a module cycle with
 * `spec/types`, which already imports `AggOp` from here.
 */
export function resolveValueRef(
  ref: number | { field: string; aggregate?: AggOp } | undefined,
  data: readonly Datum[],
): number | null {
  if (ref == null) return null;
  if (typeof ref === 'number') return Number.isFinite(ref) ? ref : null;
  const read = accessor(ref.field);
  return aggregateValues(
    (data ?? []).map((d) => read(d)),
    ref.aggregate ?? 'sum',
  );
}

export function groupBy<T extends Record<string, unknown>>(
  rows: T[],
  keyFields: string[],
): GroupedMap<T> {
  const grouped: GroupedMap<T> = new Map();

  for (const row of rows) {
    let current = grouped;
    for (let depth = 0; depth < keyFields.length; depth += 1) {
      const key = toKey(getField(row, keyFields[depth]));
      const isLeaf = depth === keyFields.length - 1;
      const existing = current.get(key);

      if (isLeaf) {
        if (Array.isArray(existing)) {
          existing.push(row);
        } else {
          current.set(key, [row]);
        }
      } else {
        if (existing instanceof Map) {
          current = existing;
        } else {
          const next: GroupedMap<T> = new Map();
          current.set(key, next);
          current = next;
        }
      }
    }
  }

  return grouped;
}

export function pivot(data: Datum[], options: PivotOptions): PivotResult {
  const rowFields = options.rows ?? [];
  const columnFields = options.columns ?? [];
  const sort = options.sort ?? 'asc';

  const rowTree = buildHeaderTree(data, rowFields, {
    includeSubtotals: options.includeRowSubtotals === true,
    includeGrandTotal: options.includeGrandTotals === true,
    sort,
  });
  const columnTree = buildHeaderTree(data, columnFields, {
    includeSubtotals: options.includeColumnSubtotals === true,
    includeGrandTotal: columnFields.length === 0 || options.includeGrandTotals === true,
    sort,
  });
  const columnLeaves = flattenColumnLeaves(columnTree);
  const cube = buildPivotCube(data, rowFields, columnFields, options.values);
  const flatRows = buildFlatRows(data, rowFields, columnLeaves, options, sort, cube);

  const valueAt = (rowPath: string[], colPath: string[], valueIndex: number): number | null => {
    return cube.valueAt(rowPath, colPath, valueIndex);
  };

  return {
    rowTree,
    columnTree,
    columnLeaves,
    rows: flatRows,
    values: options.values,
    valueAt,
  };
}

function buildFlatRows(
  data: Datum[],
  rowFields: string[],
  columnLeaves: PivotHeaderNode[],
  options: PivotOptions,
  sort: 'asc' | 'desc' | 'none',
  cube: PivotCube,
): PivotFlatRow[] {
  if (rowFields.length === 0) {
    return [makeFlatRow([], 0, true, false, columnLeaves, options, cube)];
  }

  const rows: PivotFlatRow[] = [];
  appendFlatRows(rows, data, rowFields, [], 0, columnLeaves, options, sort, cube);

  if (options.includeGrandTotals === true) {
    rows.push(makeFlatRow([], 0, true, false, columnLeaves, options, cube));
  }

  return rows;
}

function appendFlatRows(
  out: PivotFlatRow[],
  data: Datum[],
  fields: string[],
  path: string[],
  depth: number,
  columnLeaves: PivotHeaderNode[],
  options: PivotOptions,
  sort: 'asc' | 'desc' | 'none',
  cube: PivotCube,
): void {
  const field = fields[depth];
  const groups = groupRowsAtDepth(data, field, sort);

  for (const [key, groupRows] of groups) {
    const nextPath = [...path, key];
    if (depth === fields.length - 1) {
      out.push(makeFlatRow(nextPath, depth, false, false, columnLeaves, options, cube));
    } else {
      appendFlatRows(out, groupRows, fields, nextPath, depth + 1, columnLeaves, options, sort, cube);
      if (options.includeRowSubtotals === true) {
        out.push(makeFlatRow(nextPath, depth, false, true, columnLeaves, options, cube));
      }
    }
  }
}

function makeFlatRow(
  path: string[],
  depth: number,
  isGrandTotal: boolean,
  isSubtotal: boolean,
  columnLeaves: PivotHeaderNode[],
  options: PivotOptions,
  cube: PivotCube,
): PivotFlatRow {
  const cellsByColumnKey = new Map<string, PivotCell>();

  for (const columnLeaf of columnLeaves) {
    const columnKey = makePathKey(columnLeaf.path);
    cellsByColumnKey.set(columnKey, {
      values: options.values.map((_, valueIndex) => cube.valueAt(path, columnLeaf.path, valueIndex)),
    });
  }

  return {
    path,
    depth,
    isGrandTotal: isGrandTotal || undefined,
    isSubtotal: isSubtotal || undefined,
    label: isGrandTotal
      ? GRAND_TOTAL_LABEL
      : isSubtotal
        ? SUBTOTAL_LABEL
        : (path[path.length - 1] ?? GRAND_TOTAL_LABEL),
    cellsByColumnKey,
  };
}

function buildHeaderTree(
  data: Datum[],
  fields: string[],
  options: {
    includeSubtotals: boolean;
    includeGrandTotal: boolean;
    sort: 'asc' | 'desc' | 'none';
  },
): PivotHeaderNode[] {
  const roots = fields.length === 0 ? [] : buildHeaderLevel(data, fields, [], 0, options);

  if (fields.length === 0 || options.includeGrandTotal) {
    roots.push({
      key: GRAND_TOTAL_LABEL,
      path: [],
      depth: 0,
      children: [],
      isGrandTotal: true,
      span: 1,
    });
  }

  return roots;
}

function buildHeaderLevel(
  data: Datum[],
  fields: string[],
  path: string[],
  depth: number,
  options: {
    includeSubtotals: boolean;
    includeGrandTotal: boolean;
    sort: 'asc' | 'desc' | 'none';
  },
): PivotHeaderNode[] {
  const field = fields[depth];
  const groups = groupRowsAtDepth(data, field, options.sort);
  const nodes: PivotHeaderNode[] = [];

  for (const [key, groupRows] of groups) {
    const nextPath = [...path, key];
    const children =
      depth === fields.length - 1
        ? []
        : buildHeaderLevel(groupRows, fields, nextPath, depth + 1, options);

    if (children.length > 0 && options.includeSubtotals) {
      children.push({
        key: SUBTOTAL_LABEL,
        path: nextPath,
        depth: depth + 1,
        children: [],
        isSubtotal: true,
        span: 1,
      });
    }

    const span = children.length === 0 ? 1 : children.reduce((sum, child) => sum + child.span, 0);
    nodes.push({
      key,
      path: nextPath,
      depth,
      children,
      span,
    });
  }

  return nodes;
}

function flattenColumnLeaves(nodes: PivotHeaderNode[]): PivotHeaderNode[] {
  const leaves: PivotHeaderNode[] = [];
  for (const node of nodes) {
    if (node.children.length === 0) {
      leaves.push(node);
    } else {
      leaves.push(...flattenColumnLeaves(node.children));
    }
  }
  return leaves;
}

function groupRowsAtDepth(
  data: Datum[],
  field: string,
  sort: 'asc' | 'desc' | 'none',
): Map<string, Datum[]> {
  const grouped = new Map<string, Datum[]>();

  for (const row of data) {
    const key = toKey(getField(row, field));
    const rows = grouped.get(key);
    if (rows === undefined) {
      grouped.set(key, [row]);
    } else {
      rows.push(row);
    }
  }

  if (sort === 'none') {
    return grouped;
  }

  return new Map(
    [...grouped.entries()].sort(([left], [right]) => {
      if (left === right) {
        return 0;
      }
      const direction = sort === 'asc' ? 1 : -1;
      return left < right ? -direction : direction;
    }),
  );
}

function coerceFinite(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  const numberValue = toNumber(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function makePathKey(path: string[]): string {
  return path.join(PATH_SEPARATOR);
}

function isMissingAggregateValue(value: unknown): boolean {
  return value == null || value === '' || (typeof value === 'number' && Number.isNaN(value));
}

/** One distinct prefix path of an axis, in first-seen order (id 0 is the empty path). */
export interface PivotAxisEntry {
  id: number;
  parent: number;
  depth: number;
  key: string;
  /** The first raw value seen for this key (keeps real types such as dates). */
  value: unknown;
}

/** Aggregates for every (row prefix × column prefix) path, built in one pass over the data. */
export interface PivotCube {
  valueAt(rowPath: string[], colPath: string[], valueIndex: number): number | null;
  /** Same as {@link valueAt} for interned path ids from {@link rowAxis}/{@link columnAxis}. */
  valueAtIds(rowId: number, colId: number, valueIndex: number): number | null;
  readonly rowAxis: readonly PivotAxisEntry[];
  readonly columnAxis: readonly PivotAxisEntry[];
}

interface AggregateState {
  count?: number;
  distinct?: Set<string>;
  first?: number | null;
  hasFirst?: boolean;
  last?: number | null;
  sum?: number;
  numericCount?: number;
  min?: number;
  max?: number;
  numbers?: number[];
  frequency?: Map<string, { value: unknown; count: number }>;
}

class AxisPathInterner {
  private readonly keyIds: Map<string, number>[];
  private readonly children = new Map<number, Map<number, number>>();
  private nextKeyId = 1;
  private nextPathId = 1;
  readonly entries: PivotAxisEntry[] = [];

  constructor(fields: readonly string[]) {
    this.keyIds = fields.map(() => new Map<string, number>());
  }

  keyId(depth: number, key: string, create: boolean): number {
    const ids = this.keyIds[depth];
    let id = ids.get(key);
    if (id === undefined && create) {
      id = this.nextKeyId++;
      ids.set(key, id);
    }
    return id ?? -1;
  }

  child(parentId: number, keyId: number, create: boolean, depth = 0, key = '', value?: unknown): number {
    let children = this.children.get(parentId);
    if (!children) {
      if (!create) return -1;
      children = new Map<number, number>();
      this.children.set(parentId, children);
    }
    let id = children.get(keyId);
    if (id === undefined && create) {
      id = this.nextPathId++;
      children.set(keyId, id);
      this.entries.push({ id, parent: parentId, depth, key, value });
    }
    return id ?? -1;
  }

  pathId(path: readonly string[], create: boolean): number {
    let id = 0;
    for (let depth = 0; depth < path.length; depth++) {
      const keyId = this.keyId(depth, path[depth], create);
      if (keyId < 0) return -1;
      id = this.child(id, keyId, create);
      if (id < 0) return -1;
    }
    return id;
  }
}

function emptyState(values: readonly PivotValueDef[]): AggregateState[] {
  const states: AggregateState[] = [];
  for (let i = 0; i < values.length; i++) states.push({});
  return states;
}

export function buildPivotCube(
  data: Datum[],
  rowFields: string[],
  columnFields: string[],
  values: PivotValueDef[],
): PivotCube {
  const rows = new AxisPathInterner(rowFields);
  const columns = new AxisPathInterner(columnFields);
  const rowReads = rowFields.map((field) => accessor(field));
  const columnReads = columnFields.map((field) => accessor(field));
  const valueReads = values.map((value) => accessor(value.field));
  const rowPrefixIds = new Array<number>(rowFields.length + 1);
  const columnPrefixIds = new Array<number>(columnFields.length + 1);
  const valueCache = new Array<unknown>(values.length);
  const numberCache = new Array<number | null>(values.length);
  const buckets = new Map<number, Map<number, AggregateState[]>>();
  const cache = new Map<number, Map<number, (number | null)[]>>();
  for (const row of data) {
    rowPrefixIds[0] = 0;
    for (let depth = 0; depth < rowReads.length; depth++) {
      const raw = rowReads[depth](row);
      const key = toKey(raw);
      const keyId = rows.keyId(depth, key, true);
      rowPrefixIds[depth + 1] = rows.child(rowPrefixIds[depth], keyId, true, depth, key, raw);
    }
    columnPrefixIds[0] = 0;
    for (let depth = 0; depth < columnReads.length; depth++) {
      const raw = columnReads[depth](row);
      const key = toKey(raw);
      const keyId = columns.keyId(depth, key, true);
      columnPrefixIds[depth + 1] = columns.child(columnPrefixIds[depth], keyId, true, depth, key, raw);
    }
    // Coerce each measure once per row, not once per (row prefix × column prefix) bucket.
    for (let valueIndex = 0; valueIndex < valueReads.length; valueIndex++) {
      const raw = valueReads[valueIndex](row);
      valueCache[valueIndex] = raw;
      numberCache[valueIndex] = measure(raw, values[valueIndex].op);
    }
    for (let r = 0; r <= rowFields.length; r++) {
      const rowId = rowPrefixIds[r];
      let rowBuckets = buckets.get(rowId);
      if (!rowBuckets) {
        rowBuckets = new Map<number, AggregateState[]>();
        buckets.set(rowId, rowBuckets);
      }
      for (let c = 0; c <= columnFields.length; c++) {
        const colId = columnPrefixIds[c];
        let bucket = rowBuckets.get(colId);
        if (!bucket) {
          bucket = emptyState(values);
          rowBuckets.set(colId, bucket);
        }
        for (let valueIndex = 0; valueIndex < values.length; valueIndex++) {
          addToState(bucket[valueIndex], values[valueIndex].op, valueCache[valueIndex], numberCache[valueIndex]);
        }
      }
    }
  }
  const valueAtIds = (rowId: number, colId: number, valueIndex: number): number | null => {
    const valueDef = values[valueIndex];
    if (!valueDef) return null;
    if (rowId < 0 || colId < 0) return aggregateValues([], valueDef.op);
    let rowCache = cache.get(rowId);
    if (!rowCache) {
      rowCache = new Map<number, (number | null)[]>();
      cache.set(rowId, rowCache);
    }
    let cached = rowCache.get(colId);
    if (!cached) {
      cached = new Array<number | null>(values.length);
      rowCache.set(colId, cached);
    } else if (valueIndex in cached) {
      return cached[valueIndex];
    }
    const bucket = buckets.get(rowId)?.get(colId);
    const result = bucket ? stateValue(bucket[valueIndex], valueDef.op) : aggregateValues([], valueDef.op);
    cached[valueIndex] = result;
    return result;
  };
  return {
    valueAt: (rowPath, colPath, valueIndex) =>
      valueAtIds(rows.pathId(rowPath, false), columns.pathId(colPath, false), valueIndex),
    valueAtIds,
    rowAxis: rows.entries,
    columnAxis: columns.entries,
  };
}

function addToState(state: AggregateState, op: AggOp, value: unknown, numeric: number | null): void {
  if (op === 'count') {
    if (value !== null && value !== undefined) state.count = (state.count ?? 0) + 1;
    return;
  }
  if (op === 'countDistinct') {
    if (!isMissingAggregateValue(value)) {
      (state.distinct ??= new Set()).add(toKey(value));
    }
    return;
  }
  if (op === 'first') {
    if (!state.hasFirst && value !== null && value !== undefined) {
      state.first = numeric;
      state.hasFirst = true;
    }
    return;
  }
  if (op === 'last') {
    if (value !== null && value !== undefined) state.last = numeric;
    return;
  }
  if (op === 'mode') {
    countValue((state.frequency ??= new Map()), value);
    return;
  }
  const numberValue = numeric;
  if (numberValue === null) return;
  if (op === 'min') {
    state.min = state.min === undefined ? numberValue : Math.min(state.min, numberValue);
  } else if (op === 'max') {
    state.max = state.max === undefined ? numberValue : Math.max(state.max, numberValue);
  } else if (op !== 'sum' && op !== 'mean' && op !== 'avg') {
    (state.numbers ??= []).push(numberValue);
  } else {
    const previous = state.sum ?? 0;
    state.sum = previous + numberValue;
    state.numericCount = (state.numericCount ?? 0) + 1;
    if (state.numbers || !Number.isFinite(state.sum) || Math.abs(numberValue) > 1e300) {
      (state.numbers ??= [previous]).push(numberValue);
    }
  }
}

function stateValue(state: AggregateState, op: AggOp): number | null {
  if (op === 'count') return state.count ?? 0;
  if (op === 'countDistinct') return state.distinct?.size ? state.distinct.size : null;
  if (op === 'first') return state.hasFirst ? (state.first ?? null) : null;
  if (op === 'last') return state.last ?? null;
  switch (op) {
    case 'sum':
      if (!state.numericCount) return null;
      return state.numbers ? stableSum(state.numbers) : Number.isFinite(state.sum) ? state.sum! : null;
    case 'mean':
    case 'avg':
      if (!state.numericCount) return null;
      return state.numbers ? stableSum(state.numbers, state.numericCount) : Number.isFinite(state.sum) ? state.sum! / state.numericCount : null;
    case 'min': {
      return state.min ?? null;
    }
    case 'max': {
      return state.max ?? null;
    }
    case 'mode':
      return state.frequency ? measure(mostFrequent(state.frequency), op) : null;
    default:
      return summarizeNumbers(state.numbers ?? [], op);
  }
}
