import { drawTitleBlock } from './chrome';
import {
  buildColumnFormatter,
  showTable,
  paintTableCanvas,
  resolveConditionalDomain,
  resolveTableStyle,
  type ColumnFormatter,
  type DomTableOptions,
  type HeaderCell,
  type TableViewInput,
  type ViewCell,
  type ViewColumn,
  type ViewRowInfo,
} from './tableView';
import type { RenderContext } from './index';
import { aggregateValues, buildPivotCube, naturalOrder, type PivotAxisEntry, type PivotCube } from '../pivot';
import { resolveSketch } from '../spec/sketch';
import type { Surface } from '../render/surface';
import type { ChartSpec, MatrixSort, MatrixSpec } from '../spec/types';
import type { PointSelection } from '../spec/selection';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, toKey } from '../util/data';
import { isTemporalValue, temporalInstant } from '../util/calendar';
import { alignedFormat } from '../util/columnFormat';
import { formatValue, word } from '../format';
import { publishPick } from '../interaction/select';
import { RowsMemo } from './rowsMemo';
import { ownSelection } from './ownSelection';

const SEP = '\u0000';
/** Ids of the columns that hold totals. */
const GRAND_TOTAL = 'Grand Total';
const TOTAL = 'Total';

/** One distinct value of a grouping field, nested under its parent's path. */
interface AxisNode {
  key: string;
  label: string;
  /** Group keys from the outermost level down to this node. */
  path: string[];
  /** Raw field values along `path` (selection tuples keep real types, e.g. dates). */
  values: unknown[];
  id: string;
  /** Interned pivot-cube path id, for fast aggregate lookups. */
  pid: number;
  depth: number;
  /** Position of this value among its level's values, in the order the rows first mention them. */
  seen: number;
  children: AxisNode[];
}

/** One axis of the pivot: its groups, and how each level's values naturally compare. */
interface Axis {
  roots: AxisNode[];
  natural: Array<(keyA: string, keyB: string) => number>;
}

interface ColumnLeaf {
  id: string;
  pid: number;
  path: string[];
  values: unknown[];
  label: string;
  /** `data` columns carry leaf cells; `subtotal`/`grand` columns aggregate them. */
  kind: 'data' | 'subtotal' | 'grand';
  /** Index of the top-level column group, for group separators. */
  group: number;
}

interface ValueColumn {
  leaf: ColumnLeaf;
  valueIndex: number;
}

interface MatrixRow {
  kind: 'leaf' | 'group' | 'subtotal';
  node: AxisNode;
  expanded: boolean;
  /** Group rows show their aggregate when collapsed or when subtotals sit on top. */
  showValues: boolean;
}

/** Pivot structure derived once per dataset + configuration and reused across redraws and toggles. */
interface MatrixPrep {
  cube: PivotCube;
  rows: Axis;
  valueColumns: ValueColumn[];
  columns: ViewColumn[];
  headerRows: HeaderCell[][];
  /** Conditional-format domains per row hierarchy level (index = depth), per view column. */
  levelDomains: Array<Array<[number, number] | null>>;
  extremes: Array<[number, number] | null>;
  sourceRepresentedRows: number;
  display(rowPid: number, column: ValueColumn): number | null;
  /** Memoized sibling orders keyed by sort signature. */
  orders: Map<string, Map<string, AxisNode[]>>;
}

interface MatrixSortState {
  /** View column id, or `__row__` for the row labels. */
  col: string;
  dir: 'asc' | 'desc';
}

interface MatrixDomState {
  signature: string;
  expanded: Map<string, boolean>;
  sort: MatrixSortState | null;
  memo: RowsMemo<MatrixPrep>;
}

const matrixStates = new WeakMap<Surface, MatrixDomState>();

