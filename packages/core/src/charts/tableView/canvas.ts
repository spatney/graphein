import { paintCanvasText } from '../../render/overlayText';
import { ellipsize, measureText } from '../../render/text';
import { RoughPen } from '../../rough';
import { roundedRect } from '../../shape';
import { recordCanvasLabel, type LabelRole } from '../../render/labelLedger';
import {
  BAR_GAP,
  BAR_LANE_ALPHA,
  BAR_OVERLAY_ALPHA,
  barFill,
  barTrack,
  buildColumnFormatter,
  negativeTextColor,
  type CellPaint,
  type ColumnFormatter,
} from './conditional';
import { layoutColumns } from './layout';
import { sparklineGeometry } from './sparkline';
import { fontFor, resolveTableStyle, rowBackground, type TableStyle } from './style';
import {
  cellText,
  defaultRowInfo,
  normalizedHeaderRows,
  sumWidths,
  type HeaderCell,
  type RowKind,
  type TableViewInput,
  type ViewCell,
  type ViewRowInfo,
} from './types';
import { word } from '../../format';

export type CanvasTableOptions = TableViewInput & {
  ctx: CanvasRenderingContext2D;
  /** Disclose rows/columns that a static export cannot show (default true). */
  clippedCue?: boolean;
  /** Rows the table measures for column widths (all hierarchy rows of a matrix). */
  measure?: Pick<TableViewInput, 'rowCount' | 'getCell' | 'rowInfo'>;
};

const DEFAULT_FORMAT_KINDS: readonly RowKind[] = ['leaf'];

interface Frame {
  o: CanvasTableOptions;
  ctx: CanvasRenderingContext2D;
  style: TableStyle;
  widths: number[];
  valueWidths: number[];
  formatters: Array<ColumnFormatter | null>;
  pen: RoughPen | null;
  x0: number;
  width: number;
}

/**
 * Paint a table into a canvas — the static (headless/PNG) counterpart of the
 * DOM table, sharing its layout, styling and conditional formatting. A static
 * snapshot cannot scroll, so rows and columns that do not fit are counted,
 * disclosed in a continuation row, and recorded as suppressed labels.
 */
