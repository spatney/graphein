import { drawTitleBlock } from './chrome';
import {
  buildColumnFormatter,
  mountTable,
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
import { accessor, inferType, toKey, toNumber } from '../util/data';
import { isNumberFormat } from '../format';
import { aggregateValues } from '../pivot';
import { applyPick } from '../interaction/select';
import { makeMatcher } from '../interaction/predicate';

interface TableDomState {
  sortState: TableSortState | null;
  specSortSignature: string;
  columnSignature: string;
  scrollTop: number;
  scrollLeft: number;
}

interface TableSortState {
  /** Unique column id (duplicate fields stay distinguishable). */
  key: string;
  dir: 'asc' | 'desc';
}

/** Column metadata derived once per dataset + column config, reused across redraws. */
interface TablePrep {
  columns: ViewColumn[];
  read: Array<(row: Datum) => unknown>;
  domains: Array<[number, number] | null>;
  extremes: Array<[number, number] | null>;
}

const tableStates = new WeakMap<Surface, TableDomState>();
const prepCache = new WeakMap<readonly Datum[], Map<string, TablePrep>>();

export function drawTable(surface: Surface, spec: ChartSpec, tokens: ThemeTokens, size: Size, context?: RenderContext): void {
  if (spec.type !== 'table') return;
  surface.evidence?.begin('rows');
  surface.evidence?.data(0);
  const rect = drawTitleBlock(surface, tokens, size, spec.title);
  if (surface.headless) drawTableCanvas(surface, spec, tokens, rect, context);
  else renderTable(surface, spec, tokens, size, rect, context);
}

function drawTableCanvas(surface: Surface, spec: TableSpec, tokens: ThemeTokens, rect: Rect, context?: RenderContext): void {
  const data = spec.data ?? [];
  const prep = prepareTable(data, spec);
  const sortState = initialSortState(spec, prep.columns);
  const order = sortOrder(data, prep, sortState);
  paintTableCanvas({
    ...viewInput(spec, tokens, rect, data, prep, order, sortState, context),
    ctx: surface.marks.ctx,
    evidence: surface.evidence,
    labels: surface.labels,
  });
}

function renderTable(surface: Surface, spec: TableSpec, tokens: ThemeTokens, size: Size, rect: Rect, context?: RenderContext): void {
  const data = spec.data ?? [];
  const prep = prepareTable(data, spec);
  const state = tableStateFor(surface, spec, prep.columns);
  let order = sortOrder(data, prep, state.sortState);
  const resetEvidence = () => {
    surface.evidence?.reset(size, data.length, spec.background ?? tokens.color.background);
    surface.evidence?.begin('rows');
    if (surface.labels) surface.labels.records.splice(0, surface.labels.records.length,
      ...surface.labels.records.filter((l) => l.role === 'title' || l.role === 'subtitle'));
  };
  const select = context?.store && context.param
    ? { store: context.store, param: context.param, def: context.def ?? { type: 'point' as const } }
    : null;
  const options = (): DomTableOptions => ({
    ...viewInput(spec, tokens, rect, data, prep, order, state.sortState, context),
    container: surface.overlay,
    evidence: surface.evidence,
    labels: surface.labels,
    stickyHeader: spec.stickyHeader !== false,
    scrollTop: state.scrollTop,
    scrollLeft: state.scrollLeft,
    onScroll(top, left) {
      state.scrollTop = top;
      state.scrollLeft = left;
    },
    onSort(colIndex) {
      const id = prep.columns[colIndex]?.id;
      if (!id) return;
      const previous = state.sortState;
      state.sortState = previous?.key === id ? { key: id, dir: previous.dir === 'asc' ? 'desc' : 'asc' } : { key: id, dir: 'asc' };
      order = sortOrder(data, prep, state.sortState);
      view.host.scrollTop = 0;
      state.scrollTop = 0;
      resetEvidence();
      view.update(options());
    },
    onRowClick: select ? (row) => {
      const datum = data[order[row]];
      if (!datum) return;
      const fields = select.def.fields?.length ? select.def.fields : identityFields(prep.columns);
      if (!fields.length) return;
      const pick: PointSelection = { kind: 'point', fields, tuples: [fields.map((field) => accessor(field)(datum))] };
      applyPick(select, pick);
      resetEvidence();
      view.update(options());
    } : undefined,
  });
  const view = mountTable(options());
  surface.collectEvidence = () => {
    resetEvidence();
    view.recordEvidence();
  };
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
  const own = context?.param ? context.store?.get(context.param) ?? null : null;
  const selected = own ? makeMatcher(own) : null;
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
    highlighted: emphasis || selected
      ? (row) => {
        const datum = data[order[row]];
        return Boolean(datum && ((selected?.(datum)) || emphasis?.match(datum)));
      }
      : undefined,
    frozenColumns: Math.max(0, Math.min(prep.columns.length, Math.floor(spec.frozenColumns ?? 0))),
    striped: spec.striped === true,
    formatters: prep.columns.map((column, i) =>
      buildColumnFormatter(column.conditionalFormat, prep.domains[i], tokens, style.color.background)),
    extremes: prep.extremes,
    headerRows: buildTableHeaderRows(prep.columns),
    footerRow: buildTotalsRow(data, order, prep, spec),
    density: spec.density,
    gridlines: spec.gridlines,
    sortState: sortCol >= 0 && sortState ? { col: sortCol, dir: sortState.dir } : undefined,
    sketch: resolveSketch(spec),
    dataRepresentation: 'rows',
  };
}