export function drawMatrix(surface: Surface, spec: ChartSpec, tokens: ThemeTokens, size: Size, context?: RenderContext): void {
  if (spec.type !== 'matrix') return;
  surface.evidence?.begin('aggregate');
  const rect = drawTitleBlock(surface, tokens, size, spec.title, spec.padding);
  if (surface.headless) {
    const prep = prepareMatrix(spec);
    const rows = visibleRows(prep, spec, null, new Map());
    paintTableCanvas({
      ...viewInput(prep, spec, tokens, rect, rows, null, context),
      ctx: surface.marks.ctx,
      evidence: surface.evidence,
      labels: surface.labels,
    });
    return;
  }
  renderMatrix(surface, spec, tokens, size, rect, context);
}

function renderMatrix(surface: Surface, spec: MatrixSpec, tokens: ThemeTokens, size: Size, rect: Rect, context?: RenderContext): void {
  const data = spec.data ?? [];
  const { state, fresh } = matrixStateFor(surface, spec);
  const signature = JSON.stringify([spec.rows, spec.columns ?? [], spec.values, spec.subtotals, spec.grandTotals, spec.columnSort]);
  const prep = state.memo.get(data, signature, context?.revision, () => prepareMatrix(spec));
  const store = context?.store;
  const params = context?.params ?? [];
  const options = (): DomTableOptions => {
    const rows = visibleRows(prep, spec, state.sort, state.expanded);
    return {
      ...viewInput(prep, spec, tokens, rect, rows, state.sort, context),
      container: surface.overlay,
      evidence: surface.evidence,
      labels: surface.labels,
      stickyHeader: true,
      onToggle(row) {
        const target = rows[row];
        if (target?.kind !== 'group') return;
        state.expanded.set(target.node.id, !target.expanded);
        view.update(options());
      },
      onSort(colIndex) {
        const col = prep.columns[colIndex]?.id;
        if (!col) return;
        const previous = state.sort;
        state.sort = { col, dir: previous?.col === col && previous.dir === 'asc' ? 'desc' : 'asc' };
        view.scrollTo(0, view.host.scrollLeft);
        view.update(options());
      },
      onRowClick: store && params.length ? (row, col) => {
        const target = rows[row];
        if (target) publishPick(store, params, () => pathPick(spec, target.node, prep.valueColumns[col - 1]?.leaf), data);
      } : undefined,
      measure: () => measureSource(prep, spec),
      rowKey: (row) => rows[row] && `${rows[row].kind}:${rows[row].node.id}`,
    };
  };
  const view = showTable(surface, 'matrix', options(), fresh);

  surface.collectEvidence = () => {
    surface.evidence?.reset(size, data.length, spec.background ?? tokens.color.background);
    surface.evidence?.begin('aggregate');
    if (surface.labels) surface.labels.records.splice(0, surface.labels.records.length,
      ...surface.labels.records.filter((l) => l.role === 'title' || l.role === 'subtitle'));
    view.recordEvidence();
  };
}

/** What a click selects: the row's group path, plus the column's when a value cell was hit. */
function pathPick(spec: MatrixSpec, node: AxisNode, leaf: ColumnLeaf | undefined): PointSelection {
  return {
    kind: 'point',
    fields: [...spec.rows.slice(0, node.values.length), ...(spec.columns ?? []).slice(0, leaf?.values.length ?? 0)],
    tuples: [[...node.values, ...(leaf?.values ?? [])]],
  };
}