export function paintTableCanvas(opts: CanvasTableOptions): void {
  const { ctx, rect, tokens } = opts;
  const style = resolveTableStyle(tokens, opts.density, opts.gridlines);
  const m = style.metrics;
  const formatters = opts.formatters ?? opts.columns.map((column, i) =>
    buildColumnFormatter(column.conditionalFormat, opts.conditionalDomains?.[i] ?? null, tokens, style.color.background));
  const available = Math.max(0, rect.width - 2);
  const layout = layoutColumns(opts.measure ? { ...opts, ...opts.measure } : opts, style, formatters, available, 'static');
  const widths = layout.widths.slice(0, layout.visibleCount);
  const hiddenColumns = opts.columns.length - widths.length;
  opts.widths = widths;

  const headerRows = normalizedHeaderRows(opts);
  const headerHeight = headerRows.length * m.headerHeight;
  const footerHeight = opts.footerRow ? m.rowHeight : 0;
  const capacity = Math.max(0, Math.floor((rect.height - 2 - headerHeight - footerHeight) / m.rowHeight));
  const clipped = capacity < opts.rowCount || hiddenColumns > 0;
  const cue = clipped && opts.clippedCue !== false && capacity > 1;
  const rowsToDraw = Math.max(0, Math.min(opts.rowCount, capacity - (cue ? 1 : 0)));
  const bodyRows = rowsToDraw + (cue ? 1 : 0);
  const frameHeight = Math.max(0, Math.min(rect.height, headerHeight + bodyRows * m.rowHeight + footerHeight + 2));
  const frameWidth = Math.max(0, Math.min(rect.width, sumWidths(widths) + 2));

  const hiddenRows = opts.rowCount - rowsToDraw;
  // Rows the picture counts are not missing from it, as they would be from a chart. Columns take their meaning along.
  opts.labels?.omit({ role: 'data-label', reason: 'static-viewport', required: !cue, count: hiddenRows * opts.columns.length, path: '/dimensions' });
  opts.labels?.omit({ role: 'data-label', reason: 'static-viewport', required: true, count: rowsToDraw * hiddenColumns, path: '/columns' });
  if (opts.dataRepresentation === 'rows') opts.evidence?.data(opts.columns.length ? rowsToDraw : 0, 'rows', 0, cue && opts.columns.length ? hiddenRows : 0);
  else if (opts.dataRepresentation === 'aggregate') {
    opts.evidence?.data(opts.sourceRepresentedRows ?? opts.evidence.snapshot().data.inputRows, 'aggregate');
  }

  const pen = opts.sketch ? new RoughPen(ctx, opts.sketch) : null;
  const f: Frame = { o: opts, ctx, style, widths, valueWidths: layout.valueWidths, formatters, pen, x0: rect.x + 1, width: frameWidth };

  ctx.save();
  ctx.beginPath();
  if (pen) ctx.rect(rect.x, rect.y, frameWidth, frameHeight);
  else roundedRect(ctx, rect.x, rect.y, frameWidth, frameHeight, style.radius);
  ctx.fillStyle = style.color.background;
  ctx.fill();
  ctx.clip();

  paintHeader(f, headerRows);
  const info = opts.rowInfo ?? defaultRowInfo;
  const bodyTop = rect.y + 1 + headerHeight;
  for (let row = 0; row < rowsToDraw; row++) paintRow(f, row, info(row), bodyTop + row * m.rowHeight);
  if (cue) {
    paintCue(f, bodyTop + rowsToDraw * m.rowHeight, hiddenRows, hiddenColumns);
  } else if (clipped && opts.clippedCue !== false) {
    opts.labels?.omit({ role: 'other', reason: 'space', required: false, example: 'Additional rows or columns', path: '/dimensions' });
  }
  if (opts.footerRow) paintFooter(f, bodyTop + bodyRows * m.rowHeight);
  const rulesBottom = bodyTop + rowsToDraw * m.rowHeight;
  paintVerticalRules(f, bodyTop - headerHeight, rulesBottom, headerRows.length);
  if (opts.footerRow) paintVerticalRules(f, bodyTop + bodyRows * m.rowHeight, bodyTop + bodyRows * m.rowHeight + footerHeight, 0);
  ctx.restore();

  if (pen) pen.rect(rect.x, rect.y, frameWidth, frameHeight, { stroke: tokens.color.border });
  else {
    ctx.save();
    ctx.beginPath();
    roundedRect(ctx, rect.x + 0.5, rect.y + 0.5, Math.max(0, frameWidth - 1), Math.max(0, frameHeight - 1), style.radius);
    ctx.lineWidth = 1;
    ctx.strokeStyle = tokens.color.border;
    ctx.stroke();
    ctx.restore();
  }
}

function colX(f: Frame, col: number): number {
  return f.x0 + sumWidths(f.widths, 0, col);
}

