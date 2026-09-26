import { paintCanvasText } from '../../render/overlayText';
import { fontString, measureText, ellipsize } from '../../render/text';
import { RoughPen } from '../../rough';
import { roundedRect } from '../../shape';
import { recordCanvasLabel, type LabelRole } from '../../render/labelLedger';
import { CanvasTableOptions, HeaderCell, ViewColumn, densityMetrics, normalizedHeaderRows, sumWidths, computeFittedWidths, MIN_COL_WIDTH, FILL_EPS, formatDisplayValue } from './types';
import { canvasRowBackground, negativeTextColor, resolveCanvasConditional, paintDataBar } from './conditional';
export function paintTableCanvas(opts: CanvasTableOptions): void {
  const { ctx, rect, tokens } = opts;
  const metrics = densityMetrics(opts.density);
  const available = Math.max(0, rect.width - 2);
  // Static exports cannot scroll: fit readable columns, then disclose the
  // remaining viewport instead of painting half-visible cell text.
  const minimum = Math.min(MIN_COL_WIDTH, Math.max(48, tokens.font.size.small * 3 + metrics.paddingX * 2));
  let widths = available > FILL_EPS ? computeFittedWidths(opts.columns, available, minimum) : [];
  if (sumWidths(widths) > available + FILL_EPS) {
    let used = 0;
    let visible = 0;
    for (const width of widths) {
      const needed = Math.min(width, minimum);
      if (visible > 0 && used + needed > available) break;
      used += needed;
      visible++;
    }
    widths = computeFittedWidths(opts.columns.slice(0, visible), available, Math.min(minimum, available));
  }
  const hiddenColumns = opts.columns.length - widths.length;
  opts.widths = widths;
  const pen = opts.sketch ? new RoughPen(ctx, opts.sketch) : null;
  const w = Math.max(0, rect.width);
  const h = Math.max(0, rect.height);

  ctx.save();
  ctx.beginPath();
  if (pen) {
    // A plain-rect clip keeps content contained; the wobbly frame is stroked
    // on top after `restore()` so its outer wobble isn't clipped away.
    ctx.rect(rect.x, rect.y, w, h);
    ctx.fillStyle = tokens.color.background;
    ctx.fill();
  } else {
    roundedRect(ctx, rect.x, rect.y, w, h, tokens.radius.sm);
    ctx.fillStyle = tokens.color.background;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = tokens.color.border;
    ctx.stroke();
  }
  ctx.clip();

  const headerRows = normalizedHeaderRows(opts);
  const headerHeight = headerRows.length * metrics.headerHeight;
  const footerHeight = opts.footerRow ? metrics.rowHeight : 0;
  const bodyTop = rect.y + headerHeight;
  const bodyBottom = rect.y + rect.height - footerHeight;
  const bodyHeight = Math.max(0, bodyBottom - bodyTop);
  const rowCapacity = Math.max(0, Math.floor(bodyHeight / metrics.rowHeight));
  const clipped = rowCapacity < opts.rowCount || hiddenColumns > 0;
  const cueReserve = clipped && opts.clippedCue !== false && rowCapacity > 1 ? metrics.rowHeight : 0;
  const rowsToDraw = Math.max(0, Math.min(opts.rowCount, rowCapacity - (cueReserve > 0 ? 1 : 0)));
  opts.labels?.omit({ role: 'data-label', reason: 'static-viewport', required: true,
    count: (opts.rowCount - rowsToDraw) * opts.columns.length + rowsToDraw * hiddenColumns, path: '/dimensions' });
  if (opts.dataRepresentation === 'rows') opts.evidence?.data(opts.columns.length ? rowsToDraw : 0);
  else if (opts.dataRepresentation === 'aggregate') {
    opts.evidence?.data(opts.sourceRepresentedRows ?? opts.evidence.snapshot().data.inputRows, 'aggregate');
  }

  paintHeaderCanvas(opts, widths, headerRows, metrics, pen);
  for (let rowIndex = 0; rowIndex < rowsToDraw; rowIndex += 1) {
    paintBodyRowCanvas(opts, widths, rowIndex, bodyTop + rowIndex * metrics.rowHeight, metrics, pen);
  }
  if (cueReserve > 0) {
    paintClippedCueCanvas(opts, bodyTop + rowsToDraw * metrics.rowHeight, metrics, opts.rowCount - rowsToDraw, hiddenColumns);
  } else if (clipped && opts.clippedCue !== false) {
    opts.labels?.omit({ role: 'other', reason: 'space', required: false,
      example: 'Additional rows or columns', path: '/dimensions' });
  }
  if (opts.footerRow) {
    paintFooterCanvas(opts, widths, rect.y + rect.height - metrics.rowHeight, metrics, pen);
  }

  ctx.restore();

  if (pen) pen.rect(rect.x, rect.y, w, h, { stroke: tokens.color.border });
}
function paintHeaderCanvas(
  opts: CanvasTableOptions,
  widths: readonly number[],
  rows: HeaderCell[][],
  metrics: ReturnType<typeof densityMetrics>,
  pen?: RoughPen | null,
): void {
  rows.forEach((row, rowIndex) => {
    let cursor = 0;
    for (const cell of row) {
      const start = cell.colIndex ?? cursor;
      const colSpan = Math.max(1, cell.colSpan ?? 1);
      const rowSpan = Math.max(1, cell.rowSpan ?? 1);
      if (start >= widths.length) {
        opts.labels?.omit({ role: 'axis-label', reason: 'static-viewport', required: true,
          example: cell.title, path: '/columns' });
        cursor = start + colSpan;
        continue;
      }
      const x = opts.rect.x + sumWidths(widths.slice(0, start));
      const y = opts.rect.y + rowIndex * metrics.headerHeight;
      const w = sumWidths(widths.slice(start, start + colSpan));
      const h = metrics.headerHeight * rowSpan;
      paintCellBox(opts.ctx, x, y, w, h, opts.tokens.color.surface, opts.tokens.color.border, false, pen);
      paintCellText(opts, {
        x,
        y,
        width: w,
        height: h,
        text: cell.title,
        align: cell.align ?? 'left',
        color: opts.tokens.color.text,
        weight: opts.tokens.font.weight.bold,
        paddingX: metrics.paddingX,
        background: opts.tokens.color.surface,
        role: 'axis-label',
      });
      cursor = start + colSpan;
    }
  });
}

