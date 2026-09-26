import type { ConditionalFormat } from '../../spec/types';
import type { ResolvedSketch } from '../../spec/sketch';
import type { ThemeTokens } from '../../theme';
import type { FieldType, Rect } from '../../types';
import { formatValue } from '../../format';
import type { EvidenceLedger, DataRepresentation } from '../../render/evidence';
import type { LabelLedger } from '../../render/labelLedger';
export const HEADER_ROW_HEIGHT = 32;
export const MIN_COL_WIDTH = 72;
export const DEFAULT_BODY_ROW_HEIGHT = 30;
export const FILL_EPS = 0.5;
/** A wobbly, asymmetric border-radius that reads as a hand-drawn frame. */
export const SKETCH_BORDER_RADIUS = '14px 6px 16px 7px / 7px 15px 6px 14px';

export interface ViewColumn {
  key: string;
  title: string;
  align: 'left' | 'center' | 'right';
  format?: string;
  type?: FieldType;
  width?: number;
  conditionalFormat?: ConditionalFormat;
  isMeasure?: boolean;
  prefix?: string;
  suffix?: string;
  negativeStyle?: 'sign' | 'parens' | 'red' | 'parens-red';
  sortable?: boolean;
  wrap?: boolean;
  group?: string;
}

export interface HeaderCell {
  title: string;
  colSpan?: number;
  rowSpan?: number;
  align?: 'left' | 'center' | 'right';
  colIndex?: number;
}

export interface VisibleRange {
  start: number;
  end: number;
  rowHeight: number;
}

export interface BuildTableOptions {
  container: HTMLElement;
  tokens: ThemeTokens;
  rect: Rect;
  columns: ViewColumn[];
  rowCount: number;
  getCell(rowIndex: number, colIndex: number): { value: unknown; raw: number | string | null };
  rowClass?(rowIndex: number): 'normal' | 'subtotal' | 'grandtotal';
  cellIndent?(rowIndex: number, colIndex: number): number;
  rowHeaderSpan?: number;
  striped?: boolean;
  stickyHeader?: boolean;
  onSort?(colIndex: number): void;
  sortState?: { col: number; dir: 'asc' | 'desc' };
  conditionalDomains?: Array<[number, number] | null>;
  headerRows?: HeaderCell[][];
  footerRow?: { cells: Array<{ value: unknown; raw: number | string | null; label?: boolean }> };
  density?: 'comfortable' | 'standard' | 'compact';
  visibleRange?: VisibleRange;
  /** Render hand-drawn chrome (wobbly frame, grid, and data bars) for sketch
   * mode. Carries the resolved rough style (roughness/bowing/seed/...) or null. */
  sketch?: ResolvedSketch | null;
  /** Computed internally by buildTable; column pixel widths fitted to the container. */
  widths?: number[];
  evidence?: EvidenceLedger;
  labels?: LabelLedger;
  dataRepresentation?: DataRepresentation;
  sourceRepresentedRows?: number;
  refreshEvidence?: () => void;
}

export type CanvasTableOptions = Omit<BuildTableOptions, 'container' | 'onSort'> & {
  ctx: CanvasRenderingContext2D;
  clippedCue?: boolean;
};

export function formatCellValue(value: unknown, column: Pick<ViewColumn, 'format'>): string {
  return formatValue(value, column.format);
}

export function formatDisplayValue(
  value: unknown,
  column: Pick<ViewColumn, 'format' | 'prefix' | 'suffix' | 'negativeStyle'>,
): string {
  const raw = typeof value === 'number' ? value : Number(value);
  const negative = Number.isFinite(raw) && raw < 0;
  const baseValue =
    negative && (column.negativeStyle === 'parens' || column.negativeStyle === 'parens-red') ? Math.abs(raw) : value;
  const formatted = formatCellValue(baseValue, column);
  const wrapped = negative && (column.negativeStyle === 'parens' || column.negativeStyle === 'parens-red')
    ? `(${formatted})`
    : formatted;
  return `${column.prefix ?? ''}${wrapped}${column.suffix ?? ''}`;
}