function paintHeader(f: Frame, rows: HeaderCell[][]): void {
  const { o, style } = f;
  const m = style.metrics;
  const top = o.rect.y + 1;
  fillRect(f, f.x0, top, f.width - 2, rows.length * m.headerHeight, style.color.headerBg);
  rows.forEach((row, rowIndex) => {
    let cursor = 0;
    for (const cell of row) {
      const start = cell.colIndex ?? cursor;
      const span = Math.max(1, cell.colSpan ?? 1);
      cursor = start + span;
      if (start >= f.widths.length) {
        o.labels?.omit({ role: 'axis-label', reason: 'static-viewport', required: true, example: cell.title, path: '/columns' });
        continue;
      }
      const x = colX(f, start);
      const w = sumWidths(f.widths, start, Math.min(f.widths.length, start + span));
      const y = top + rowIndex * m.headerHeight;
      const h = m.headerHeight * Math.max(1, cell.rowSpan ?? 1);
      const band = cell.colIndex == null && span > 1;
      const sorted = cell.colIndex != null && o.sortState?.col === cell.colIndex;
      const arrow = sorted ? (o.sortState?.dir === 'desc' ? '↓' : '↑') : '';
      const align = cell.align ?? 'left';
      const arrowRoom = arrow ? 14 : 0;
      paintText(f, {
        x: align === 'right' ? x + arrowRoom : x, y, width: w - arrowRoom, height: h, text: cell.title, align,
        color: sorted ? style.color.text : style.color.headerText, weight: style.weight.bold,
        background: style.color.headerBg, role: 'axis-label', padLeft: m.paddingX, padRight: m.paddingX,
      });
      if (arrow) {
        const font = fontFor(style, style.weight.bold);
        const label = Math.min(measureText(cell.title, font).width, w - m.paddingX * 2 - arrowRoom);
        const ax = align === 'right' ? x + w - m.paddingX - label - 12 : align === 'center' ? x + (w + label) / 2 + 3 : x + m.paddingX + label + 3;
        paintCanvasText(f.ctx, { x: ax, y: y + h / 2, text: arrow, font, color: style.color.accentText, size: m.fontSize, baseline: 'middle' });
      }
      hRule(f, x, x + w, y + h, band ? style.color.rule : style.color.ruleStrong);
      if (start > 0 && o.columns[start]?.groupStart) vRule(f, x, y, y + h, style.color.rule);
    }
  });
}

function paintRow(f: Frame, row: number, info: ViewRowInfo, y: number): void {
  const { o, style } = f;
  const m = style.metrics;
  const stripe = o.striped === true && row % 2 === 1 && info.kind === 'leaf';
  const rowBg = o.highlighted?.(row) ? style.color.highlight : rowBackground(style, info.kind, stripe);
  fillRect(f, f.x0, y, f.width - 2, m.rowHeight, rowBg);
  const kinds = o.formatKinds ?? DEFAULT_FORMAT_KINDS;
  const rowFormatters = o.rowFormatters ? o.rowFormatters(row) : kinds.includes(info.kind) ? f.formatters : null;
  for (let col = 0; col < f.widths.length; col++) {
    const cell = o.getCell(row, col);
    const formatter = rowFormatters?.[col] ?? null;
    const paint = formatter ? formatter(cell) : null;
    paintCell(f, row, col, info, cell, paint, y, rowBg);
  }
  if (info.kind === 'subtotal') hRule(f, f.x0, f.x0 + f.width - 2, y, style.color.rule);
  if (style.gridlines === 'horizontal' || style.gridlines === 'both') hRule(f, f.x0, f.x0 + f.width - 2, y + m.rowHeight, style.color.rule);
}