function paintBodyRowCanvas(
  opts: CanvasTableOptions,
  widths: readonly number[],
  rowIndex: number,
  y: number,
  metrics: ReturnType<typeof densityMetrics>,
  pen?: RoughPen | null,
): void {
  const cls = opts.rowClass?.(rowIndex) ?? 'normal';
  let x = opts.rect.x;
  for (let colIndex = 0; colIndex < widths.length; colIndex += 1) {
    const column = opts.columns[colIndex] as ViewColumn;
    const width = widths[colIndex] ?? 0;
    const cell = opts.getCell(rowIndex, colIndex);
    const baseBg = canvasRowBackground(opts, rowIndex, cls);
    const conditional = resolveCanvasConditional(opts, column, colIndex, cell, baseBg);
    const bg = conditional.background ?? baseBg;
    paintCellBox(opts.ctx, x, y, width, metrics.rowHeight, bg, opts.tokens.color.border, false, pen);
    if (conditional.bar) paintDataBar(opts, x, y, width, metrics.rowHeight, conditional.bar, pen);
    const indent = opts.cellIndent?.(rowIndex, colIndex) ?? 0;
    const text = conditional.showValue === false ? '' : formatDisplayValue(cell.value, column);
    const color = negativeTextColor(cell.value, column, conditional.color ?? opts.tokens.color.text);
    if (opts.dataRepresentation !== 'aggregate' ||
      (colIndex >= (opts.rowHeaderSpan ?? 0) && cell.raw != null && Number.isFinite(cell.raw))) {
      opts.evidence?.mark('cell', x, y, width, metrics.rowHeight, color, 1, opts.rect, 1, bg);
    }
    const weight = conditional.weight ?? (cls === 'normal' ? opts.tokens.font.weight.normal : opts.tokens.font.weight.bold);
    paintCellValueWithIcon(opts, {
      x,
      y,
      width,
      height: metrics.rowHeight,
      text,
      align: column.align,
      color,
      weight,
      paddingX: metrics.paddingX + indent,
      icon: conditional.icon,
      iconColor: conditional.iconColor,
      iconPosition: conditional.iconPosition,
      background: bg,
    });
    x += width;
  }
}