export function resolveConditionalDomain(
  conditionalFormat: ConditionalFormat | undefined,
  values: readonly (number | null | undefined)[],
): [number, number] | null {
  if (!conditionalFormat) return null;
  if ('domain' in conditionalFormat && conditionalFormat.domain) return conditionalFormat.domain;
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value == null || !Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min === Infinity ? null : [min, max];
}

export function computeFittedWidths(columns: readonly ViewColumn[], available: number, minimum = MIN_COL_WIDTH): number[] {
  const natural = columns.map((column) => column.width ?? defaultColumnWidth(column));
  const naturalTotal = natural.reduce((sum, w) => sum + w, 0) || 1;
  if (available <= FILL_EPS) return natural;
  if (naturalTotal <= available) {
    const extra = available - naturalTotal;
    return natural.map((w) => w + extra * (w / naturalTotal));
  }
  // Shrink to fit: iteratively scale columns above the minimum, letting any
  // column clamped at the minimum push its deficit onto the still-flexible ones,
  // so the total lands exactly on `available` whenever the minimums allow it.
  const widths = natural.slice();
  for (let pass = 0; pass < columns.length; pass += 1) {
    const total = widths.reduce((sum, w) => sum + w, 0);
    if (total <= available + FILL_EPS) break;
    let flexTotal = 0;
    let fixedTotal = 0;
    for (const w of widths) {
      if (w > minimum + FILL_EPS) flexTotal += w;
      else fixedTotal += w;
    }
    if (flexTotal <= 0) break;
    const targetFlex = available - fixedTotal;
    const factor = targetFlex <= 0 ? 0 : targetFlex / flexTotal;
    for (let i = 0; i < widths.length; i += 1) {
      if (widths[i] > minimum + FILL_EPS) {
        widths[i] = Math.max(minimum, widths[i] * factor);
      }
    }
  }
  return widths;
}

export function sumWidths(widths: readonly number[]): number {
  return widths.reduce((sum, w) => sum + w, 0);
}

export function densityMetrics(density: BuildTableOptions['density']): {
  rowHeight: number;
  headerHeight: number;
  padding: string;
  paddingX: number;
} {
  if (density === 'comfortable') return { rowHeight: 36, headerHeight: 36, padding: '8px 12px', paddingX: 12 };
  if (density === 'compact') return { rowHeight: 24, headerHeight: 28, padding: '3px 8px', paddingX: 8 };
  return { rowHeight: DEFAULT_BODY_ROW_HEIGHT, headerHeight: HEADER_ROW_HEIGHT, padding: '6px 10px', paddingX: 10 };
}

export function normalizedHeaderRows(opts: Pick<BuildTableOptions, 'headerRows' | 'columns'>): HeaderCell[][] {
  if (opts.headerRows) return opts.headerRows;
  return [
    opts.columns.map((column, colIndex) => ({
      title: column.title,
      align: column.align,
      colIndex,
    })),
  ];
}

export function defaultColumnWidth(column: ViewColumn): number {
  if (column.width) return column.width;
  if (column.isMeasure || column.align === 'right') return 112;
  if (column.type === 'temporal') return 132;
  return 148;
}

export function leftOffset(opts: BuildTableOptions, colIndex: number): number {
  const widths = opts.widths ?? opts.columns.map((column) => column.width ?? defaultColumnWidth(column));
  let left = 0;
  for (let i = 0; i < colIndex; i += 1) left += widths[i] ?? 0;
  return left;
}

export function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)));
}

export function setStyles(styleable: HTMLElement, styles: Record<string, string>): void {
  for (const [key, value] of Object.entries(styles)) {
    styleable.style.setProperty(kebab(key), value);
  }
}

function kebab(key: string): string {
  return key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}