function paintCell(
  f: Frame, row: number, col: number, info: ViewRowInfo, cell: ViewCell, paint: CellPaint | null, y: number, rowBg: string,
): void {
  const { o, style } = f;
  const m = style.metrics;
  const column = o.columns[col];
  const x = colX(f, col);
  const w = f.widths[col];
  const picked = o.highlightedCell?.(row, col) ?? false;
  const bg = paint?.background ?? (picked ? style.color.highlight : rowBg);
  if (bg !== rowBg) fillRect(f, x, y, w, m.rowHeight, bg);
  if (picked) outlineCell(f, x, y, w);
  const strong = info.kind !== 'leaf';
  const weight = paint?.weight ?? (strong || column.total ? style.weight.bold : style.weight.normal);
  const color = paint?.color ?? negativeTextColor(cell.value, column, style.color.text, style.color.negative);
  const text = paint?.showValue === false ? '' : cellText(cell, column);
  if (countsAsMark(o, col, cell)) o.evidence?.mark('cell', x, y, w, m.rowHeight, color, 1, o.rect, 1, bg);
  if (column.rowHeader) {
    const indent = info.depth * m.indent;
    const toggleX = x + m.paddingX + indent;
    if (info.expandable) paintChevron(f, toggleX, y + m.rowHeight / 2, info.expanded !== false);
    const hierarchy = info.expandable || hasHierarchy(o);
    const left = m.paddingX + indent + (hierarchy ? m.toggle + 4 : 0);
    paintText(f, { x, y, width: w, height: m.rowHeight, text, align: 'left', color, weight, background: bg, padLeft: left, padRight: m.paddingX });
    return;
  }
  if (column.sparkline && Array.isArray(cell.value)) {
    paintSparkline(f, cell.value, column.sparkline, x + m.paddingX, y + 6, Math.max(0, w - m.paddingX * 2), m.rowHeight - 12);
    return;
  }
  if (paint?.bar) {
    const track = barTrack(w, m.paddingX, f.valueWidths[col] ?? 0, column.align, paint.showValue !== false);
    paintBar(f, x + track.left, y, track.width, paint, track.overlay);
  }
  const iconFont = fontFor(style, style.weight.bold);
  const iconW = paint?.icon ? measureText(paint.icon, iconFont).width : 0;
  const gap = paint?.icon ? 6 : 0;
  const font = fontFor(style, weight);
  const budget = Math.max(0, w - m.paddingX * 2 - iconW - gap);
  const shown = ellipsize(text, budget, font);
  const textW = measureText(shown, font).width;
  const group = textW + iconW + gap;
  const start = column.align === 'right' ? x + w - m.paddingX - group : column.align === 'center' ? x + (w - group) / 2 : x + m.paddingX;
  const iconFirst = paint?.icon && paint.iconPosition !== 'right';
  const textX = iconFirst ? start + iconW + gap : start;
  const midY = y + m.rowHeight / 2;
  if (paint?.icon) {
    const iconX = iconFirst ? start : start + textW + gap;
    const command = { x: iconX, y: midY, text: paint.icon, font: iconFont, color: paint.iconColor ?? color, size: m.fontSize, baseline: 'middle' as const };
    recordCanvasLabel(o.labels, command, { background: bg, clip: o.rect });
    paintCanvasText(f.ctx, command);
  }
  if (!text) return;
  const command = { x: textX, y: midY, text: shown, font, color, size: m.fontSize, baseline: 'middle' as const };
  recordCanvasLabel(o.labels, command, { fullText: text, budget, background: bg, clip: o.rect });
  if (!shown) o.labels?.omit({ role: 'data-label', reason: 'space', required: false });
  else paintCanvasText(f.ctx, command);
}

/** A picked cell keeps its own color scale, so an outline marks it. */
function outlineCell(f: Frame, x: number, y: number, width: number): void {
  f.ctx.lineWidth = 1;
  f.ctx.strokeStyle = f.style.color.accent;
  f.ctx.strokeRect(x + 0.5, y + 0.5, width - 1, f.style.metrics.rowHeight - 1);
}

function hasHierarchy(o: CanvasTableOptions): boolean {
  const source = o.measure ?? o;
  const info = source.rowInfo;
  if (!info) return false;
  for (let i = 0; i < Math.min(source.rowCount, 200); i++) if (info(i).expandable) return true;
  return false;
}

