import { drawTitleBlock } from './chrome';
import {
  buildColumnFormatter,
  mountTable,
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
import { aggregateValues, buildPivotCube, type PivotAxisEntry, type PivotCube } from '../pivot';
import { resolveSketch } from '../spec/sketch';
import type { Surface } from '../render/surface';
import type { ChartSpec, MatrixSpec } from '../spec/types';
import type { PointSelection } from '../spec/selection';
import type { ThemeTokens } from '../theme';
import type { Datum, Rect, Size } from '../types';
import { accessor, toKey } from '../util/data';
import { formatValue } from '../format';
import { applyPick } from '../interaction/select';

const SEP = '\u0000';
const GRAND_TOTAL = 'Grand Total';
const TOTAL = 'Total';
const BLANK = '(Blank)';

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
  children: AxisNode[];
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
  spec: MatrixSpec;
  cube: PivotCube;
  rowTree: AxisNode[];
  leafRows: AxisNode[];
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
  scrollTop: number;
  scrollLeft: number;
}

const matrixStates = new WeakMap<Surface, MatrixDomState>();
const prepCache = new WeakMap<readonly Datum[], Map<string, MatrixPrep>>();
let collator: Intl.Collator | null = null;

function compareLabels(a: string, b: string): number {
  collator ??= new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

export function drawMatrix(surface: Surface, spec: ChartSpec, tokens: ThemeTokens, size: Size, context?: RenderContext): void {
  if (spec.type !== 'matrix') return;
  surface.evidence?.begin('aggregate');
  const rect = drawTitleBlock(surface, tokens, size, spec.title);
  const prep = prepareMatrix(spec);
  if (surface.headless) {
    const rows = visibleRows(prep, spec, null, new Map());
    paintTableCanvas({
      ...viewInput(prep, spec, tokens, rect, rows, null),
      ctx: surface.marks.ctx,
      evidence: surface.evidence,
      labels: surface.labels,
    });
    return;
  }
  renderMatrix(surface, spec, tokens, size, rect, prep, context);
}

function renderMatrix(
  surface: Surface, spec: MatrixSpec, tokens: ThemeTokens, size: Size, rect: Rect, prep: MatrixPrep, context?: RenderContext,
): void {
  const state = matrixStateFor(surface, spec);
  let rows = visibleRows(prep, spec, state.sort, state.expanded);
  const resetEvidence = () => {
    surface.evidence?.reset(size, spec.data?.length ?? 0, spec.background ?? tokens.color.background);
    surface.evidence?.begin('aggregate');
    if (surface.labels) surface.labels.records.splice(0, surface.labels.records.length,
      ...surface.labels.records.filter((l) => l.role === 'title' || l.role === 'subtitle'));
  };
  const select = context?.store && context.param
    ? { store: context.store, param: context.param, def: context.def ?? { type: 'point' as const } }
    : null;
  const refresh = (top?: number) => {
    if (top !== undefined) {
      view.host.scrollTop = top;
      state.scrollTop = top;
    }
    resetEvidence();
    view.update(options());
  };
  const options = (): DomTableOptions => ({
    ...viewInput(prep, spec, tokens, rect, rows, state.sort),
    highlighted: selectedRows(spec, rows, context),
    container: surface.overlay,
    evidence: surface.evidence,
    labels: surface.labels,
    stickyHeader: true,
    scrollTop: state.scrollTop,
    scrollLeft: state.scrollLeft,
    onScroll(top, left) {
      state.scrollTop = top;
      state.scrollLeft = left;
    },
    onToggle(row) {
      const target = rows[row];
      if (!target || target.kind !== 'group') return;
      state.expanded.set(target.node.id, !target.expanded);
      rows = visibleRows(prep, spec, state.sort, state.expanded);
      refresh();
    },
    onSort(colIndex) {
      const id = colIndex === 0 ? '__row__' : prep.columns[colIndex]?.id;
      if (!id) return;
      const previous = state.sort;
      state.sort = previous?.col === id ? { col: id, dir: previous.dir === 'asc' ? 'desc' : 'asc' } : { col: id, dir: 'asc' };
      rows = visibleRows(prep, spec, state.sort, state.expanded);
      refresh(0);
    },
    onRowClick: select ? (row, col) => {
      const target = rows[row];
      if (!target) return;
      const fields = spec.rows.slice(0, target.node.depth + 1);
      const tuple = [...target.node.values];
      const leaf = col > 0 ? prep.valueColumns[col - 1]?.leaf : undefined;
      if (leaf && leaf.path.length) {
        fields.push(...(spec.columns ?? []).slice(0, leaf.path.length));
        tuple.push(...leaf.values);
      }
      const pick: PointSelection = { kind: 'point', fields, tuples: [tuple] };
      applyPick(select, pick);
      refresh();
    } : undefined,
    measure: measureSource(prep, spec),
  });
  const view = mountTable(options());
  surface.collectEvidence = () => {
    resetEvidence();
    view.recordEvidence();
  };
}

function viewInput(
  prep: MatrixPrep, spec: MatrixSpec, tokens: ThemeTokens, rect: Rect, rows: readonly MatrixRow[], sort: MatrixSortState | null,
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
        if (col === 0) return { value: GRAND_TOTAL, raw: null, label: true };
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
 * Rows inside the matrix's own published selection: a selected group tints
 * with its descendants. Selections over other fields leave rows untinted.
 */
function selectedRows(spec: MatrixSpec, rows: readonly MatrixRow[], context?: RenderContext): ((row: number) => boolean) | undefined {
  const value = context?.param ? context.store?.get(context.param) : null;
  if (!value || value.kind !== 'point' || !value.tuples.length) return undefined;
  const depth = value.fields.findIndex((field, i) => spec.rows[i] !== field);
  const count = depth < 0 ? value.fields.length : depth;
  if (count === 0) return undefined;
  const keys = new Set(value.tuples.map((tuple) => tuple.slice(0, count).map(toKey).join(SEP)));
  return (row) => {
    const node = rows[row]?.node;
    if (!node || node.values.length < count) return false;
    return keys.has(node.values.slice(0, count).map(toKey).join(SEP));
  };
}

function matrixCell(prep: MatrixPrep, row: MatrixRow | undefined, col: number): ViewCell {
  if (!row) return { value: null, raw: null };
  if (col === 0) {
    const label = row.kind === 'subtotal' ? `${row.node.label} ${TOTAL}` : row.node.label;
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

function matrixStateFor(surface: Surface, spec: MatrixSpec): MatrixDomState {
  const signature = JSON.stringify([spec.rows, spec.columns ?? [], spec.values.map((v) => [v.field, v.op, v.showAs]), spec.expandDepth, spec.rowSort, spec.subtotals]);
  const existing = matrixStates.get(surface);
  if (existing && existing.signature === signature) return existing;
  const state: MatrixDomState = { signature, expanded: new Map(), sort: null, scrollTop: 0, scrollLeft: 0 };
  matrixStates.set(surface, state);
  return state;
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
  walk(prep.rowTree, '');
  return out;
}

function siblingOrder(prep: MatrixPrep, spec: MatrixSpec, sort: MatrixSortState | null): (nodes: AxisNode[], parentId: string) => AxisNode[] {
  const byLabel = !sort ? spec.rowSort?.by !== 'value' : sort.col === '__row__';
  const dir = (sort?.dir ?? spec.rowSort?.order ?? 'asc') === 'desc' ? -1 : 1;
  if (byLabel && dir === 1) return (nodes) => nodes;
  const signature = sort ? `${sort.col}|${sort.dir}` : `rowSort|${spec.rowSort?.by}|${spec.rowSort?.valueIndex ?? 0}|${spec.rowSort?.order}`;
  let memo = prep.orders.get(signature);
  if (!memo) {
    memo = new Map();
    prep.orders.set(signature, memo);
  }
  const valueOf = byLabel ? null : sortValue(prep, spec, sort);
  return (nodes, parentId) => {
    const hit = memo!.get(parentId);
    if (hit) return hit;
    const sorted = [...nodes];
    if (valueOf) {
      const keys = new Map(sorted.map((node) => [node, valueOf(node)] as const));
      sorted.sort((a, b) => {
        const va = keys.get(a)!;
        const vb = keys.get(b)!;
        if (va == null || vb == null) return va == null && vb == null ? compareLabels(a.label, b.label) : va == null ? 1 : -1;
        return va === vb ? compareLabels(a.label, b.label) : (va - vb) * dir;
      });
    } else sorted.reverse();
    memo!.set(parentId, sorted);
    return sorted;
  };
}

function sortValue(prep: MatrixPrep, spec: MatrixSpec, sort: MatrixSortState | null): (node: AxisNode) => number | null {
  if (sort) {
    const col = prep.columns.findIndex((column) => column.id === sort.col);
    const column = prep.valueColumns[col - 1];
    return (node) => (column ? prep.display(node.pid, column) : null);
  }
  const valueIndex = Math.min(spec.rowSort?.valueIndex ?? 0, spec.values.length - 1);
  return (node) => prep.cube.valueAtIds(node.pid, 0, valueIndex);
}

function prepareMatrix(spec: MatrixSpec): MatrixPrep {
  const data = spec.data ?? [];
  const signature = JSON.stringify([spec.rows, spec.columns ?? [], spec.values, spec.subtotals, spec.grandTotals, spec.columnSort]);
  let byConfig = prepCache.get(data);
  const hit = byConfig?.get(signature);
  if (hit) return { ...hit, spec };
  const rowFields = spec.rows;
  const columnFields = spec.columns ?? [];
  const valueDefs = spec.values;
  const cube = buildPivotCube(data as Datum[], rowFields, columnFields, valueDefs.map((v) => ({ field: v.field, op: v.op, label: v.label })));
  const rowTree = axisTree(cube.rowAxis);
  const leafRows: AxisNode[] = [];
  const collectLeaves = (nodes: AxisNode[]) => {
    for (const node of nodes) {
      if (node.children.length) collectLeaves(node.children);
      else leafRows.push(node);
    }
  };
  collectLeaves(rowTree);

  const colTree = axisTree(cube.columnAxis);
  sortColumnTree(colTree, cube, spec);
  const leaves = columnLeaves(colTree, spec);
  const dataLeaves = leaves.filter((leaf) => leaf.kind === 'data');
  const valueColumns: ValueColumn[] = leaves.flatMap((leaf) => valueDefs.map((_, valueIndex) => ({ leaf, valueIndex })));

  const rowDenominators = new Map<string, number>();
  const columnDenominators = new Map<string, number>();
  const totalDenominators = new Map<number, number>();
  const sumLeafCells = (rows: readonly number[], cols: readonly ColumnLeaf[], valueIndex: number): number => {
    let total = 0;
    for (const row of rows) for (const col of cols) total += cube.valueAtIds(row, col.pid, valueIndex) ?? 0;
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
  collectLevels(rowTree);
  const levelExtents = levels.map((pids) => valueColumns.map((column): [number, number] | null => {
    let min = Infinity;
    let max = -Infinity;
    for (const pid of pids) {
      const v = display(pid, column);
      if (v == null || !Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return min === Infinity ? null : [min, max];
  }));
  const levelDomains = levelExtents.map((extents) => [null, ...extents.map((extent, i) => {
    const cf = columns[i + 1].conditionalFormat;
    return cf ? resolveConditionalDomain(cf, extent ?? []) : null;
  })]);
  const extremes: Array<[number, number] | null> = [null, ...valueColumns.map((_, i) => {
    const all = levelExtents.map((extents) => extents[i]).filter((e): e is [number, number] => e != null);
    return all.length ? [Math.min(...all.map((e) => e[0])), Math.max(...all.map((e) => e[1]))] as [number, number] : null;
  })];

  const prep: MatrixPrep = {
    spec,
    cube,
    rowTree,
    leafRows,
    valueColumns,
    columns,
    headerRows: buildHeaderRows(spec, colTree, leaves, valueColumns),
    levelDomains,
    extremes,
    sourceRepresentedRows: countRepresentedSourceRows(data, spec),
    display,
    orders: new Map(),
  };
  if (!byConfig) {
    byConfig = new Map();
    prepCache.set(data, byConfig);
  }
  if (byConfig.size > 8) byConfig.clear();
  byConfig.set(signature, prep);
  return prep;
}

/** The grouping hierarchy recorded by the pivot cube; siblings start in natural label order. */
function axisTree(entries: readonly PivotAxisEntry[]): AxisNode[] {
  const roots: AxisNode[] = [];
  const byPid = new Map<number, AxisNode>();
  for (const entry of entries) {
    const parent = byPid.get(entry.parent);
    const key = entry.key;
    const node: AxisNode = {
      key,
      label: key === '' ? BLANK : entry.value instanceof Date ? formatValue(entry.value) : key,
      path: parent ? [...parent.path, key] : [key],
      values: parent ? [...parent.values, entry.value] : [entry.value],
      id: parent ? `${parent.id}${SEP}${key}` : key,
      pid: entry.id,
      depth: entry.depth,
      children: [],
    };
    byPid.set(entry.id, node);
    (parent ? parent.children : roots).push(node);
  }
  const sortTree = (nodes: AxisNode[]) => {
    nodes.sort((a, b) => compareLabels(a.key, b.key));
    for (const node of nodes) if (node.children.length) sortTree(node.children);
  };
  sortTree(roots);
  return roots;
}
/** `columnSort` orders siblings within each column group, so nested headers keep their structure. */
function sortColumnTree(nodes: AxisNode[], cube: PivotCube, spec: MatrixSpec): void {
  const sort = spec.columnSort;
  if (!sort) return;
  const dir = sort.order === 'desc' ? -1 : 1;
  const valueIndex = Math.min(sort.valueIndex ?? 0, spec.values.length - 1);
  const walk = (siblings: AxisNode[]) => {
    if (sort.by === 'label') siblings.sort((a, b) => compareLabels(a.key, b.key) * dir);
    else {
      const totals = new Map(siblings.map((node) => [node, cube.valueAtIds(0, node.pid, valueIndex) ?? -Infinity] as const));
      siblings.sort((a, b) => {
        const d = totals.get(a)! - totals.get(b)!;
        return d === 0 || !Number.isFinite(d) ? compareLabels(a.key, b.key) : d * dir;
      });
    }
    for (const node of siblings) if (node.children.length) walk(node.children);
  };
  walk(nodes);
}

/** Data leaves in tree order, each group's subtotal after its children, the grand total last. */
function columnLeaves(tree: AxisNode[], spec: MatrixSpec): ColumnLeaf[] {
  const fields = spec.columns ?? [];
  if (!fields.length) {
    return [{ id: '', pid: 0, path: [], values: [], label: spec.values.length === 1 ? valueLabel(spec, 0) : GRAND_TOTAL, kind: 'data', group: 0 }];
  }
  const out: ColumnLeaf[] = [];
  const subtotals = spec.subtotals === true && fields.length > 1;
  const walk = (nodes: AxisNode[], group: number | null) => {
    nodes.forEach((node, i) => {
      const g = group ?? i;
      if (node.children.length) {
        walk(node.children, g);
        if (subtotals) out.push({ id: `${node.id}${SEP}${TOTAL}`, pid: node.pid, path: node.path, values: node.values, label: TOTAL, kind: 'subtotal', group: g });
      } else {
        out.push({ id: node.id, pid: node.pid, path: node.path, values: node.values, label: node.label, kind: 'data', group: g });
      }
    });
  };
  walk(tree, null);
  if (spec.grandTotals === true) out.push({ id: `${SEP}${GRAND_TOTAL}`, pid: 0, path: [], values: [], label: GRAND_TOTAL, kind: 'grand', group: tree.length });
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