function viewInput(
  prep: MatrixPrep, spec: MatrixSpec, tokens: ThemeTokens, rect: Rect, rows: readonly MatrixRow[], sort: MatrixSortState | null,
  context: RenderContext | undefined,
): TableViewInput {
  const style = resolveTableStyle(tokens, spec.density, spec.gridlines);
  const sortCol = sort ? (sort.col === '__row__' ? 0 : prep.columns.findIndex((column) => column.id === sort.col)) : -1;
  const byLevel = new Map<number, Array<ColumnFormatter | null>>();
  const formattersAt = (depth: number): Array<ColumnFormatter | null> => {
    let formatters = byLevel.get(depth);
    if (!formatters) {
      const domains = prep.levelDomains[depth] ?? [];
      formatters = prep.columns.map((column, i) =>
        buildColumnFormatter(column.conditionalFormat, domains[i] ?? null, tokens, style.color.background));
      byLevel.set(depth, formatters);
    }
    return formatters;
  };
  return {
    tokens,
    rect,
    columns: prep.columns,
    rowCount: rows.length,
    getCell: (rowIndex, colIndex) => matrixCell(prep, rows[rowIndex], colIndex),
    rowInfo: (rowIndex) => rowInfo(rows[rowIndex]),
    ...highlights(prep, spec, rows, context),
    frozenColumns: 1,
    formatters: formattersAt(Math.max(0, spec.rows.length - 1)),
    // Format the visible detail: leaves and collapsed groups; expanded group subtotals stay plain.
    rowFormatters: (rowIndex) => {
      const row = rows[rowIndex];
      if (!row || row.kind === 'subtotal' || (row.kind === 'group' && row.expanded)) return null;
      return formattersAt(row.node.depth);
    },
    extremes: prep.extremes,
    headerRows: prep.headerRows,
    footerRow: spec.grandTotals === true ? {
      kind: 'grandtotal',
      cells: prep.columns.map((_, col): ViewCell => {
        if (col === 0) return { value: word('Grand Total'), raw: null, label: true };
        const value = prep.display(0, prep.valueColumns[col - 1]);
        return { value, raw: value };
      }),
    } : undefined,
    density: spec.density,
    gridlines: spec.gridlines,
    sortState: sortCol >= 0 && sort ? { col: sortCol, dir: sort.dir } : undefined,
    sketch: resolveSketch(spec),
    dataRepresentation: 'aggregate',
    sourceRepresentedRows: prep.sourceRepresentedRows,
  };
}

/** Widths are measured over every hierarchy row so expanding a group never re-flows columns. */
function measureSource(prep: MatrixPrep, spec: MatrixSpec): Pick<TableViewInput, 'rowCount' | 'getCell' | 'rowInfo'> {
  const all = visibleRows(prep, { ...spec, expandDepth: undefined }, null, new Map());
  return {
    rowCount: all.length,
    getCell: (row, col) => matrixCell(prep, all[row], col),
    rowInfo: (row) => rowInfo(all[row]),
  };
}

/**
 * What the matrix's own selection and incoming highlights tint. They are tested on the
 * fields a row (or cell) stands for: a region tints its group with all descendants, a
 * quarter tints that column's cells, and a field the matrix doesn't group by tints nothing.
 */
function highlights(
  prep: MatrixPrep, spec: MatrixSpec, rows: readonly MatrixRow[], context: RenderContext | undefined,
): Pick<TableViewInput, 'highlighted' | 'highlightedCell' | 'selected'> {
  const own = ownSelection(context, spec.data ?? []);
  const emphasis = context?.emphasis?.match;
  if (!own && !emphasis) return {};
  const tinted = (row: Datum): boolean => own?.(row) || emphasis?.(row) || false;
  const rowPath = (index: number): Datum => pathDatum(spec.rows, rows[index]?.node.values);
  return {
    highlighted: (row) => tinted(rowPath(row)),
    highlightedCell: (row, col) => {
      const values = prep.valueColumns[col - 1]?.leaf.values;
      return Boolean(values?.length) && tinted({ ...rowPath(row), ...pathDatum(spec.columns ?? [], values) });
    },
    selected: own ? (row) => own(rowPath(row)) : undefined,
  };
}

function pathDatum(fields: readonly string[], values: readonly unknown[] = []): Datum {
  return Object.fromEntries(values.map((value, i) => [fields[i], value]));
}

