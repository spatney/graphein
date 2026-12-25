import { drawTitleBlock } from './chrome';
import {
  buildColumnFormatter,
  showTable,
  paintTableCanvas,
  resolveConditionalDomain,
  resolveTableStyle,
  sortRowIndices,
  type DomTableOptions,
  type HeaderCell,
  type TableViewInput,
  type ViewCell,
  type ViewColumn,
  type ViewSparkline,
} from './tableView';
import type { RenderContext } from './index';
import { resolveSketch } from '../spec/sketch';
import type { Surface } from '../render/surface';
import type { ChartSpec, TableColumn, TableSpec } from '../spec/types';
import type { PointSelection } from '../spec/selection';
import type { ThemeTokens } from '../theme';
import type { Datum, FieldType, Rect, Size } from '../types';
import { alignedFormat, holdsNames } from '../util/columnFormat';
import { accessor, inferType, toKey, toNumber } from '../util/data';
import { formatFigure, isNumberFormat, word } from '../format';
import { aggregateValues } from '../pivot';
import { publishPick } from '../interaction/select';
import { RowsMemo } from './rowsMemo';
import { ownSelection } from './ownSelection';

interface TableDomState {
  sortState: TableSortState | null;
  specSortSignature: string;
  columnSignature: string;
  memo: RowsMemo<TablePrep>;
}

interface TableSortState {
  /** Column id (unique even when columns repeat a field), or null when no visible column shows the field. */
  key: string | null;
  field: string;
  dir: 'asc' | 'desc';
}

/** What the rows and column config determine, computed once and reused across redraws. */
interface TablePrep {
  columns: ViewColumn[];
  read: Array<(row: Datum) => unknown>;
  domains: Array<[number, number] | null>;
  extremes: Array<[number, number] | null>;
  /** The latest sort and its result: a redraw must not sort 100k rows again. */
  order?: { key: string; rows: number[] };
  totals?: { key: string; row: TableViewInput['footerRow'] };
}

const tableStates = new WeakMap<Surface, TableDomState>();

export function drawTable(surface: Surface, spec: ChartSpec, tokens: ThemeTokens, size: Size, context?: RenderContext): void {
  if (spec.type !== 'table') return;
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const rect = drawTitleBlock(surface, tokens, size, spec.title, spec.padding);
  if (surface.headless) drawTableCanvas(surface, spec, tokens, rect, context);
  else renderTable(surface, spec, tokens, size, rect, context);
}

function drawTableCanvas(surface: Surface, spec: TableSpec, tokens: ThemeTokens, rect: Rect, context?: RenderContext): void {
  const data = spec.data ?? [];
  const prep = prepareTable(data, spec);
  const sortState = initialSortState(spec, prep.columns);
  const order = sortOrder(data, prep, sortState, spec);
  paintTableCanvas({
    ...viewInput(spec, tokens, rect, data, prep, order, sortState, context),
    ctx: surface.marks.ctx,
    evidence: surface.evidence,
    labels: surface.labels,
  });
}

function renderTable(surface: Surface, spec: TableSpec, tokens: ThemeTokens, size: Size, rect: Rect, context?: RenderContext): void {
  const data = spec.data ?? [];
  const state = tableStateFor(surface);
  const prep = state.memo.get(data, JSON.stringify(spec.columns ?? null), context?.revision, () => prepareTable(data, spec));
  const columnsChanged = syncTableState(state, spec, prep.columns);
  const store = context?.store;
  const params = context?.params ?? [];
  const options = (): DomTableOptions => {
    const order = sortOrder(data, prep, state.sortState, spec);
    return {
      ...viewInput(spec, tokens, rect, data, prep, order, state.sortState, context),
      container: surface.overlay,
      evidence: surface.evidence,
      labels: surface.labels,
      stickyHeader: spec.stickyHeader !== false,
      onSort(colIndex) {
        const { id, key: field } = prep.columns[colIndex] ?? {};
        if (!id || !field) return;
        const previous = state.sortState;
        const dir = previous?.key === id && previous.dir === 'asc' ? 'desc' : 'asc';
        state.sortState = { key: id, field, dir };
        view.scrollTo(0, view.host.scrollLeft);
        view.update(options());
      },
      onRowClick: store && params.length ? (row) => {
        const datum = data[order[row]];
        if (datum) publishPick(store, params, ({ select }) => rowPick(datum, select?.fields ?? rowKeyFields(spec, prep.columns)));
      } : undefined,
    };
  };
  const view = showTable(surface, 'table', options(), columnsChanged);

  surface.collectEvidence = () => {
    surface.evidence?.reset(size, data.length, spec.background ?? tokens.color.background);
    surface.evidence?.begin('rows');
    if (surface.labels) surface.labels.records.splice(0, surface.labels.records.length,
      ...surface.labels.records.filter((l) => l.role === 'title' || l.role === 'subtitle'));
    view.recordEvidence();
  };
}

