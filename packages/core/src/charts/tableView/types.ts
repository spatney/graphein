import type { ConditionalFormat } from '../../spec/types';
import type { ResolvedSketch } from '../../spec/sketch';
import type { ThemeTokens } from '../../theme';
import type { FieldType, Rect } from '../../types';
import { formatValue } from '../../format';
import type { EvidenceLedger, DataRepresentation } from '../../render/evidence';
import type { LabelLedger } from '../../render/labelLedger';
import type { ColumnFormatter } from './conditional';
import type { TableDensity, TableGridlines } from './style';

/** A wobbly, asymmetric border-radius that reads as a hand-drawn frame. */
export const SKETCH_BORDER_RADIUS = '14px 6px 16px 7px / 7px 15px 6px 14px';

/** Line-chart, filled-area, or column sparkline drawn from a cell's numeric array. */
export interface ViewSparkline {
  type: 'line' | 'area' | 'bar';
  color?: string;
  /** Shared column scale (comparable magnitudes) or per-row scale (shape only). */
  domain: [number, number] | 'row';
}

export interface ViewColumn {
  /** Field key used to read values (not necessarily unique). */
  key: string;
  /** Unique column identity (sort state, DOM classes). Defaults to the key. */
  id?: string;
  title: string;
  align: 'left' | 'center' | 'right';
  format?: string;
  type?: FieldType;
  /** Fixed width in CSS px. */
  width?: number;
  conditionalFormat?: ConditionalFormat;
  isMeasure?: boolean;
  prefix?: string;
  suffix?: string;
  negativeStyle?: 'sign' | 'parens' | 'red' | 'parens-red';
  sortable?: boolean;
  wrap?: boolean;
  group?: string;
  /** Draw the cell's numeric array as a sparkline instead of text. */
  sparkline?: ViewSparkline;
  /** Stepped hierarchy column of a matrix (indent + expand/collapse). */
  rowHeader?: boolean;
  /** A grand-total / subtotal value column of a matrix. */
  total?: boolean;
  /** Draws a separator before this column (column-group boundary). */
  groupStart?: boolean;
}

export interface HeaderCell {
  title: string;
  colSpan?: number;
  rowSpan?: number;
  align?: 'left' | 'center' | 'right';
  colIndex?: number;
}

export interface ViewCell {
  value: unknown;
  raw: number | string | null;
  /** Free text (labels) rather than a value to format. */
  label?: boolean;
}

export type RowKind = 'leaf' | 'group' | 'subtotal' | 'grandtotal';

export interface ViewRowInfo {
  kind: RowKind;
  /** Hierarchy level for stepped row headers. */
  depth: number;
  expandable?: boolean;
  expanded?: boolean;
  /** Accessible name of the row (row-header text). */
  label?: string;
}

export interface VisibleRange {
  start: number;
  end: number;
  rowHeight: number;
}

/** What both the DOM and canvas table renderers consume. */
export interface TableViewInput {
  tokens: ThemeTokens;
  rect: Rect;
  columns: ViewColumn[];
  rowCount: number;
  getCell(rowIndex: number, colIndex: number): ViewCell;
  rowInfo?(rowIndex: number): ViewRowInfo;
  /** Rows matching an active highlight (or picked here) are tinted. */
  highlighted?(rowIndex: number): boolean;
  /** Single cells to mark, for selections that involve a column's own values. */
  highlightedCell?(rowIndex: number, colIndex: number): boolean;
  /** Rows picked in this very table. */
  selected?(rowIndex: number): boolean;
  /** Leading columns pinned while scrolling horizontally (the matrix row header). */
  frozenColumns?: number;
  striped?: boolean;
  conditionalDomains?: Array<[number, number] | null>;
  /** Precompiled per-column formatters; built from `conditionalDomains` when omitted. */
  formatters?: Array<ColumnFormatter | null>;
  /** Conditional formats apply to these row kinds only (default: leaf rows). */
  formatKinds?: readonly RowKind[];
  /** Per-row formatter override (a matrix scales each hierarchy level separately); null leaves the row plain. */
  rowFormatters?(rowIndex: number): ReadonlyArray<ColumnFormatter | null> | null;
  /** Known [min, max] numeric extremes per column for width measurement. */
  extremes?: Array<[number, number] | null>;
  headerRows?: HeaderCell[][];
  footerRow?: { cells: ViewCell[]; kind?: 'total' | 'grandtotal' };
  density?: TableDensity;
  gridlines?: TableGridlines;
  sortState?: { col: number; dir: 'asc' | 'desc' };
  /** Hand-drawn chrome (wobbly frame, grid, and data bars) or null. */
  sketch?: ResolvedSketch | null;
  /** Column pixel widths, filled in by the renderer. */
  widths?: number[];
  evidence?: EvidenceLedger;
  labels?: LabelLedger;
  dataRepresentation?: DataRepresentation;
  sourceRepresentedRows?: number;
}

export function formatCellValue(value: unknown, column: Pick<ViewColumn, 'format'>): string {
  return formatValue(value, column.format);
}

export function formatDisplayValue(
  value: unknown,
  column: Pick<ViewColumn, 'format' | 'prefix' | 'suffix' | 'negativeStyle'>,
): string {
  if (value == null || value === '') return '';
  const raw = typeof value === 'number' ? value : Number(value);
  const parens = (column.negativeStyle === 'parens' || column.negativeStyle === 'parens-red') &&
    Number.isFinite(raw) && raw < 0 && typeof value !== 'boolean';
  const formatted = formatCellValue(parens ? Math.abs(raw) : value, column);
  return `${column.prefix ?? ''}${parens ? `(${formatted})` : formatted}${column.suffix ?? ''}`;
}

/** Display text of a cell: labels verbatim, values through the column format. */
export function cellText(cell: ViewCell, column: ViewColumn): string {
  if (cell.label) return cell.value == null ? '' : String(cell.value);
  if (Array.isArray(cell.value) && column.sparkline) return '';
  return formatDisplayValue(cell.value, column);
}

export function defaultRowInfo(): ViewRowInfo {
  return { kind: 'leaf', depth: 0 };
}

export function normalizedHeaderRows(opts: Pick<TableViewInput, 'headerRows' | 'columns'>): HeaderCell[][] {
  if (opts.headerRows) return opts.headerRows;
  return [opts.columns.map((column, colIndex) => ({ title: column.title, align: column.align, colIndex }))];
}

export function columnId(column: ViewColumn, index: number): string {
  return column.id ?? `${column.key}#${index}`;
}

export function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}

export function sumWidths(widths: readonly number[], start = 0, end = widths.length): number {
  let total = 0;
  for (let i = start; i < end; i++) total += widths[i] ?? 0;
  return total;
}

export function setStyles(styleable: HTMLElement, styles: Record<string, string>): void {
  for (const [key, value] of Object.entries(styles)) {
    styleable.style.setProperty(key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`), value);
  }
}
