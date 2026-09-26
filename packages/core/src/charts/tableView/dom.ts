import { recordDomLabels } from '../../render/labelLedger';
import { applyConditionalFormatting, applyNegativeStyle, gridBorderColor, rowBackground, setCellBaseStyles } from './conditional';
import { BuildTableOptions, SKETCH_BORDER_RADIUS, computeFittedWidths, densityMetrics, normalizedHeaderRows, clampInt, setStyles, leftOffset, formatDisplayValue } from './types';

let cachedScrollbarWidth: number | null = null;
export function buildTable(opts: BuildTableOptions): void {
  const { container, rect, tokens } = opts;
  // When the body is taller than the container a vertical scrollbar appears and
  // eats horizontal space; reserve its (platform-specific) width so the last
  // column isn't clipped behind a spurious horizontal scrollbar.
  const reserve = willScrollVertically(opts) ? scrollbarWidth() : 0;
  const available = Math.max(0, rect.width - 2 - reserve);
  opts.widths = computeFittedWidths(opts.columns, available);
  const tableWidth = Math.max(available, sumWidths(opts.widths));
  setStyles(container, {
    position: 'absolute',
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${Math.max(0, rect.width)}px`,
    height: `${Math.max(0, rect.height)}px`,
    overflow: 'auto',
    pointerEvents: 'auto',
    boxSizing: 'border-box',
    border: `1px solid ${opts.sketch ? 'transparent' : tokens.color.border}`,
    borderRadius: opts.sketch ? SKETCH_BORDER_RADIUS : `${tokens.radius.sm}px`,
    background: tokens.color.background,
  });

  container.replaceChildren();

  const table = document.createElement('table');
  table.setAttribute('role', 'table');
  setStyles(table, {
    width: `${tableWidth}px`,
    minWidth: '100%',
    borderCollapse: 'separate',
    borderSpacing: '0',
    tableLayout: 'fixed',
    fontFamily: tokens.font.family,
    fontSize: `${tokens.font.size.small}px`,
    lineHeight: '1.35',
    color: tokens.color.text,
  });

  table.appendChild(buildColGroup(opts.widths));
  table.appendChild(buildHeader(opts));
  table.appendChild(buildBody(opts));
  const footer = buildFooter(opts);
  if (footer) table.appendChild(footer);
  container.appendChild(table);
  opts.refreshEvidence = () => recordTableDom(opts, table);
  opts.refreshEvidence();
}

function recordTableDom(opts: BuildTableOptions, table: HTMLTableElement): void {
  if (!opts.evidence) return;
  const metrics = densityMetrics(opts.density);
  const host = opts.container.getBoundingClientRect();
  const origin = { x: host.left - opts.rect.x, y: host.top - opts.rect.y };
  const rowHeight = opts.visibleRange?.rowHeight ?? metrics.rowHeight;
  const headerHeight = normalizedHeaderRows(opts).length * metrics.headerHeight;
  const first = opts.visibleRange ? clampInt(opts.visibleRange.start, 0, opts.rowCount) : 0;
  const last = opts.visibleRange ? clampInt(opts.visibleRange.end, first, opts.rowCount) : opts.rowCount;
  recordTableDataEvidence(opts, first, last);
  const bodyRows = table.tBodies[0]?.rows;
  if (!bodyRows) return;
  let rowIndex = first;
  for (let i = 0; i < bodyRows.length; i++) {
    const tr = bodyRows[i];
    if (tr.getAttribute('aria-hidden') === 'true') continue;
    let x = opts.rect.x - opts.container.scrollLeft;
    for (let colIndex = 0; colIndex < tr.cells.length; colIndex++) {
      const td = tr.cells[colIndex];
      const actual = td.getBoundingClientRect();
      const width = opts.widths?.[colIndex] ?? 0;
      const measured = actual.width > 0 && actual.height > 0;
      if (!measured) opts.evidence.partial('geometry', 'text');
      const box = measured ? { x: actual.left - origin.x, y: actual.top - origin.y, width: actual.width, height: actual.height } :
        { x, y: opts.rect.y + headerHeight + rowIndex * rowHeight - opts.container.scrollTop, width, height: rowHeight };
      const color = td.style.color || opts.tokens.color.text;
      const background = td.style.backgroundColor || opts.tokens.color.background;
      const value = opts.getCell(rowIndex, colIndex);
      if (opts.dataRepresentation !== 'aggregate' ||
        (colIndex >= (opts.rowHeaderSpan ?? 0) && value.raw != null && Number.isFinite(value.raw))) {
        opts.evidence.mark('cell', box.x, box.y, box.width, box.height, color, 1, opts.rect, 1, background);
      }
      if (measured) recordDomLabels(opts.labels, td, origin, background, 'data-label', undefined, opts.rect);
      x += width;
    }
    rowIndex++;
  }
  for (const th of Array.from(table.querySelectorAll('th'))) {
    if (!recordDomLabels(opts.labels, th, origin, opts.tokens.color.surface, 'axis-label', '/columns', opts.rect)) opts.evidence.partial('text');
  }
}

function recordTableDataEvidence(opts: BuildTableOptions, first: number, last: number): void {
  if (!opts.evidence) return;
  if (opts.dataRepresentation === 'rows') {
    opts.evidence.data(opts.columns.length ? last - first : 0, 'rows', 0,
      opts.columns.length ? opts.rowCount - (last - first) : 0);
  } else if (opts.visibleRange && opts.dataRepresentation === 'aggregate') {
    const deferred = opts.columns.length ? Math.max(0, opts.rowCount - (last - first)) : 0;
    opts.evidence.data(opts.sourceRepresentedRows ?? Math.max(0, opts.evidence.snapshot().data.inputRows - deferred), 'aggregate', 0, deferred);
  }
}
function scrollbarWidth(): number {
  if (cachedScrollbarWidth != null) return cachedScrollbarWidth;
  if (typeof document === 'undefined' || !document.body) return 0;
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll;visibility:hidden';
  document.body.appendChild(probe);
  cachedScrollbarWidth = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return cachedScrollbarWidth;
}

/** Predicted total content height, used to decide whether the body will scroll. */
function contentHeight(opts: BuildTableOptions): number {
  const headerRows = opts.headerRows?.length ?? 1;
  const metrics = densityMetrics(opts.density);
  const rowHeight = opts.visibleRange?.rowHeight ?? metrics.rowHeight;
  return headerRows * metrics.headerHeight + opts.rowCount * rowHeight + (opts.footerRow ? metrics.rowHeight : 0);
}

function willScrollVertically(opts: BuildTableOptions): boolean {
  return contentHeight(opts) > opts.rect.height + 1;
}

function sumWidths(widths: readonly number[]): number {
  return widths.reduce((sum, w) => sum + w, 0);
}

function buildColGroup(widths: readonly number[]): HTMLTableColElement {
  const colgroup = document.createElement('colgroup');
  for (const width of widths) {
    const col = document.createElement('col');
    col.style.width = `${width}px`;
    colgroup.appendChild(col);
  }
  return colgroup;
}

function buildHeader(opts: BuildTableOptions): HTMLTableSectionElement {
  const thead = document.createElement('thead');
  if (opts.headerRows) {
    opts.headerRows.forEach((row, rowIndex) => {
      const tr = document.createElement('tr');
      for (const cell of row) {
        const th = makeHeaderCell(opts, cell.title, cell.colIndex, cell.align, rowIndex);
        if (cell.colSpan && cell.colSpan > 1) th.colSpan = cell.colSpan;
        if (cell.rowSpan && cell.rowSpan > 1) th.rowSpan = cell.rowSpan;
        tr.appendChild(th);
      }
      thead.appendChild(tr);
    });
    return thead;
  }

  const tr = document.createElement('tr');
  opts.columns.forEach((column, colIndex) => {
    tr.appendChild(makeHeaderCell(opts, column.title, colIndex, column.align));
  });
  thead.appendChild(tr);
  return thead;
}

function makeHeaderCell(
  opts: BuildTableOptions,
  title: string,
  colIndex: number | undefined,
  align: 'left' | 'center' | 'right' | undefined,
  rowIndex = 0,
): HTMLTableCellElement {
  const th = document.createElement('th');
  const metrics = densityMetrics(opts.density);
  th.scope = 'col';
  th.textContent = title;
  const isSorted = colIndex != null && opts.sortState?.col === colIndex;
  if (isSorted) th.setAttribute('aria-sort', opts.sortState?.dir === 'desc' ? 'descending' : 'ascending');
  setCellBaseStyles(th, opts.tokens, align ?? 'left', opts.stickyHeader !== false, metrics.padding, gridBorderColor(opts));
  setStyles(th, {
    top: `${rowIndex * metrics.headerHeight}px`,
    zIndex: '4',
    background: opts.tokens.color.surface,
    color: opts.tokens.color.text,
    fontWeight: String(opts.tokens.font.weight.bold),
    borderBottom: `1px solid ${gridBorderColor(opts)}`,
    userSelect: 'none',
    height: `${metrics.headerHeight}px`,
  });

  if (colIndex != null && opts.onSort && opts.columns[colIndex]?.sortable !== false) {
    th.textContent = '';
    const button = document.createElement('button');
    button.type = 'button';
    button.addEventListener('click', () => opts.onSort?.(colIndex));
    setStyles(button, {
      all: 'unset',
      boxSizing: 'border-box',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: align === 'right' ? 'flex-end' : align === 'center' ? 'center' : 'flex-start',
      gap: '5px',
      width: '100%',
      cursor: 'pointer',
      color: 'inherit',
      font: 'inherit',
    });
    const label = document.createElement('span');
    label.textContent = title;
    label.style.overflow = 'hidden';
    label.style.textOverflow = 'ellipsis';
    const glyph = document.createElement('span');
    glyph.textContent = isSorted ? (opts.sortState?.dir === 'desc' ? '↓' : '↑') : '';
    glyph.setAttribute('aria-hidden', 'true');
    glyph.style.color = opts.tokens.color.textMuted;
    button.append(label, glyph);
    th.appendChild(button);
  }

  applyStickyColumn(th, opts, colIndex, true);
  return th;
}

function buildBody(opts: BuildTableOptions): HTMLTableSectionElement {
  const tbody = document.createElement('tbody');
  const range = opts.visibleRange;
  const start = range ? clampInt(range.start, 0, opts.rowCount) : 0;
  const end = range ? clampInt(range.end, start, opts.rowCount) : opts.rowCount;
  if (range && start > 0) tbody.appendChild(makeSpacerRow(opts, start * range.rowHeight));
  for (let rowIndex = start; rowIndex < end; rowIndex += 1) {
    tbody.appendChild(makeBodyRow(opts, rowIndex, range?.rowHeight));
  }
  if (range && end < opts.rowCount) {
    tbody.appendChild(makeSpacerRow(opts, (opts.rowCount - end) * range.rowHeight));
  }
  return tbody;
}

function makeBodyRow(opts: BuildTableOptions, rowIndex: number, rowHeight?: number): HTMLTableRowElement {
  const tr = document.createElement('tr');
  const cls = opts.rowClass?.(rowIndex) ?? 'normal';
  const metrics = densityMetrics(opts.density);
  if (rowHeight) tr.style.height = `${rowHeight}px`;
  opts.columns.forEach((column, colIndex) => {
    const td = document.createElement('td');
    const cell = opts.getCell(rowIndex, colIndex);
    const rowBg = rowBackground(opts, rowIndex, cls);
    setCellBaseStyles(td, opts.tokens, column.align, false, metrics.padding, gridBorderColor(opts));
    setStyles(td, {
      position: colIndex < (opts.rowHeaderSpan ?? 0) ? 'sticky' : 'relative',
      background: rowBg,
      fontWeight: cls === 'normal' ? String(opts.tokens.font.weight.normal) : String(opts.tokens.font.weight.bold),
      color: opts.tokens.color.text,
      borderBottom: `1px solid ${gridBorderColor(opts)}`,
      height: rowHeight ? `${rowHeight}px` : `${metrics.rowHeight}px`,
      whiteSpace: column.wrap === true ? 'normal' : 'nowrap',
    });
    const indent = opts.cellIndent?.(rowIndex, colIndex) ?? 0;
    if (indent > 0) td.style.paddingLeft = `${metrics.paddingX + indent}px`;
    applyConditionalFormatting(td, opts, column, colIndex, cell, rowBg, rowIndex);
    if (td.childNodes.length === 0) {
      td.textContent = formatDisplayValue(cell.value, column);
      applyNegativeStyle(td, cell.value, column);
    }
    applyStickyColumn(td, opts, colIndex, false);
    tr.appendChild(td);
  });
  return tr;
}

function buildFooter(opts: BuildTableOptions): HTMLTableSectionElement | null {
  if (!opts.footerRow) return null;
  const tfoot = document.createElement('tfoot');
  const tr = document.createElement('tr');
  const metrics = densityMetrics(opts.density);
  opts.columns.forEach((column, colIndex) => {
    const td = document.createElement('td');
    const cell = opts.footerRow?.cells[colIndex] ?? { value: null, raw: null };
    setCellBaseStyles(td, opts.tokens, column.align, false, metrics.padding, gridBorderColor(opts));
    setStyles(td, {
      position: colIndex < (opts.rowHeaderSpan ?? 0) ? 'sticky' : 'sticky',
      bottom: '0',
      zIndex: colIndex < (opts.rowHeaderSpan ?? 0) ? '5' : '4',
      background: opts.tokens.color.surface,
      color: opts.tokens.color.text,
      fontWeight: String(opts.tokens.font.weight.bold),
      borderTop: `1px solid ${gridBorderColor(opts)}`,
      borderBottom: `1px solid ${gridBorderColor(opts)}`,
      height: `${metrics.rowHeight}px`,
      whiteSpace: column.wrap === true ? 'normal' : 'nowrap',
    });
    td.textContent = cell.label ? String(cell.value ?? '') : formatDisplayValue(cell.value, column);
    applyNegativeStyle(td, cell.value, column);
    applyStickyColumn(td, opts, colIndex, false);
    tr.appendChild(td);
  });
  tfoot.appendChild(tr);
  return tfoot;
}

function makeSpacerRow(opts: BuildTableOptions, height: number): HTMLTableRowElement {
  const tr = document.createElement('tr');
  tr.setAttribute('aria-hidden', 'true');
  const td = document.createElement('td');
  td.colSpan = Math.max(1, opts.columns.length);
  setStyles(td, {
    height: `${Math.max(0, height)}px`,
    padding: '0',
    border: '0',
    background: opts.tokens.color.background,
  });
  tr.appendChild(td);
  return tr;
}
function applyStickyColumn(
  cell: HTMLTableCellElement,
  opts: BuildTableOptions,
  colIndex: number | undefined,
  isHeader: boolean,
): void {
  if (colIndex == null || colIndex >= (opts.rowHeaderSpan ?? 0)) return;
  cell.style.position = 'sticky';
  cell.style.left = `${leftOffset(opts, colIndex)}px`;
  cell.style.zIndex = isHeader ? '6' : '3';
}