function paintBar(f: Frame, left: number, y: number, track: number, paint: CellPaint, overlay: boolean): void {
  const { ctx, style } = f;
  const m = style.metrics;
  const bar = paint.bar!;
  const bx = left + bar.from * track;
  const bw = Math.max(0, (bar.to - bar.from) * track);
  const by = y + (m.rowHeight - m.barHeight) / 2;
  const fill = barFill(bar.color, overlay ? BAR_OVERLAY_ALPHA : BAR_LANE_ALPHA);
  if (bar.zero !== undefined) {
    const zx = Math.round(left + bar.zero * track) + 0.5;
    ctx.save();
    ctx.strokeStyle = style.color.ruleStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(zx, by - 2);
    ctx.lineTo(zx, by + m.barHeight + 2);
    ctx.stroke();
    ctx.restore();
  }
  if (bw <= 0) return;
  if (f.pen) {
    f.pen.rect(bx, by, bw, m.barHeight, { stroke: fill, fill, fillAlpha: 0.9, strokeAlpha: 0.9 });
    return;
  }
  ctx.save();
  ctx.beginPath();
  roundedRect(ctx, bx, by, bw, m.barHeight, Math.min(2, bw / 2));
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function paintSparkline(f: Frame, values: unknown[], spark: NonNullable<CanvasTableOptions['columns'][number]['sparkline']>, x: number, y: number, w: number, h: number): void {
  if (w <= 2 || h <= 2) return;
  const shape = sparklineGeometry(values, spark, w, h);
  if (!shape.points.length) return;
  const ctx = f.ctx;
  const color = spark.color ?? f.o.tokens.color.accent;
  ctx.save();
  ctx.translate(x, y);
  if (spark.type === 'bar') {
    ctx.fillStyle = barFill(color, 0.85);
    for (const p of shape.points) ctx.fillRect(p.x - shape.barWidth / 2, Math.min(p.y, p.base), shape.barWidth, Math.max(0.5, Math.abs(p.base - p.y)));
  } else {
    if (spark.type === 'area') {
      ctx.fillStyle = barFill(color, 0.18);
      for (const run of shape.runs) {
        if (run.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(run[0].x, run[0].base);
        for (const p of run) ctx.lineTo(p.x, p.y);
        ctx.lineTo(run[run.length - 1].x, run[run.length - 1].base);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const run of shape.runs) {
      ctx.beginPath();
      run.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      if (run.length === 1) ctx.lineTo(run[0].x + 0.01, run[0].y);
      ctx.stroke();
    }
  }
  ctx.restore();
  f.o.evidence?.segments(shape.points.length);
}

function paintChevron(f: Frame, x: number, cy: number, expanded: boolean): void {
  const { ctx, style } = f;
  const box = style.metrics.toggle;
  const cx = x + box / 2;
  ctx.save();
  ctx.strokeStyle = style.color.textMuted;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (expanded) {
    ctx.moveTo(cx - 3, cy - 1.5);
    ctx.lineTo(cx, cy + 1.5);
    ctx.lineTo(cx + 3, cy - 1.5);
  } else {
    ctx.moveTo(cx - 1.5, cy - 3);
    ctx.lineTo(cx + 1.5, cy);
    ctx.lineTo(cx - 1.5, cy + 3);
  }
  ctx.stroke();
  ctx.restore();
}

function paintFooter(f: Frame, y: number): void {
  const { o, style } = f;
  const m = style.metrics;
  const kind: RowKind = o.footerRow?.kind === 'grandtotal' ? 'grandtotal' : 'subtotal';
  fillRect(f, f.x0, y, f.width - 2, m.rowHeight, style.color.totalBg);
  hRule(f, f.x0, f.x0 + f.width - 2, y, style.color.ruleStrong);
  for (let col = 0; col < f.widths.length; col++) {
    const cell = o.footerRow?.cells[col] ?? { value: null, raw: null };
    const info: ViewRowInfo = { kind, depth: 0 };
    if (o.dataRepresentation === 'aggregate' || o.columns[col]?.rowHeader) {
      paintCell(f, -1, col, info, cell, null, y, style.color.totalBg);
      continue;
    }
    const column = o.columns[col];
    const color = negativeTextColor(cell.value, column, style.color.text, style.color.negative);
    paintText(f, {
      x: colX(f, col), y, width: f.widths[col], height: m.rowHeight, text: cellText(cell, column), align: column.align,
      color, weight: style.weight.bold, background: style.color.totalBg, padLeft: m.paddingX, padRight: m.paddingX,
    });
  }
}

function paintCue(f: Frame, y: number, remaining: number, hiddenColumns: number): void {
  const { style } = f;
  const m = style.metrics;
  fillRect(f, f.x0, y, f.width - 2, m.rowHeight, style.color.background);
  paintText(f, {
    x: f.x0, y, width: f.width - 2, height: m.rowHeight,
    text: hiddenColumns
      ? [...(remaining ? [word('+{n} more rows', { n: remaining })] : []), word('+{n} more columns', { n: hiddenColumns })].join(' · ')
      : word('+{n} more', { n: remaining }),
    align: 'center', color: style.color.textMuted, weight: style.weight.medium,
    background: style.color.background, padLeft: m.paddingX, padRight: m.paddingX,
  });
}

function paintVerticalRules(f: Frame, top: number, bottom: number, headerRowCount: number): void {
  const { o, style } = f;
  const all = style.gridlines === 'vertical' || style.gridlines === 'both';
  const bodyTop = top + headerRowCount * style.metrics.headerHeight;
  for (let col = 1; col < f.widths.length; col++) {
    const x = colX(f, col);
    if (all) vRule(f, x, top, bottom, style.color.rule);
    else if (o.columns[col]?.groupStart) vRule(f, x, bodyTop, bottom, style.color.rule);
    if (col === (o.frozenColumns ?? 0) && col > 0 && !all) vRule(f, x, bodyTop, bottom, style.color.ruleStrong);
  }
}

function fillRect(f: Frame, x: number, y: number, w: number, h: number, color: string): void {
  f.ctx.fillStyle = color;
  f.ctx.fillRect(x, y, w, h);
}

function hRule(f: Frame, x1: number, x2: number, y: number, color: string): void {
  if (f.pen) {
    f.pen.polyline([{ x: x1, y }, { x: x2, y }], { stroke: f.o.tokens.color.border, strokeWidth: 1 });
    return;
  }
  const yy = Math.round(y) - 0.5;
  f.ctx.save();
  f.ctx.strokeStyle = color;
  f.ctx.lineWidth = 1;
  f.ctx.beginPath();
  f.ctx.moveTo(x1, yy);
  f.ctx.lineTo(x2, yy);
  f.ctx.stroke();
  f.ctx.restore();
}

function vRule(f: Frame, x: number, y1: number, y2: number, color: string): void {
  if (f.pen) {
    f.pen.polyline([{ x, y: y1 }, { x, y: y2 }], { stroke: f.o.tokens.color.border, strokeWidth: 1 });
    return;
  }
  const xx = Math.round(x) + 0.5;
  f.ctx.save();
  f.ctx.strokeStyle = color;
  f.ctx.lineWidth = 1;
  f.ctx.beginPath();
  f.ctx.moveTo(xx, y1);
  f.ctx.lineTo(xx, y2);
  f.ctx.stroke();
  f.ctx.restore();
}

interface TextInput {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  align: 'left' | 'center' | 'right';
  color: string;
  weight: number;
  background: string;
  padLeft: number;
  padRight: number;
  role?: LabelRole;
}

function paintText(f: Frame, input: TextInput): void {
  const { o, style } = f;
  const font = fontFor(style, input.weight);
  const budget = Math.max(0, input.width - input.padLeft - input.padRight);
  const text = ellipsize(input.text, budget, font);
  const x = input.align === 'right'
    ? input.x + input.width - input.padRight
    : input.align === 'center'
      ? input.x + input.padLeft + budget / 2
      : input.x + input.padLeft;
  const command = { x, y: input.y + input.height / 2, text, font, color: input.color, size: style.metrics.fontSize, align: input.align, baseline: 'middle' as const };
  recordCanvasLabel(o.labels, command, { fullText: input.text, budget, background: input.background, role: input.role, clip: o.rect });
  if (!text && input.text) o.labels?.omit({ role: input.role ?? 'data-label', reason: 'space', required: input.role === 'axis-label' });
  if (text) paintCanvasText(f.ctx, command);
}

function countsAsMark(o: TableViewInput, col: number, cell: ViewCell): boolean {
  if (o.dataRepresentation !== 'aggregate') return true;
  return !o.columns[col]?.rowHeader && typeof cell.raw === 'number' && Number.isFinite(cell.raw);
}

export { BAR_GAP };
