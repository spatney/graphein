import { measureText } from '../../render/text';
import { BAR_GAP, MIN_BAR_LANE, type ColumnFormatter } from './conditional';
import { fontFor, SORT_GLYPH_SPACE, type TableStyle } from './style';
import { cellText, defaultRowInfo, formatDisplayValue, normalizedHeaderRows, sumWidths, type HeaderCell, type TableViewInput } from './types';

export interface ColumnLayout {
  widths: number[];
  /** Widest formatted value per column; bar tracks are laid out beside it. */
  valueWidths: number[];
  /** Leading columns that fit; static exports drop trailing columns that cannot. */
  visibleCount: number;
}

/** Rows measured per column: the head of the table plus an even spread of the rest. */
const HEAD_SAMPLE = 120;
const SPREAD_SAMPLE = 280;
const MAX_TEXT_WIDTH = 320;
const MAX_VALUE_WIDTH = 480;
const MIN_TEXT_WIDTH = 64;
const TEXT_FLOOR = { scroll: 112, static: 80 } as const;
const PREFERRED_BAR_LANE = 72;
const SPARKLINE_WIDTH = 88;
const MIN_SPARKLINE_WIDTH = 40;
const ICON_GAP = 6;
/** Share of a header's text a static snapshot keeps before it would rather drop a column. */
const READABLE_HEADER = 0.56;

export function sampleRows(rowCount: number): number[] {
  if (rowCount <= HEAD_SAMPLE + SPREAD_SAMPLE) return Array.from({ length: rowCount }, (_, i) => i);
  const out: number[] = [];
  for (let i = 0; i < HEAD_SAMPLE; i++) out.push(i);
  const step = (rowCount - HEAD_SAMPLE) / SPREAD_SAMPLE;
  for (let i = 0; i < SPREAD_SAMPLE; i++) out.push(HEAD_SAMPLE + Math.floor(i * step));
  return out;
}

class Measurer {
  private readonly cache = new Map<string, number>();
  private widestDigit: string | null = null;
  constructor(private readonly font: string) {}
  width(text: string): number {
    if (!text) return 0;
    let w = this.cache.get(text);
    if (w === undefined) {
      w = measureText(text, this.font).width;
      if (this.cache.size < 8192) this.cache.set(text, w);
    }
    return w;
  }
  /** Width with tabular figures: every digit advances like the widest one. */
  numeric(text: string): number {
    if (this.widestDigit === null) {
      let best = 0;
      this.widestDigit = '0';
      for (const d of '0123456789') {
        const w = this.width(d);
        if (w > best) {
          best = w;
          this.widestDigit = d;
        }
      }
    }
    return Math.ceil(this.width(text.replace(/[0-9]/g, this.widestDigit)) + 1);
  }
}

/** A `label` column is a matrix row header: identifying text that gives way only after bar lanes. */
type ColumnKind = 'text' | 'label' | 'number' | 'bar' | 'spark' | 'fixed';

interface ColumnNeeds {
  kind: ColumnKind;
  /** Header and content at ease (bar lanes and sparklines at their preferred size). */
  natural: number;
  /** Smallest width that still shows the full header and values. */
  comfortable: number;
  /** Smallest width that shows full values; headers may ellipsize. */
  min: number;
  valueWidth: number;
  /** Most a column grows when spare width is shared out (the matrix row header). */
  cap?: number;
}

/**
 * Content-aware column sizing shared by the DOM and canvas renderers: header
 * labels and a bounded sample of formatted cells set each column's widths.
 * Space is reclaimed from free text first, then from bar lanes; values are
 * never cut. A scrollable table scrolls rather than squeezing headers, and a
 * static export drops trailing columns that cannot fit.
 */
export function layoutColumns(
  input: TableViewInput,
  style: TableStyle,
  formatters: ReadonlyArray<ColumnFormatter | null>,
  available: number,
  mode: 'scroll' | 'static',
): ColumnLayout {
  const needs = measureColumns(input, style, formatters, mode);
  const frozen = Math.min(input.frozenColumns ?? 0, needs.length);
  let visibleCount = needs.length;
  let widths = fitWidths(needs, available);
  if (mode === 'static' && sumWidths(widths) > available + 0.5 && needs.length > 1) {
    if (sumWidths(needs.map((n) => n.min)) <= available + 0.5) {
      // Every column fits once headers give way: keep them all, values whole.
      widths = squeeze(needs, widths, available);
    } else {
      // A static snapshot keeps whole values and readable headers, so it shows fewer columns instead.
      visibleCount = Math.max(1, frozen);
      let used = sumWidths(needs.map((n) => n.comfortable), 0, visibleCount);
      while (visibleCount < needs.length && used + needs[visibleCount].comfortable <= available + 0.5) {
        used += needs[visibleCount].comfortable;
        visibleCount++;
      }
      widths = fitWidths(needs.slice(0, visibleCount), available);
    }
  }
  return { widths: roundWidths(widths), valueWidths: needs.map((n) => n.valueWidth), visibleCount };
}

