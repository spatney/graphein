import type { Datum } from '../types';
import { accessor, getField, toKey, toNumber } from '../util/data';
import { lerp } from '../util/math';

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

function sumNumbers(numbers: readonly number[], divisor = 1): number | null {
  let total = 0;
  for (const value of numbers) total += value;
  if (Number.isFinite(total)) return total / divisor;

  let scale = 0;
  for (const value of numbers) scale = Math.max(scale, Math.abs(value));
  let scaled = 0;
  let correction = 0;
  for (const value of numbers) {
    const unit = value / scale;
    const next = scaled + unit;
    correction += Math.abs(scaled) >= Math.abs(unit) ? scaled - next + unit : unit - next + scaled;
    scaled = next;
  }
  const result = ((scaled + correction) / divisor) * scale;
  return Number.isFinite(result) ? result : null;
}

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
      return sumNumbers(numbers);
    case 'mean':
    case 'avg':
      return sumNumbers(numbers, numbers.length);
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
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1
        ? sorted[middle]
        : lerp(sorted[middle - 1], sorted[middle], 0.5);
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

interface PivotCube {
  valueAt(rowPath: string[], colPath: string[], valueIndex: number): number | null;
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

function prefixes(path: string[]): string[][] {
  return Array.from({ length: path.length + 1 }, (_, length) => path.slice(0, length));
}

function cubeKey(rowPath: string[], colPath: string[]): string {
  return `${JSON.stringify(rowPath)}\u0001${JSON.stringify(colPath)}`;
}

function buildPivotCube(
  data: Datum[],
  rowFields: string[],
  columnFields: string[],
  values: PivotValueDef[],
): PivotCube {
  const buckets = new Map<string, AggregateState[]>();
  const cache = new Map<string, number | null>();
  for (const row of data) {
    const rowKeys = rowFields.map((field) => toKey(getField(row, field)));
    const columnKeys = columnFields.map((field) => toKey(getField(row, field)));
    for (const rowPath of prefixes(rowKeys)) {
      for (const colPath of prefixes(columnKeys)) {
        const key = cubeKey(rowPath, colPath);
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = values.map(() => ({}));
          buckets.set(key, bucket);
        }
        values.forEach((valueDef, valueIndex) => {
          addToState(bucket[valueIndex], valueDef.op, getField(row, valueDef.field));
        });
      }
    }
  }
  return {
    valueAt(rowPath, colPath, valueIndex) {
      const valueDef = values[valueIndex];
      if (!valueDef) return null;
      const key = `${cubeKey(rowPath, colPath)}\u0001${valueIndex}`;
      if (cache.has(key)) return cache.get(key)!;
      const bucket = buckets.get(cubeKey(rowPath, colPath));
      const result = bucket ? stateValue(bucket[valueIndex], valueDef.op) : aggregateValues([], valueDef.op);
      cache.set(key, result);
      return result;
    },
  };
}

function addToState(state: AggregateState, op: AggOp, value: unknown): void {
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
      state.first = coerceFinite(value);
      state.hasFirst = true;
    }
    return;
  }
  if (op === 'last') {
    if (value !== null && value !== undefined) state.last = coerceFinite(value);
    return;
  }
  const numberValue = coerceFinite(value);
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
      return state.numbers ? sumNumbers(state.numbers) : Number.isFinite(state.sum) ? state.sum! : null;
    case 'mean':
    case 'avg':
      if (!state.numericCount) return null;
      return state.numbers ? sumNumbers(state.numbers, state.numericCount) : Number.isFinite(state.sum) ? state.sum! / state.numericCount : null;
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
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 1
        ? sorted[middle]
        : lerp(sorted[middle - 1], sorted[middle], 0.5);
    }
  }
}