function rowPick(datum: Datum, fields: readonly string[]): PointSelection | null {
  return fields.length ? { kind: 'point', fields: [...fields], tuples: [fields.map((field) => accessor(field)(datum))] } : null;
}

/** What a click selects when its param doesn't say: `selectBy`, else every non-measure column. */
function rowKeyFields(spec: TableSpec, columns: readonly ViewColumn[]): string[] {
  if (spec.selectBy?.length) return [spec.selectBy].flat();
  return [...new Set(columns.filter((column) => !column.isMeasure && !column.sparkline).map((column) => column.key))];
}

function viewInput(
  spec: TableSpec,
  tokens: ThemeTokens,
  rect: Rect,
  data: readonly Datum[],
  prep: TablePrep,
  order: readonly number[],
  sortState: TableSortState | null,
  context?: RenderContext,
): TableViewInput {
  const style = resolveTableStyle(tokens, spec.density, spec.gridlines);
  const emphasis = context?.emphasis ?? null;
  const selected = ownSelection(context, data);
  const sortCol = sortState ? prep.columns.findIndex((column) => column.id === sortState.key) : -1;
  return {
    tokens,
    rect,
    columns: prep.columns,
    rowCount: order.length,
    getCell(rowIndex, colIndex) {
      const value = prep.read[colIndex](data[order[rowIndex]]);
      return { value, raw: conditionalRaw(value) };
    },
    highlighted: emphasis || selected ? (row) => {
      const datum = data[order[row]];
      return selected?.(datum) || emphasis?.match(datum) || false;
    } : undefined,
    selected: selected ? (row) => selected(data[order[row]]) : undefined,
    frozenColumns: Math.max(0, Math.min(prep.columns.length, Math.floor(spec.frozenColumns ?? 0))),
    striped: spec.striped === true,
    formatters: prep.columns.map((column, i) =>
      buildColumnFormatter(column.conditionalFormat, prep.domains[i], tokens, style.color.background)),
    extremes: prep.extremes,
    headerRows: buildTableHeaderRows(prep.columns),
    footerRow: totalsRow(data, order, prep, spec),
    density: spec.density,
    gridlines: spec.gridlines,
    sortState: sortCol >= 0 && sortState ? { col: sortCol, dir: sortState.dir } : undefined,
    sketch: resolveSketch(spec),
    dataRepresentation: 'rows',
  };
}

function prepareTable(data: readonly Datum[], spec: TableSpec): TablePrep {
  const columns = resolveColumns(data, spec);
  const read = columns.map((column) => accessor(column.key));
  const domains: Array<[number, number] | null> = [];
  const extremes: Array<[number, number] | null> = [];
  columns.forEach((column, i) => {
    const numeric = column.isMeasure || column.conditionalFormat;
    if (!numeric || column.sparkline) {
      domains.push(null);
      extremes.push(null);
      return;
    }
    let min = Infinity;
    let max = -Infinity;
    for (const row of data) {
      const n = toNumber(read[i](row));
      if (!Number.isFinite(n)) continue;
      if (n < min) min = n;
      if (n > max) max = n;
    }
    const extent: [number, number] | null = min === Infinity ? null : [min, max];
    domains.push(column.conditionalFormat ? resolveConditionalDomain(column.conditionalFormat, extent ? extent : []) : null);
    extremes.push(column.isMeasure ? extent : null);
  });
  return { columns, read, domains, extremes };
}