function matrixCell(prep: MatrixPrep, row: MatrixRow | undefined, col: number): ViewCell {
  if (!row) return { value: null, raw: null };
  if (col === 0) {
    const label = row.kind === 'subtotal' ? `${row.node.label} ${word('Total')}` : row.node.label;
    return { value: label, raw: null, label: true };
  }
  if (!row.showValues) return { value: null, raw: null };
  const value = prep.display(row.node.pid, prep.valueColumns[col - 1]);
  return { value, raw: value };
}

function rowInfo(row: MatrixRow | undefined): ViewRowInfo {
  if (!row) return { kind: 'leaf', depth: 0 };
  return {
    kind: row.kind === 'group' ? 'group' : row.kind === 'subtotal' ? 'subtotal' : 'leaf',
    depth: row.node.depth,
    expandable: row.kind === 'group',
    expanded: row.expanded,
    label: row.node.label,
  };
}

/** The user's expansion and sort, started afresh when the matrix is about something else. */
function matrixStateFor(surface: Surface, spec: MatrixSpec): { state: MatrixDomState; fresh: boolean } {
  const signature = JSON.stringify([spec.rows, spec.columns ?? [], spec.values.map((v) => [v.field, v.op, v.showAs]), spec.expandDepth, spec.rowSort, spec.subtotals]);
  const existing = matrixStates.get(surface);
  if (existing?.signature === signature) return { state: existing, fresh: false };
  const state: MatrixDomState = { signature, expanded: new Map(), sort: null, memo: new RowsMemo() };
  matrixStates.set(surface, state);
  return { state, fresh: true };
}

/** Flatten the row hierarchy into displayed rows, honoring expansion and sort. */
function visibleRows(prep: MatrixPrep, spec: MatrixSpec, sort: MatrixSortState | null, expanded: ReadonlyMap<string, boolean>): MatrixRow[] {
  const out: MatrixRow[] = [];
  const subtotals = spec.subtotals === true;
  const bottom = spec.subtotalPosition === 'bottom';
  const depthLimit = spec.expandDepth ?? Infinity;
  const ordered = siblingOrder(prep, spec, sort);
  const walk = (nodes: AxisNode[], parentId: string) => {
    for (const node of ordered(nodes, parentId)) {
      if (!node.children.length) {
        out.push({ kind: 'leaf', node, expanded: true, showValues: true });
        continue;
      }
      const open = expanded.get(node.id) ?? node.depth < depthLimit;
      out.push({ kind: 'group', node, expanded: open, showValues: !open || (subtotals && !bottom) });
      if (!open) continue;
      walk(node.children, node.id);
      if (subtotals && bottom) out.push({ kind: 'subtotal', node, expanded: true, showValues: true });
    }
  };
  walk(prep.rows.roots, '');
  return out;
}

/** The order of sibling row groups: the header the user clicked, else `rowSort`. */
function siblingOrder(prep: MatrixPrep, spec: MatrixSpec, sort: MatrixSortState | null): (nodes: AxisNode[], parentId: string) => AxisNode[] {
  const signature = JSON.stringify(sort ?? spec.rowSort ?? null);
  let memo = prep.orders.get(signature);
  if (!memo) prep.orders.set(signature, memo = new Map());
  const compare = rowComparator(prep, spec, sort);
  return (nodes, parentId) => {
    let sorted = memo.get(parentId);
    if (!sorted) memo.set(parentId, sorted = [...nodes].sort(compare));
    return sorted;
  };
}

type NodeOrder = (a: AxisNode, b: AxisNode) => number;