function paintFooterCanvas(
  opts: CanvasTableOptions,
  widths: readonly number[],
  y: number,
  metrics: ReturnType<typeof densityMetrics>,
  pen?: RoughPen | null,
): void {
  let x = opts.rect.x;
  for (let colIndex = 0; colIndex < widths.length; colIndex += 1) {
    const column = opts.columns[colIndex] as ViewColumn;
    const width = widths[colIndex] ?? 0;
    const cell = opts.footerRow?.cells[colIndex] ?? { value: null, raw: null };
    paintCellBox(opts.ctx, x, y, width, metrics.rowHeight, opts.tokens.color.surface, opts.tokens.color.border, true, pen);
    paintCellText(opts, {
      x,
      y,
      width,
      height: metrics.rowHeight,
      text: cell.label ? String(cell.value ?? '') : formatDisplayValue(cell.value, column),
      align: column.align,
      color: negativeTextColor(cell.value, column, opts.tokens.color.text),
      weight: opts.tokens.font.weight.bold,
      paddingX: metrics.paddingX,
    });
    x += width;
  }
}

function paintClippedCueCanvas(
  opts: CanvasTableOptions,
  y: number,
  metrics: ReturnType<typeof densityMetrics>,
  remaining: number,
  hiddenColumns = 0,
): void {
  paintCellBox(opts.ctx, opts.rect.x, y, opts.rect.width, metrics.rowHeight, opts.tokens.color.background, opts.tokens.color.border);
  paintCellText(opts, {
    x: opts.rect.x,
    y,
    width: opts.rect.width,
    height: metrics.rowHeight,
    text: hiddenColumns
      ? `…${remaining ? `${remaining} more rows · ` : ''}${hiddenColumns} more columns`
      : `…${remaining} more`,
    align: 'center',
    color: opts.tokens.color.textMuted,
    weight: opts.tokens.font.weight.medium,
    paddingX: metrics.paddingX,
  });
}

function paintCellBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  background: string,
  border: string,
  topBorder = false,
  pen?: RoughPen | null,
): void {
  ctx.save();
  ctx.fillStyle = background;
  ctx.fillRect(x, y, width, height);
  if (pen) {
    // Flat fill (above) keeps stripes / conditional color-scales unchanged; only
    // the separators are hand-drawn. An "L" through the right + bottom edges is
    // one doubled wobbly stroke per cell (shared edges drawn once by each cell).
    pen.polyline(
      [
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ],
      { stroke: border, strokeWidth: 1 },
    );
    if (topBorder) {
      pen.polyline([{ x, y }, { x: x + width, y }], { stroke: border, strokeWidth: 1 });
    }
    ctx.restore();
    return;
  }
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + width, y);
  ctx.lineTo(x + width, y + height);
  ctx.moveTo(x, y + height);
  ctx.lineTo(x + width, y + height);
  if (topBorder) {
    ctx.moveTo(x, y);
    ctx.lineTo(x + width, y);
  }
  ctx.stroke();
  ctx.restore();
}
function paintCellValueWithIcon(
  opts: CanvasTableOptions,
  input: {
    x: number;
    y: number;
    width: number;
    height: number;
    text: string;
    align: 'left' | 'center' | 'right';
    color: string;
    weight: number | string;
    paddingX: number;
    icon?: string;
    iconColor?: string;
    iconPosition?: 'left' | 'right';
    background?: string;
  },
): void {
  const font = fontString(opts.tokens.font.size.small, opts.tokens.font.family, input.weight);
  const gap = input.icon ? 6 : 0;
  const iconFont = fontString(opts.tokens.font.size.small, opts.tokens.font.family, opts.tokens.font.weight.bold);
  const iconW = input.icon ? measureText(input.icon, iconFont).width : 0;
  const textMax = Math.max(0, input.width - input.paddingX * 2 - iconW - gap);
  const text = ellipsize(input.text, textMax, font);
  const textW = measureText(text, font).width;
  const groupW = textW + iconW + gap;
  let start = input.x + input.paddingX;
  if (input.align === 'right') start = input.x + input.width - input.paddingX - groupW;
  else if (input.align === 'center') start = input.x + (input.width - groupW) / 2;
  const midY = input.y + input.height / 2;
  const iconFirst = input.icon && input.iconPosition !== 'right';
  const iconX = iconFirst ? start : start + textW + gap;
  const textX = iconFirst ? start + iconW + gap : start;
  recordCanvasLabel(opts.labels, {
    x: textX, y: midY, text, font, color: input.color, size: opts.tokens.font.size.small, baseline: 'middle',
  }, { fullText: input.text, budget: textMax, background: input.background, clip: opts.rect });
  if (!text && input.text) opts.labels?.omit({ role: 'data-label', reason: 'space', required: false });

  if (input.icon) {
    recordCanvasLabel(opts.labels, {
      x: iconX, y: midY, text: input.icon, font: iconFont, color: input.iconColor ?? input.color,
      size: opts.tokens.font.size.small, baseline: 'middle',
    }, { background: input.background, clip: opts.rect });
    paintCanvasText(opts.ctx, {
      x: iconX,
      y: midY,
      text: input.icon,
      font: iconFont,
      color: input.iconColor ?? input.color,
      size: opts.tokens.font.size.small,
      baseline: 'middle',
    });
  }
  paintRawCellText(opts, textX, midY, text, font, input.color, opts.tokens.font.size.small);
}

function paintCellText(
  opts: CanvasTableOptions,
  input: {
    x: number;
    y: number;
    width: number;
    height: number;
    text: string;
    align: 'left' | 'center' | 'right';
    color: string;
    weight: number | string;
    paddingX: number;
    background?: string;
    role?: LabelRole;
  },
): void {
  const font = fontString(opts.tokens.font.size.small, opts.tokens.font.family, input.weight);
  const maxWidth = Math.max(0, input.width - input.paddingX * 2);
  const text = ellipsize(input.text, maxWidth, font);
  const x =
    input.align === 'right'
      ? input.x + input.width - input.paddingX
      : input.align === 'center'
        ? input.x + input.width / 2
        : input.x + input.paddingX;
  recordCanvasLabel(opts.labels, {
    x, y: input.y + input.height / 2, text, font, color: input.color, size: opts.tokens.font.size.small,
    align: input.align, baseline: 'middle',
  }, { fullText: input.text, budget: maxWidth, background: input.background, role: input.role, clip: opts.rect });
  if (!text && input.text) opts.labels?.omit({ role: input.role ?? 'data-label', reason: 'space', required: input.role === 'axis-label' });
  paintRawCellText(opts, x, input.y + input.height / 2, text, font, input.color, opts.tokens.font.size.small, input.align);
}

function paintRawCellText(
  opts: CanvasTableOptions,
  x: number,
  y: number,
  text: string,
  font: string,
  color: string,
  size: number,
  align: CanvasTextAlign = 'left',
): void {
  if (!text) return;
  paintCanvasText(opts.ctx, {
    x,
    y,
    text,
    font,
    color,
    size,
    align,
    baseline: 'middle',
  });
}