function sortOrder(data: readonly Datum[], prep: TablePrep, sort: TableSortState | null, spec: TableSpec): number[] {
  const key = JSON.stringify(sort);
  if (prep.order?.key !== key) prep.order = { key, rows: sort ? sortRows(data, prep, sort, spec) : data.map((_, i) => i) };
  return prep.order.rows;
}

function sortRows(data: readonly Datum[], prep: TablePrep, sort: TableSortState, spec: TableSpec): number[] {
  const col = prep.columns.findIndex((column) => column.id === sort.key);
  const read = prep.read[col] ?? accessor(sort.field);
  const type = prep.columns[col]?.type ?? spec.columns?.find((column) => column.field === sort.field)?.type ?? inferColumnType(data, sort.field);
  return sortRowIndices(data.length, (i) => read(data[i]), sort.dir, type);
}

function tableStateFor(surface: Surface): TableDomState {
  let state = tableStates.get(surface);
  if (!state) tableStates.set(surface, state = { sortState: null, specSortSignature: '', columnSignature: '', memo: new RowsMemo() });
  return state;
}

/** Carry the user's sort over to this frame's columns; returns whether the columns changed. */
function syncTableState(state: TableDomState, spec: TableSpec, columns: readonly ViewColumn[]): boolean {
  const specSortSignature = sortSignature(spec);
  const columnSignature = columns.map((column) => column.id).join('\u001f');
  const sorted = state.sortState?.key;
  if (state.specSortSignature !== specSortSignature || (sorted && !columns.some((column) => column.id === sorted))) {
    state.sortState = initialSortState(spec, columns);
  }
  const changed = state.columnSignature !== columnSignature;
  Object.assign(state, { specSortSignature, columnSignature });
  return changed;
}

function resolveColumns(data: readonly Datum[], spec: TableSpec): ViewColumn[] {
  const declared = spec.columns?.filter((column) => column.hidden !== true);
  const defs: TableColumn[] = declared ?? Object.keys(data[0] ?? {}).map((field) => ({ field }));
  const seen = new Map<string, number>();
  let previousGroup: string | undefined;
  return defs.map((def, index) => {
    const field = def.field;
    const occurrence = seen.get(field) ?? 0;
    seen.set(field, occurrence + 1);
    const sparkline = resolveSparkline(def, data);
    const type: FieldType = def.type ?? (sparkline ? 'nominal' : inferColumnType(data, field));
    const numeric = type === 'quantitative' && !sparkline;
    // A year or an order number is a name: it isn't summed, grouped by thousands, or left out of a row's key.
    const isMeasure = numeric && !holdsNames(data, field);
    const align = def.align ?? (isMeasure ? 'right' : 'left');
    const group = def.group;
    const groupStart = index > 0 && (group ?? '') !== (previousGroup ?? '');
    previousGroup = group;
    return {
      key: field,
      id: occurrence === 0 ? field : `${field}~${occurrence}`,
      title: def.title ?? field,
      type,
      align,
      format: def.format ?? (isMeasure ? alignedFormat(sampleNumbers(data, field)) : undefined),
      width: def.width,
      conditionalFormat: def.conditionalFormat,
      isMeasure,
      prefix: def.prefix,
      suffix: def.suffix,
      negativeStyle: def.negativeStyle,
      sortable: def.sortable,
      wrap: def.wrap,
      group,
      groupStart: groupStart && (declared ?? []).some((column) => column.group),
      sparkline,
      total: undefined,
      totalOp: def.total,
    } as ViewColumn & { totalOp?: TableColumn['total'] };
  });
}

/** Numbers from all over a column: enough of them to see how it is written. */
function sampleNumbers(data: readonly Datum[], field: string): number[] {
  const read = accessor(field);
  const step = Math.ceil(data.length / 500);
  const values: number[] = [];
  for (let i = 0; i < data.length; i += step) values.push(toNumber(read(data[i])));
  return values;
}

function resolveSparkline(def: TableColumn, data: readonly Datum[]): ViewSparkline | undefined {
  const spark = def.sparkline;
  if (!spark) return undefined;
  const cfg = spark === true ? {} : spark;
  return { type: cfg.type ?? 'line', color: cfg.color, domain: cfg.domain === 'column' ? columnSparkDomain(def.field, data) : 'row' };
}