function rowComparator(prep: MatrixPrep, spec: MatrixSpec, sort: MatrixSortState | null): NodeOrder {
  const { rows, columns, valueColumns, cube } = prep;
  if (sort?.col === '__row__') {
    // An explicit order of `values` is what this matrix calls ascending.
    const ascending = nodeComparator(rows, { values: spec.rowSort?.values }, () => null);
    return sort.dir === 'desc' ? (a, b) => ascending(b, a) : ascending;
  }
  if (sort) {
    const column = valueColumns[columns.findIndex(({ id }) => id === sort.col) - 1];
    return nodeComparator(rows, { by: 'value', order: sort.dir }, (node) => (column ? prep.display(node.pid, column) : null));
  }
  const valueIndex = Math.min(spec.rowSort?.valueIndex ?? 0, spec.values.length - 1);
  return nodeComparator(rows, spec.rowSort, (node) => cube.valueAtIds(node.pid, 0, valueIndex));
}

/** Compares siblings by a `rowSort`/`columnSort` rule: listed `values` first, then by the rule; missing measures last. */
function nodeComparator(axis: Axis, rule: MatrixSort = {}, valueOf: (node: AxisNode) => number | null): NodeOrder {
  const dir = rule.order === 'desc' ? -1 : 1;
  const place = placeOf(rule.values);
  const byLabel: NodeOrder = (a, b) => axis.natural[a.depth](a.key, b.key);
  const byRule: NodeOrder = rule.by === 'data' ? (a, b) => (a.seen - b.seen) * dir
    : rule.by !== 'value' ? (a, b) => byLabel(a, b) * dir
      : (a, b) => {
        const [va, vb] = [valueOf(a), valueOf(b)];
        if (va == null || vb == null) return va === vb ? byLabel(a, b) : va == null ? 1 : -1;
        return (va - vb) * dir || byLabel(a, b);
      };
  return (a, b) => {
    const [pa, pb] = [place(a), place(b)];
    return pa === pb ? byRule(a, b) : pa - pb;
  };
}

/** Where a node comes in an explicit list of group values (Infinity: not listed). Dates also match as ISO strings. */
function placeOf(values: readonly (string | number)[] = []): (node: AxisNode) => number {
  const byKey = new Map(values.map((value, i) => [toKey(value), i]));
  const byInstant = new Map(values.filter(isTemporalValue).map((value) => [temporalInstant(value), values.indexOf(value)]));
  return (node) => {
    const value = node.values[node.depth];
    return byKey.get(node.key) ?? (value instanceof Date ? byInstant.get(value.getTime()) : undefined) ?? Infinity;
  };
}