function prepareTable(data: readonly Datum[], spec: TableSpec): TablePrep {
  const signature = JSON.stringify(spec.columns ?? null);
  let byConfig = prepCache.get(data);
  const hit = byConfig?.get(signature);
  if (hit) return hit;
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
  const prep = { columns, read, domains, extremes };
  if (!byConfig) {
    byConfig = new Map();
    prepCache.set(data, byConfig);
  }
  if (byConfig.size > 8) byConfig.clear();
  byConfig.set(signature, prep);
  return prep;
}

function sortOrder(data: readonly Datum[], prep: TablePrep, sortState: TableSortState | null): number[] {
  const col = sortState ? prep.columns.findIndex((column) => column.id === sortState.key) : -1;
  if (!sortState || col < 0) return Array.from({ length: data.length }, (_, i) => i);
  const read = prep.read[col];
  return sortRowIndices(data.length, (i) => read(data[i]), sortState.dir, prep.columns[col].type);
}

function tableStateFor(surface: Surface, spec: TableSpec, columns: readonly ViewColumn[]): TableDomState {
  const specSortSignature = sortSignature(spec);
  const columnSignature = columns.map((column) => column.id).join('\u001f');
  const state = tableStates.get(surface) ?? {
    sortState: initialSortState(spec, columns),
    specSortSignature,
    columnSignature,
    scrollTop: 0,
    scrollLeft: 0,
  };
  tableStates.set(surface, state);
  if (state.specSortSignature !== specSortSignature) {
    state.sortState = initialSortState(spec, columns);
    state.specSortSignature = specSortSignature;
  }
  if (state.columnSignature !== columnSignature) {
    state.columnSignature = columnSignature;
    state.scrollTop = 0;
    state.scrollLeft = 0;
  }
  const sortedKey = state.sortState?.key;
  if (sortedKey && !columns.some((column) => column.id === sortedKey)) {
    state.sortState = initialSortState(spec, columns);
  }
  return state;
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
    const isMeasure = type === 'quantitative' && !sparkline;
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
      format: def.format,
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

function buildTotalsRow(data: readonly Datum[], order: readonly number[], prep: TablePrep, spec: TableSpec) {
  if (!spec.totals) return undefined;
  const label = typeof spec.totals === 'object' ? spec.totals.label ?? 'Total' : 'Total';
  const columns = prep.columns as Array<ViewColumn & { totalOp?: TableColumn['total'] }>;
  const labelIndex = Math.max(0, columns.findIndex((column) => !column.isMeasure));
  return {
    kind: 'total' as const,
    cells: columns.map((column, colIndex): ViewCell => {
      if (colIndex === labelIndex) return { value: label, raw: null, label: true };
      const op = column.totalOp === false ? false : column.totalOp ?? (column.isMeasure && !isRatioColumn(column) ? 'sum' : false);
      if (!op) return { value: null, raw: null };
      const read = prep.read[colIndex];
      const value = aggregateValues(order.map((i) => read(data[i])), op);
      return { value, raw: value };
    }),
  };
}

/** Non-measure columns identify a row when a click publishes a selection. */
function identityFields(columns: readonly ViewColumn[]): string[] {
  const out: string[] = [];
  for (const column of columns) if (!column.isMeasure && !column.sparkline && !out.includes(column.key)) out.push(column.key);
  return out;
}

function inferColumnType(data: readonly Datum[], field: string): FieldType {
  return data.length === 0 ? 'nominal' : inferType(data, field);
}

function initialSortState(spec: TableSpec, columns: readonly ViewColumn[]): TableSortState | null {
  if (!spec.sort) return null;
  const column = columns.find((c) => c.key === spec.sort?.field);
  return column?.id ? { key: column.id, dir: spec.sort.order ?? 'asc' } : null;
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