/** The width at which column `col` shows its whole header and sampled content, whatever width it has now. */
export function autoFitWidth(
  input: TableViewInput,
  style: TableStyle,
  formatters: ReadonlyArray<ColumnFormatter | null>,
  col: number,
): number {
  const columns = input.columns.map((column, i) => (i === col ? { ...column, width: undefined } : column));
  return Math.ceil(measureColumns({ ...input, columns }, style, formatters, 'scroll')[col].natural);
}

function measureColumns(
  input: TableViewInput,
  style: TableStyle,
  formatters: ReadonlyArray<ColumnFormatter | null>,
  mode: 'scroll' | 'static',
): ColumnNeeds[] {
  const m = style.metrics;
  const pad = m.paddingX * 2;
  const body = new Measurer(fontFor(style, style.weight.normal));
  const bold = new Measurer(fontFor(style, style.weight.bold));
  const rows = sampleRows(input.rowCount);
  const info = input.rowInfo ?? defaultRowInfo;
  const hierarchy = rows.some((row) => info(row).expandable);
  const headerRows = normalizedHeaderRows(input);
  // Full header width, and the narrowest width that still reads clearly. A
  // scrollable table keeps whole headers; a static snapshot may shorten them
  // (never past about half their text) before it drops columns.
  const headerWidth = input.columns.map(() => 0);
  const headerFloor = input.columns.map(() => 0);
  for (const row of headerRows) {
    for (const cell of row) {
      if (cell.colIndex == null || (cell.colSpan ?? 1) > 1) continue;
      const column = input.columns[cell.colIndex];
      const arrow = input.sortState?.col === cell.colIndex || (mode === 'scroll' && column?.sortable !== false);
      const text = bold.width(cell.title);
      const chrome = pad + (arrow ? SORT_GLYPH_SPACE : 0);
      headerWidth[cell.colIndex] = Math.max(headerWidth[cell.colIndex], text + chrome);
      headerFloor[cell.colIndex] = Math.max(headerFloor[cell.colIndex], (mode === 'scroll' ? text : Math.ceil(text * READABLE_HEADER)) + chrome);
    }
  }
  const needs = input.columns.map((column, col): ColumnNeeds => {
    // DOM numbers use tabular figures, so measure digits at the widest figure's advance.
    const numeric = column.isMeasure || column.type === 'quantitative';
    const measure = (text: string, strong: boolean) => {
      const m = strong ? bold : body;
      return numeric ? m.numeric(text) : m.width(text);
    };
    let valueWidth = 0;
    let extra = 0;
    const formatter = formatters[col];
    for (const row of rows) {
      const cell = input.getCell(row, col);
      const rowInfo = info(row);
      const strong = rowInfo.kind !== 'leaf' || Boolean(column.total);
      const indent = column.rowHeader && hierarchy ? rowInfo.depth * m.indent + m.toggle + 4 : 0;
      valueWidth = Math.max(valueWidth, measure(cellText(cell, column), strong) + indent);
      if (formatter && !column.rowHeader) {
        const paint = formatter(cell);
        if (paint?.icon) extra = Math.max(extra, bold.width(paint.icon) + ICON_GAP + 1);
      }
    }
    const extreme = input.extremes?.[col];
    if (extreme && !column.rowHeader && !column.sparkline) {
      for (const v of extreme) valueWidth = Math.max(valueWidth, measure(formatDisplayValue(v, column), Boolean(column.total)));
    }
    const footer = input.footerRow?.cells[col];
    if (footer) valueWidth = Math.max(valueWidth, measure(cellText(footer, column), true) + (column.rowHeader && hierarchy ? m.toggle + 4 : 0));
    valueWidth = Math.ceil(valueWidth);
    const head = headerWidth[col] || bold.width(column.title) + pad;
    const headFloor = Math.min(head, headerFloor[col] || head);
    if (column.width) return { kind: 'fixed', natural: column.width, comfortable: column.width, min: column.width, valueWidth };
    if (column.sparkline) {
      const natural = Math.max(head, SPARKLINE_WIDTH + pad);
      return { kind: 'spark', natural, comfortable: Math.max(headFloor, MIN_SPARKLINE_WIDTH + pad), min: MIN_SPARKLINE_WIDTH + pad, valueWidth: 0 };
    }
    if (column.conditionalFormat?.type === 'bar') {
      const showValue = column.conditionalFormat.showValue !== false;
      const lane = showValue ? valueWidth + BAR_GAP + PREFERRED_BAR_LANE : PREFERRED_BAR_LANE;
      const min = showValue ? valueWidth + pad : MIN_BAR_LANE + pad;
      return { kind: 'bar', natural: Math.min(MAX_VALUE_WIDTH, Math.max(head, lane + pad)), comfortable: Math.max(headFloor, min), min, valueWidth };
    }
    const content = valueWidth + extra + pad;
    if (!numeric && !column.sparkline && column.align !== 'right') {
      const natural = Math.max(MIN_TEXT_WIDTH, Math.min(MAX_TEXT_WIDTH, Math.max(head, content)));
      const floor = column.rowHeader && hierarchy
        ? Math.min(natural, Math.max(TEXT_FLOOR[mode], m.toggle + m.indent * 2 + pad + 48))
        : Math.min(natural, TEXT_FLOOR[mode]);
      return { kind: column.rowHeader ? 'label' : 'text', natural, comfortable: floor, min: floor, valueWidth, ...(column.rowHeader ? { cap: natural + 48 } : {}) };
    }
    const natural = Math.max(MIN_TEXT_WIDTH, Math.min(MAX_VALUE_WIDTH, Math.max(head, content)));
    const comfortable = Math.min(natural, Math.max(headFloor, content));
    return { kind: 'number', natural, comfortable, min: Math.min(comfortable, content), valueWidth };
  });
  widenForBandHeaders(needs, headerRows, bold, pad);
  return needs;
}