function prepareMatrix(spec: MatrixSpec): MatrixPrep {
  const data = spec.data ?? [];
  const rowFields = spec.rows;
  const columnFields = spec.columns ?? [];
  const valueDefs = spec.values;
  const cube = buildPivotCube(data as Datum[], rowFields, columnFields, valueDefs.map((v) => ({ field: v.field, op: v.op, label: v.label })));
  const rows = axisTree(cube.rowAxis);
  const leafRows: AxisNode[] = [];
  const collectLeaves = (nodes: AxisNode[]) => {
    for (const node of nodes) {
      if (node.children.length) collectLeaves(node.children);
      else leafRows.push(node);
    }
  };
  collectLeaves(rows.roots);

  const columnAxis = axisTree(cube.columnAxis);
  sortColumns(columnAxis, cube, spec);
  const leaves = columnLeaves(columnAxis.roots, spec);
  const dataLeaves = leaves.filter((leaf) => leaf.kind === 'data');
  const valueColumns: ValueColumn[] = leaves.flatMap((leaf) => valueDefs.map((_, valueIndex) => ({ leaf, valueIndex })));

  const rowDenominators = new Map<string, number>();
  const columnDenominators = new Map<string, number>();
  const totalDenominators = new Map<number, number>();
  const sumLeafCells = (rowIds: readonly number[], cols: readonly ColumnLeaf[], valueIndex: number): number => {
    let total = 0;
    for (const row of rowIds) for (const col of cols) total += cube.valueAtIds(row, col.pid, valueIndex) ?? 0;
    return total;
  };
  const leafRowIds = leafRows.map((row) => row.pid);
  const display = (rowPid: number, column: ValueColumn): number | null => {
    const value = cube.valueAtIds(rowPid, column.leaf.pid, column.valueIndex);
    const showAs = valueDefs[column.valueIndex]?.showAs;
    if (!showAs || showAs === 'value') return value;
    let denominator: number | undefined;
    if (showAs === 'percentOfRow') {
      const key = `${rowPid}|${column.valueIndex}`;
      denominator = rowDenominators.get(key);
      if (denominator === undefined) {
        denominator = sumLeafCells([rowPid], dataLeaves, column.valueIndex);
        rowDenominators.set(key, denominator);
      }
    } else if (showAs === 'percentOfColumn') {
      const key = `${column.leaf.id}|${column.valueIndex}`;
      denominator = columnDenominators.get(key);
      if (denominator === undefined) {
        denominator = sumLeafCells(leafRowIds, [column.leaf], column.valueIndex);
        columnDenominators.set(key, denominator);
      }
    } else {
      denominator = totalDenominators.get(column.valueIndex);
      if (denominator === undefined) {
        denominator = sumLeafCells(leafRowIds, dataLeaves, column.valueIndex);
        totalDenominators.set(column.valueIndex, denominator);
      }
    }
    return computeShowAsValue(value, showAs, denominator);
  };

  const columns = buildViewColumns(spec, valueColumns, leaves.length);
  // Conditional formats scale within each hierarchy level, so collapsed groups
  // compare with their siblings rather than with far smaller leaf cells.
  const levels: number[][] = [];
  const collectLevels = (nodes: AxisNode[]) => {
    for (const node of nodes) {
      (levels[node.depth] ??= []).push(node.pid);
      if (node.children.length) collectLevels(node.children);
    }
  };
  collectLevels(rows.roots);
  const shown: number[][] = valueDefs.map(() => []);
  const levelExtents = levels.map((pids) => valueColumns.map((column): [number, number] | null => {
    let min = Infinity;
    let max = -Infinity;
    for (const pid of pids) {
      const v = display(pid, column);
      if (v == null || !Number.isFinite(v)) continue;
      shown[column.valueIndex].push(v);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return min === Infinity ? null : [min, max];
  }));
  const formats = shown.map(alignedFormat);
  valueColumns.forEach(({ valueIndex }, i) => { columns[i + 1].format ??= formats[valueIndex]; });
  const levelDomains = levelExtents.map((extents) => [null, ...extents.map((extent, i) => {
    const cf = columns[i + 1].conditionalFormat;
    return cf ? resolveConditionalDomain(cf, extent ?? []) : null;
  })]);
  const extremes: Array<[number, number] | null> = [null, ...valueColumns.map((_, i) => {
    const all = levelExtents.map((extents) => extents[i]).filter((e): e is [number, number] => e != null);
    return all.length ? [Math.min(...all.map((e) => e[0])), Math.max(...all.map((e) => e[1]))] as [number, number] : null;
  })];

  return {
    cube,
    rows,
    valueColumns,
    columns,
    headerRows: buildHeaderRows(spec, columnAxis.roots, leaves, valueColumns),
    levelDomains,
    extremes,
    sourceRepresentedRows: countRepresentedSourceRows(data, spec),
    display,
    orders: new Map(),
  };
}

/** The grouping hierarchy recorded by the pivot cube, siblings in the order the rows mention them. */
function axisTree(entries: readonly PivotAxisEntry[]): Axis {
  const roots: AxisNode[] = [];
  const byPid = new Map<number, AxisNode>();
  /** Distinct values per level. */
  const levels: Array<Map<string, { seen: number; value: unknown }>> = [];
  for (const entry of entries) {
    const parent = byPid.get(entry.parent);
    const key = entry.key;
    const level = (levels[entry.depth] ??= new Map());
    if (!level.has(key)) level.set(key, { seen: level.size, value: entry.value });
    const node: AxisNode = {
      key,
      label: key === '' ? word('(blank)') : entry.value instanceof Date ? formatValue(entry.value) : key,
      path: parent ? [...parent.path, key] : [key],
      values: parent ? [...parent.values, entry.value] : [entry.value],
      id: parent ? `${parent.id}${SEP}${key}` : key,
      pid: entry.id,
      depth: entry.depth,
      seen: level.get(key)!.seen,
      children: [],
    };
    byPid.set(entry.id, node);
    (parent ? parent.children : roots).push(node);
  }
  return { roots, natural: levels.map((level) => naturalOrder([...level.values()].map(({ value }) => value))) };
}

/** `columnSort` orders siblings within each column group, so nested headers keep their structure. */
function sortColumns(axis: Axis, cube: PivotCube, spec: MatrixSpec): void {
  const valueIndex = Math.min(spec.columnSort?.valueIndex ?? 0, spec.values.length - 1);
  const compare = nodeComparator(axis, spec.columnSort, (node) => cube.valueAtIds(0, node.pid, valueIndex));
  const walk = (siblings: AxisNode[]): void => {
    siblings.sort(compare);
    for (const node of siblings) walk(node.children);
  };
  walk(axis.roots);
}

/** Data leaves in tree order, each group's subtotal after its children, the grand total last. */
function columnLeaves(tree: AxisNode[], spec: MatrixSpec): ColumnLeaf[] {
  const fields = spec.columns ?? [];
  if (!fields.length) {
    return [{ id: '', pid: 0, path: [], values: [], label: spec.values.length === 1 ? valueLabel(spec, 0) : word('Grand Total'), kind: 'data', group: 0 }];
  }
  const out: ColumnLeaf[] = [];
  const subtotals = spec.subtotals === true && fields.length > 1;
  const walk = (nodes: AxisNode[], group: number | null) => {
    nodes.forEach((node, i) => {
      const g = group ?? i;
      if (node.children.length) {
        walk(node.children, g);
        if (subtotals) out.push({ id: `${node.id}${SEP}${TOTAL}`, pid: node.pid, path: node.path, values: node.values, label: word('Total'), kind: 'subtotal', group: g });
      } else {
        out.push({ id: node.id, pid: node.pid, path: node.path, values: node.values, label: node.label, kind: 'data', group: g });
      }
    });
  };
  walk(tree, null);
  if (spec.grandTotals === true) out.push({ id: `${SEP}${GRAND_TOTAL}`, pid: 0, path: [], values: [], label: word('Grand Total'), kind: 'grand', group: tree.length });
  return out;
}

function valueLabel(spec: MatrixSpec, valueIndex: number): string {
  const def = spec.values[valueIndex];
  return def.label ?? def.field;
}

function rowsTitle(spec: MatrixSpec): string {
  return spec.rows.join(' / ') || 'Rows';
}

function buildViewColumns(spec: MatrixSpec, valueColumns: readonly ValueColumn[], leafCount: number): ViewColumn[] {
  const multi = spec.values.length > 1;
  const nested = (spec.columns?.length ?? 0) > 1;
  return [
    { key: '__row__', id: '__row__', title: rowsTitle(spec), align: 'left', type: 'nominal', rowHeader: true },
    ...valueColumns.map(({ leaf, valueIndex }, i): ViewColumn => {
      const def = spec.values[valueIndex];
      const percent = def.showAs !== undefined && def.showAs !== 'value';
      const previous = valueColumns[i - 1];
      const groupStart = i > 0 && valueIndex === 0 && leafCount > 1 &&
        (multi || (nested && previous.leaf.group !== leaf.group) || leaf.kind === 'grand');
      return {
        key: `${leaf.id}:${valueIndex}`,
        id: `${leaf.id}:${valueIndex}`,
        title: multi ? valueLabel(spec, valueIndex) : leaf.label,
        align: 'right',
        type: 'quantitative',
        format: percent ? (def.format?.includes('%') ? def.format : '.1%') : def.format,
        conditionalFormat: leaf.kind === 'data' ? def.conditionalFormat : undefined,
        isMeasure: true,
        prefix: percent ? undefined : def.prefix,
        suffix: percent ? undefined : def.suffix,
        negativeStyle: def.negativeStyle,
        total: leaf.kind !== 'data',
        groupStart,
      };
    }),
  ];
}

function buildHeaderRows(spec: MatrixSpec, tree: AxisNode[], leaves: readonly ColumnLeaf[], valueColumns: readonly ValueColumn[]): HeaderCell[][] {
  const fields = spec.columns ?? [];
  const valueCount = spec.values.length;
  const rowHeader: HeaderCell = { title: rowsTitle(spec), align: 'left', colIndex: 0 };
  if (!fields.length) {
    return [[rowHeader, ...valueColumns.map((_, i) => ({ title: valueCount > 1 ? valueLabel(spec, i) : leaves[0].label, align: 'right' as const, colIndex: i + 1 }))]];
  }
  const levels = fields.length;
  const total = levels + (valueCount > 1 ? 1 : 0);
  const rows: HeaderCell[][] = Array.from({ length: total }, () => []);
  rows[0].push({ ...rowHeader, rowSpan: total });
  const leafIndex = new Map(leaves.map((leaf, i) => [leaf.id, i] as const));
  const leafCell = (leaf: ColumnLeaf, depth: number): HeaderCell => {
    const index = leafIndex.get(leaf.id) ?? 0;
    return {
      title: leaf.label,
      colSpan: valueCount,
      rowSpan: levels - depth,
      align: valueCount > 1 ? 'center' : 'right',
      colIndex: valueCount > 1 ? undefined : 1 + index,
    };
  };
  const span = (node: AxisNode): number =>
    node.children.length ? node.children.reduce((s, child) => s + span(child), 0) + (spec.subtotals === true && levels > 1 ? 1 : 0) : 1;
  const walk = (nodes: AxisNode[]) => {
    for (const node of nodes) {
      if (!node.children.length) {
        rows[node.depth].push(leafCell(leaves[leafIndex.get(node.id) ?? 0], node.depth));
        continue;
      }
      rows[node.depth].push({ title: node.label, colSpan: span(node) * valueCount, align: 'center' });
      walk(node.children);
      const subtotal = leaves.find((leaf) => leaf.kind === 'subtotal' && leaf.id === `${node.id}${SEP}${TOTAL}`);
      if (subtotal) rows[node.depth + 1].push(leafCell(subtotal, node.depth + 1));
    }
  };
  walk(tree);
  const grand = leaves.find((leaf) => leaf.kind === 'grand');
  if (grand) rows[0].push(leafCell(grand, 0));
  if (valueCount > 1) {
    valueColumns.forEach(({ valueIndex }, i) => rows[total - 1].push({ title: valueLabel(spec, valueIndex), align: 'right', colIndex: i + 1 }));
  }
  return rows;
}

function countRepresentedSourceRows(data: readonly Datum[], spec: MatrixSpec): number {
  const reads = spec.values.map((value) => ({ value, read: accessor(value.field) }));
  let count = 0;
  for (const row of data ?? []) {
    if (reads.some(({ value, read }) => aggregateValues([read(row)], value.op) !== null)) count += 1;
  }
  return count;
}

export function computeShowAsValue(
  value: number | null,
  showAs: NonNullable<MatrixSpec['values'][number]['showAs']> | undefined,
  denominator: number,
): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (!showAs || showAs === 'value') return value;
  // An overflowed denominator is not evidence of a zero-percent contribution.
  if (!Number.isFinite(denominator) || denominator === 0) return null;
  const ratio = value / denominator;
  return Number.isFinite(ratio) ? ratio : null;
}