/** A shared sparkline scale spans every finite value in the column, so rows compare. */
function columnSparkDomain(field: string, data: readonly Datum[]): [number, number] | 'row' {
  const read = accessor(field);
  let min = Infinity;
  let max = -Infinity;
  for (const row of data) {
    const values = read(row);
    if (!Array.isArray(values)) continue;
    for (const v of values) {
      const n = toNumber(v);
      if (!Number.isFinite(n)) continue;
      if (n < min) min = n;
      if (n > max) max = n;
    }
  }
  return min === Infinity ? 'row' : [min, max];
}

function buildTableHeaderRows(columns: readonly ViewColumn[]): HeaderCell[][] | undefined {
  if (!columns.some((column) => column.group)) return undefined;
  const groups: HeaderCell[] = [];
  let index = 0;
  while (index < columns.length) {
    const group = columns[index].group ?? '';
    let span = 1;
    while (index + span < columns.length && (columns[index + span].group ?? '') === group) span += 1;
    groups.push({ title: group, colSpan: span, align: 'center' });
    index += span;
  }
  return [groups, columns.map((column, colIndex) => ({ title: column.title, align: column.align, colIndex }))];
}

/** Percent-formatted measures are ratios: summing them is meaningless, so they total only on request. */
function isRatioColumn(column: ViewColumn): boolean {
  const format = column.format;
  return (typeof format === 'string' && format.includes('%') && isNumberFormat(format)) || column.suffix?.trim() === '%';
}

type TotaledColumn = ViewColumn & { totalOp?: TableColumn['total'] };

function totalsRow(data: readonly Datum[], order: readonly number[], prep: TablePrep, spec: TableSpec): TableViewInput['footerRow'] {
  if (!spec.totals) return undefined;
  const label = typeof spec.totals === 'object' ? spec.totals.label ?? word('Total') : word('Total');
  // `first` and `last` follow the row order; every other total only depends on the rows.
  const ordered = prep.columns.some((column) => ['first', 'last'].includes(String((column as TotaledColumn).totalOp)));
  const key = `${label}\u001f${ordered ? prep.order?.key : ''}`;
  if (prep.totals?.key !== key) prep.totals = { key, row: buildTotalsRow(data, order, prep, label) };
  return prep.totals.row;
}

function buildTotalsRow(data: readonly Datum[], order: readonly number[], prep: TablePrep, label: string): TableViewInput['footerRow'] {
  const columns = prep.columns as TotaledColumn[];
  const labelIndex = Math.max(0, columns.findIndex((column) => !column.isMeasure));
  return {
    kind: 'total' as const,
    cells: columns.map((column, colIndex): ViewCell => {
      if (colIndex === labelIndex) return { value: label, raw: null, label: true };
      const op = column.totalOp === false ? false : column.totalOp ?? (column.isMeasure && !isRatioColumn(column) ? 'sum' : false);
      if (!op) return { value: null, raw: null };
      const read = prep.read[colIndex];
      const value = aggregateValues(order.map((i) => read(data[i])), op);
      // A number of rows isn't in the unit of the column.
      return op === 'count' || op === 'countDistinct' ? { value: formatFigure(value ?? 0), raw: value, label: true } : { value, raw: value };
    }),
  };
}


function inferColumnType(data: readonly Datum[], field: string): FieldType {
  return data.length === 0 ? 'nominal' : inferType(data, field);
}

function initialSortState(spec: TableSpec, columns: readonly ViewColumn[]): TableSortState | null {
  if (!spec.sort) return null;
  const { field, order = 'asc' } = spec.sort;
  return { key: columns.find((column) => column.key === field)?.id ?? null, field, dir: order };
}

function sortSignature(spec: TableSpec): string {
  return spec.sort ? `${spec.sort.field}\u001f${spec.sort.order ?? 'asc'}` : '';
}

function conditionalRaw(value: unknown): number | string | null {
  const n = toNumber(value);
  if (Number.isFinite(n)) return n;
  if (value == null) return null;
  return typeof value === 'object' ? toKey(value) : String(value);
}