/** Group header bands must fit over the columns they span. */
function widenForBandHeaders(needs: ColumnNeeds[], headerRows: HeaderCell[][], header: Measurer, pad: number): void {
  for (const row of headerRows) {
    let cursor = 0;
    for (const cell of row) {
      const start = cell.colIndex ?? cursor;
      const span = Math.max(1, cell.colSpan ?? 1);
      cursor = start + span;
      if (cell.colIndex != null && span < 2) continue;
      const slice = needs.slice(start, start + span).filter((n) => n.kind !== 'fixed');
      if (!slice.length) continue;
      const want = Math.min(MAX_TEXT_WIDTH, header.width(cell.title) + pad);
      for (const key of ['natural', 'comfortable'] as const) {
        const have = slice.reduce((s, n) => s + n[key], 0);
        if (want <= have) continue;
        const add = (want - have) / slice.length;
        for (const n of slice) n[key] += add;
      }
    }
  }
}

/** Free text gives way first, then bar lanes; headers and values are never cut to fit. */
const SHRINK_PASSES: ReadonlyArray<{ kinds: readonly ColumnKind[]; to: 'min' | 'comfortable' }> = [
  { kinds: ['text'], to: 'min' },
  { kinds: ['bar', 'spark'], to: 'comfortable' },
  { kinds: ['label'], to: 'min' },
  { kinds: ['number'], to: 'comfortable' },
];

function fitWidths(needs: readonly ColumnNeeds[], available: number): number[] {
  const widths = needs.map((n) => n.natural);
  if (!(available > 0)) return widths;
  const total = sumWidths(widths);
  if (total <= available) {
    // Share spare width by weight (text a little more), re-sharing whatever capped columns refuse.
    let extra = available - total;
    const open = needs.map((n) => n.kind !== 'fixed');
    for (let pass = 0; pass < 3 && extra > 0.5; pass++) {
      const weights = needs.map((n, i) => (open[i] ? n.natural * (n.kind === 'text' || n.kind === 'label' ? 1.6 : 1) : 0));
      const weightTotal = weights.reduce((s, w) => s + w, 0);
      if (weightTotal <= 0) break;
      let given = 0;
      for (let i = 0; i < widths.length; i++) {
        if (!weights[i]) continue;
        const want = (extra * weights[i]) / weightTotal;
        const room = needs[i].cap === undefined ? want : Math.max(0, needs[i].cap! - widths[i]);
        const add = Math.min(want, room);
        if (add < want) open[i] = false;
        widths[i] += add;
        given += add;
      }
      extra -= given;
    }
    return widths;
  }
  let excess = total - available;
  for (const pass of SHRINK_PASSES) {
    const slack = needs.map((n, i) => (pass.kinds.includes(n.kind) ? Math.max(0, widths[i] - n[pass.to]) : 0));
    const slackTotal = slack.reduce((s, v) => s + v, 0);
    if (slackTotal <= 0) continue;
    const take = Math.min(excess, slackTotal);
    for (let i = 0; i < widths.length; i++) widths[i] -= (take * slack[i]) / slackTotal;
    excess -= take;
    if (excess <= 0.5) break;
  }
  return widths;
}

/** Shrink columns between their comfortable and minimum widths just enough to fit. */
function squeeze(needs: readonly ColumnNeeds[], widths: number[], available: number): number[] {
  const out = widths.slice();
  const excess = sumWidths(out) - available;
  const slack = needs.map((n, i) => Math.max(0, out[i] - n.min));
  const slackTotal = slack.reduce((s, v) => s + v, 0);
  if (excess <= 0 || slackTotal <= 0) return out;
  const take = Math.min(excess, slackTotal);
  for (let i = 0; i < out.length; i++) out[i] -= (take * slack[i]) / slackTotal;
  return out;
}

/** Integer column widths keep grid lines crisp; rounding error lands on the last column. */
function roundWidths(widths: number[]): number[] {
  const out = widths.map((w) => Math.max(1, Math.floor(w + 1e-6)));
  const diff = Math.floor(sumWidths(widths) + 1e-6) - sumWidths(out);
  if (out.length && diff > 0) out[out.length - 1] += diff;
  return out;
}

/** Prefix sums of column widths: left edge of each column. */
export function columnOffsets(widths: readonly number[]): number[] {
  const out: number[] = [];
  let x = 0;
  for (const w of widths) {
    out.push(x);
    x += w;
  }
  return out;
}
