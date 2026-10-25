import type { Datum } from '../types';
import { accessor, getField, toKey, toNumber } from '../util/data';
import { medianSorted, stableSum } from '../util/math';

export type AggOp =
  | 'sum'
  | 'mean'
  | 'avg'
  | 'min'
  | 'max'
  | 'count'
  | 'countDistinct'
  | 'median'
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

export function aggregateValues(values: unknown[], op: AggOp): number | null {
  if (op === 'count') {
    return values.filter((value) => value !== null && value !== undefined).length;
  }

  if (values.length === 0) {
    return null;
  }

  if (op === 'countDistinct') {
    const distinct = new Set(values.filter((value) => !isMissingAggregateValue(value)).map(toKey));
    return distinct.size === 0 ? null : distinct.size;
  }

  if (op === 'first') {
    return coerceFinite(values.find((value) => value !== null && value !== undefined));
  }

  if (op === 'last') {
    for (let index = values.length - 1; index >= 0; index -= 1) {
      const value = values[index];
      if (value !== null && value !== undefined) {
        return coerceFinite(value);
      }
    }
    return null;
  }

  const numbers = values.map(coerceFinite).filter((value): value is number => value !== null);
  if (numbers.length === 0) {
    return null;
  }

  switch (op) {
    case 'sum':
      return stableSum(numbers);
    case 'mean':
    case 'avg':
      return stableSum(numbers, numbers.length);
    case 'min': {
      let min = numbers[0];
      for (const value of numbers) min = Math.min(min, value);
      return min;
    }
    case 'max': {
      let max = numbers[0];
      for (const value of numbers) max = Math.max(max, value);
      return max;
    }
    case 'median': {
      const sorted = [...numbers].sort((left, right) => left - right);
      return medianSorted(sorted);
    }
  }

  return null;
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
      numberCache[valueIndex] = coerceFinite(raw);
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

function addToState(state: AggregateState, op: AggOp, value: unknown, numeric: number | null = coerceFinite(value)): void {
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
  const numberValue = numeric;
  if (numberValue === null) return;
  if (op === 'min') {
    state.min = state.min === undefined ? numberValue : Math.min(state.min, numberValue);
  } else if (op === 'max') {
    state.max = state.max === undefined ? numberValue : Math.max(state.max, numberValue);
  } else if (op === 'median') {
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
    case 'median': {
      const numbers = state.numbers ?? [];
      if (numbers.length === 0) return null;
      const sorted = [...numbers].sort((left, right) => left - right);
      return medianSorted(sorted);
    }
  }
}
