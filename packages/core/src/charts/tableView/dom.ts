import { recordDomLabels } from '../../render/labelLedger';
import type { Surface, SurfaceControl } from '../../render/surface';
import { measureText } from '../../render/text';
import {
  BAR_LANE_ALPHA,
  BAR_OVERLAY_ALPHA,
  barFill,
  barTrack,
  buildColumnFormatter,
  negativeTextColor,
  type CellPaint,
  type ColumnFormatter,
} from './conditional';
import { buildSketchDataBar } from './sketchBar';
import { createSketchGridCanvas, paintSketchGridOverlay } from './sketch';
import { autoFitWidth, columnOffsets, layoutColumns, type ColumnLayout } from './layout';
import { fontFor, resolveTableStyle, rowBackground, tableStylesheet, type TableStyle } from './style';
import { sparklinePath } from './sparkline';
import {
  SKETCH_BORDER_RADIUS,
  cellText,
  clampInt,
  columnId,
  defaultRowInfo,
  normalizedHeaderRows,
  setStyles,
  sumWidths,
  type RowKind,
  type TableViewInput,
  type ViewCell,
  type ViewColumn,
  type ViewRowInfo,
} from './types';
import { inLocale, word } from '../../format';

export interface DomTableOptions extends TableViewInput {
  /** The overlay layer that hosts the scroll container. */
  container: HTMLElement;
  stickyHeader?: boolean;
  onSort?(colIndex: number): void;
  onToggle?(rowIndex: number): void;
  /** Makes rows selectable, by click or keyboard (which always reports column 0). */
  onRowClick?(rowIndex: number, colIndex: number): void;
  /** Rows the table measures for column widths (all hierarchy rows of a matrix). */
  measure?(): Pick<TableViewInput, 'rowCount' | 'getCell' | 'rowInfo'>;
  /** A row's identity, for keeping the focus on it when rows are inserted or reordered. */
  rowKey?(rowIndex: number): string | undefined;
}

export interface DomTableView extends SurfaceControl {
  readonly host: HTMLDivElement;
  readonly widths: number[];
  /**
   * Rebind header, rows and footer to new input, keeping the scroll position and focus.
   * Column widths only change with the columns, the space or the text metrics.
   */
  update(next: DomTableOptions): void;
  /** Scroll there from the next update on. */
  scrollTo(top: number, left: number): void;
  /** Re-measure the live DOM into the evidence/label ledgers (render report). */
  recordEvidence(): void;
}

/** Tables with at most this many rows and body cells render every row (no windowing). */
export const RENDER_ALL_CELLS = 2400;
export const RENDER_ALL_ROWS = 250;
const BUFFER_ROWS = 6;
const DEFAULT_FORMAT_KINDS: readonly RowKind[] = ['leaf'];
/** Narrowest a column can be dragged, in px. */
const MIN_COLUMN_WIDTH = 40;
/** How far an arrow key moves a column edge, in px. */
const RESIZE_STEP = 10;

let scopeSeq = 0;
let cachedScrollbarWidth: number | null = null;

interface CellSlot {
  el: HTMLTableCellElement;
  kind: 'text' | 'bar' | 'icon' | 'spark' | 'rh';
  val?: HTMLSpanElement;
  bar?: HTMLElement;
  zero?: HTMLDivElement;
  icon?: HTMLSpanElement;
  toggle?: HTMLButtonElement;
  pad?: HTMLSpanElement;
  styled: boolean;
  titled: boolean;
}

interface RowSlot {
  tr: HTMLTableRowElement;
  cells: CellSlot[];
  row: number;
}

/**
 * Show `opts` in the table kept on this surface, mounting it on the first draw.
 * `rewind` returns to the first row, for when the table is about something else now.
 */
export function showTable(surface: Surface, type: string, opts: DomTableOptions, rewind = false): DomTableView {
  const kept = surface.control?.type === type ? surface.control as DomTableView : null;
  if (!kept) return surface.control = new TableDom(type, opts);
  if (rewind) kept.scrollTo(0, 0);
  kept.update(opts);
  // Titles are redrawn every frame; put them back in front of the table for reading order.
  while (kept.host.nextSibling) opts.container.insertBefore(kept.host.nextSibling, kept.host);
  return kept;
}

/** The focused control of a table, in terms that survive its rows being rebuilt. */
type FocusTarget =
  | { part: 'header'; column: string; control: string }
  | { part: 'row' | 'toggle'; row: number; key?: string };

class TableDom implements DomTableView {
  readonly host: HTMLDivElement;
  widths: number[] = [];
  private opts: DomTableOptions;
  private readonly scope = `gtv-${++scopeSeq}`;
  private style!: TableStyle;
  private formatters: Array<ColumnFormatter | null> = [];
  private layout?: ColumnLayout;
  /** Width of a sample string at the last layout: it moves when a web font arrives. */
  private textProbe = 0;
  private offsets: number[] = [];
  private baseClass: string[] = [];
  private readonly sheet = document.createElement('style');
  private readonly table = document.createElement('table');
  private readonly colgroup = document.createElement('colgroup');
  private readonly tbody = document.createElement('tbody');
  private readonly topSpacer = spacerRow();
  private readonly bottomSpacer = spacerRow();
  private pool: RowSlot[] = [];
  /** Which cells are row headers; rows can only be reused while this stays the same. */
  private rowShape = '';
  /** The row that Tab enters and arrow keys move from. */
  private activeRow = 0;
  /** Widths the user dragged, with the declared width each one overrides. */
  private readonly userWidths = new Map<string, { width: number; declared?: number }>();
  private endResize: (() => void) | null = null;
  /** Where the user scrolled to, from scroll events: reading it off the element would force a layout. */
  private scroll = { top: 0, left: 0 };
  private start = 0;
  private end = 0;
  private windowed = false;
  private frame = 0;
  private headerRowCount = 1;
  private hierarchy = false;
  private bodyFont = '';
  private boldFont = '';
  private readonly textWidths = new Map<string, number>();
  private sketchCanvas: ReturnType<typeof createSketchGridCanvas> | null = null;
  /** Runs what an event sets off in the locale the table was last drawn in. */
  private inChart = inLocale((work: () => void) => work());

  constructor(readonly type: string, opts: DomTableOptions) {
    this.opts = opts;
    this.host = document.createElement('div');
    this.host.className = `graphein-table ${this.scope}`;
    this.table.append(this.colgroup, this.tbody);
    this.host.append(this.sheet, this.table);
    opts.container.appendChild(this.host);
    this.host.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.tbody.addEventListener('click', (event) => this.inChart(() => this.onBodyClick(event)));
    this.tbody.addEventListener('keydown', (event) => this.inChart(() => this.onBodyKey(event)));
    this.tbody.addEventListener('focusin', (event) => this.setActiveRow(rowOf(event.target)));
    this.build(true);
  }

  update(next: DomTableOptions): void {
    const previous = this.opts;
    const focus = this.focusTarget();
    this.opts = next;
    this.inChart = inLocale((work) => work());
    this.build(next.columns !== previous.columns || next.tokens !== previous.tokens || next.density !== previous.density ||
      next.rect.width !== previous.rect.width || next.rect.height !== previous.rect.height);
    if (focus) this.restoreFocus(focus);
  }

  scrollTo(top: number, left: number): void {
    this.host.scrollTop = top;
    this.host.scrollLeft = left;
    this.scroll = { top, left };
  }

  dispose(): void {
    this.endResize?.();
    if (this.frame > 0) (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout)(this.frame);
    this.sketchCanvas?.canvas.remove();
  }

  /** `stale` says the columns or the space changed, so widths have to be laid out again. */
  private build(stale: boolean): void {
    const o = this.opts;
    this.style = resolveTableStyle(o.tokens, o.density, o.gridlines);
    this.bodyFont = fontFor(this.style, this.style.weight.normal);
    this.boldFont = fontFor(this.style, this.style.weight.bold);
    const probe = measureText('Total 0123456789', this.boldFont).width;
    const relayout = stale || probe !== this.textProbe;
    this.textProbe = probe;
    this.formatters = o.formatters ?? o.columns.map((column, i) =>
      buildColumnFormatter(column.conditionalFormat, o.conditionalDomains?.[i] ?? null, o.tokens, this.style.color.background));
    const headerRows = normalizedHeaderRows(o);
    this.headerRowCount = headerRows.length;
    if (relayout) this.layOutColumns();
    else o.widths = this.widths;
    this.windowed = o.rowCount > RENDER_ALL_ROWS || o.rowCount * Math.max(1, o.columns.length) > RENDER_ALL_CELLS;
    this.baseClass = o.columns.map((column, i) => columnClass(column, i, this.frozenCount(), this.windowed));

    setStyles(this.host, {
      position: 'absolute',
      left: `${o.rect.x}px`,
      top: `${o.rect.y}px`,
      width: `${Math.max(0, o.rect.width)}px`,
      maxWidth: `calc(100% - ${o.rect.x}px)`,
      maxHeight: `${Math.max(0, o.rect.height)}px`,
      overflow: 'auto',
      pointerEvents: 'auto',
      boxSizing: 'border-box',
      border: `1px solid ${o.sketch ? 'transparent' : o.tokens.color.border}`,
      borderRadius: o.sketch ? SKETCH_BORDER_RADIUS : `${this.style.radius}px`,
      background: this.style.color.background,
      overscrollBehavior: 'contain',
    });

    this.applyWidths();
    this.table.setAttribute('role', o.onRowClick ? 'grid' : 'table');
    if (this.windowed) this.table.setAttribute('aria-rowcount', String(headerRows.length + o.rowCount + (o.footerRow ? 1 : 0)));
    else this.table.removeAttribute('aria-rowcount');
    this.host.classList.toggle('gtv-pick', Boolean(o.onRowClick));
    const rowShape = o.columns.map((column) => (column.rowHeader ? 'h' : 'd')).join('');
    if (rowShape !== this.rowShape) {
      this.rowShape = rowShape;
      this.pool = [];
      this.tbody.replaceChildren();
      for (const spacer of [this.topSpacer, this.bottomSpacer]) spacer.cells[0].colSpan = Math.max(1, rowShape.length);
    }
    this.table.tHead?.remove();
    this.table.insertBefore(this.buildHeader(headerRows), this.tbody);
    this.table.tFoot?.remove();
    const footer = this.buildFooter(headerRows.length);
    if (footer) this.table.appendChild(footer);
    this.activeRow = Math.max(0, Math.min(this.activeRow, o.rowCount - 1));
    this.renderWindow(true);
    this.mountSketch(Math.min(o.rect.height, this.contentHeight()));
  }

  private frozenCount(): number {
    return Math.min(this.opts.frozenColumns ?? 0, this.opts.columns.length);
  }

  private contentHeight(): number {
    const { rowCount, footerRow } = this.opts;
    const m = this.style.metrics;
    return this.headerRowCount * m.headerHeight + rowCount * m.rowHeight + (footerRow ? m.rowHeight : 0) + 2;
  }

  /** What column widths are measured from; widths the user dragged count as declared. */
  private measureInput(): TableViewInput {
    const o = this.opts;
    const columns = o.columns.map((column, i) => {
      const dragged = this.userWidths.get(columnId(column, i));
      return dragged && dragged.declared === column.width ? { ...column, width: dragged.width } : column;
    });
    return { ...o, ...o.measure?.(), columns };
  }

  private layOutColumns(): void {
    const input = this.measureInput();
    const scrollsY = this.contentHeight() > this.opts.rect.height + 1;
    const available = Math.max(0, this.opts.rect.width - 2 - (scrollsY ? scrollbarWidth() : 0));
    this.layout = layoutColumns(input, this.style, this.formatters, available, 'scroll');
    this.hierarchy = hasHierarchy(input);
    this.textWidths.clear();
    this.setWidths(this.layout.widths);
  }

  private setWidths(widths: number[]): void {
    this.widths = widths;
    this.opts.widths = widths;
    this.offsets = columnOffsets(widths);
  }

  private applyWidths(): void {
    const css = tableStylesheet(this.style, {
      scope: this.scope,
      stickyHeader: this.opts.stickyHeader !== false,
      frozenOffsets: this.offsets.slice(0, this.frozenCount()),
      sketch: Boolean(this.opts.sketch),
    });
    if (this.sheet.textContent !== css) this.sheet.textContent = css;
    this.table.style.width = `${sumWidths(this.widths)}px`;
    this.colgroup.replaceChildren(...this.widths.map((width) => {
      const col = document.createElement('col');
      col.style.width = `${width}px`;
      return col;
    }));
  }

  private buildHeader(headerRows: ReturnType<typeof normalizedHeaderRows>): HTMLTableSectionElement {
    const o = this.opts;
    const m = this.style.metrics;
    const frozen = this.frozenCount();
    const thead = document.createElement('thead');
    headerRows.forEach((row, rowIndex) => {
      const tr = document.createElement('tr');
      let cursor = 0;
      for (const cell of row) {
        const start = cell.colIndex ?? cursor;
        const span = Math.max(1, cell.colSpan ?? 1);
        cursor = start + span;
        const th = document.createElement('th');
        th.scope = span > 1 ? 'colgroup' : 'col';
        if (span > 1) th.colSpan = span;
        if ((cell.rowSpan ?? 1) > 1) th.rowSpan = cell.rowSpan!;
        const classes: string[] = [];
        const align = cell.align ?? 'left';
        if (align !== 'left') classes.push(align === 'right' ? 'a-r' : 'a-c');
        if (cell.colIndex == null && span > 1) classes.push('gtv-hg');
        if (start + span <= frozen) classes.push('fz', `fz${start}`);
        if (start > 0 && o.columns[start]?.groupStart) classes.push('gs');
        th.style.top = o.stickyHeader === false ? '' : `${rowIndex * m.headerHeight}px`;
        if ((cell.rowSpan ?? 1) > 1) th.style.height = `${(cell.rowSpan ?? 1) * m.headerHeight}px`;
        th.title = cell.title;
        const colIndex = cell.colIndex;
        const sorted = colIndex != null && o.sortState?.col === colIndex;
        if (sorted) {
          classes.push('sorted');
          th.setAttribute('aria-sort', o.sortState?.dir === 'desc' ? 'descending' : 'ascending');
        }
        th.className = classes.join(' ');
        if (colIndex != null && o.onSort && o.columns[colIndex]?.sortable !== false) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'gtv-sort';
          button.addEventListener('click', () => this.inChart(() => o.onSort?.(colIndex)));
          const label = document.createElement('span');
          label.className = 'gtv-lbl';
          label.textContent = cell.title;
          const glyph = document.createElement('span');
          glyph.className = 'gtv-glyph';
          glyph.setAttribute('aria-hidden', 'true');
          glyph.textContent = sorted ? (o.sortState?.dir === 'desc' ? '↓' : '↑') : '';
          button.append(label, glyph);
          th.appendChild(button);
        } else {
          th.textContent = cell.title;
        }
        if (colIndex != null && span === 1) {
          th.dataset.col = String(colIndex);
          // Keeps the handle's own label out of the column's name.
          th.setAttribute('aria-label', cell.title);
          th.appendChild(this.resizeHandle(colIndex, cell.title));
        }
        tr.appendChild(th);
      }
      thead.appendChild(tr);
    });
    return thead;
  }

  private buildFooter(headerRowCount: number): HTMLTableSectionElement | null {
    const o = this.opts;
    if (!o.footerRow) return null;
    const tfoot = document.createElement('tfoot');
    const tr = document.createElement('tr');
    if (this.windowed) tr.setAttribute('aria-rowindex', String(headerRowCount + o.rowCount + 1));
    const kind: RowKind = o.footerRow.kind === 'grandtotal' ? 'grandtotal' : 'subtotal';
    o.columns.forEach((column, col) => {
      const el = document.createElement(column.rowHeader ? 'th' : 'td');
      if (column.rowHeader) (el as HTMLTableCellElement).scope = 'row';
      const slot: CellSlot = { el, kind: 'text', styled: false, titled: false };
      const cell = o.footerRow?.cells[col] ?? { value: null, raw: null };
      this.bindCell(slot, -1, col, { kind, depth: 0 }, cell);
      tr.appendChild(el);
    });
    tfoot.appendChild(tr);
    return tfoot;
  }

  /** The draggable, focusable right edge of a column header. */
  private resizeHandle(col: number, title: string): HTMLElement {
    const handle = document.createElement('div');
    handle.className = 'gtv-rz';
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', word('Resize {name}', { name: title }));
    handle.setAttribute('aria-valuemin', String(MIN_COLUMN_WIDTH));
    handle.setAttribute('aria-valuenow', String(this.widths[col]));
    handle.addEventListener('pointerdown', (event) => this.dragColumn(col, event));
    handle.addEventListener('dblclick', () => this.fitColumn(col));
    handle.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' ? RESIZE_STEP : event.key === 'ArrowLeft' ? -RESIZE_STEP : 0;
      if (step) this.resizeColumn(col, this.widths[col] + step);
      else if (event.key === 'Enter') this.fitColumn(col);
      else return;
      event.preventDefault();
    });
    return handle;
  }

  private dragColumn(col: number, start: PointerEvent): void {
    if (start.button !== 0) return;
    start.preventDefault();
    this.endResize?.();
    const id = columnId(this.opts.columns[col], col);
    const width = this.widths[col];
    this.host.classList.add('gtv-sizing');
    const move = (event: PointerEvent): void => {
      // A redraw during the drag may have moved the column.
      const current = this.opts.columns.findIndex((column, i) => columnId(column, i) === id);
      if (current >= 0) this.resizeColumn(current, width + event.clientX - start.clientX);
    };
    const end = (): void => {
      this.endResize = null;
      this.host.classList.remove('gtv-sizing');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    this.endResize = end;
    // Listen on the window: a redraw replaces the header the drag started on.
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  private fitColumn(col: number): void {
    this.inChart(() => this.resizeColumn(col, autoFitWidth(this.measureInput(), this.style, this.formatters, col)));
  }

  private resizeColumn(col: number, width: number): void {
    const widths = this.widths.slice();
    widths[col] = Math.max(MIN_COLUMN_WIDTH, Math.round(width));
    // Every column keeps the width it has on screen from now on; only the dragged edge moves.
    this.opts.columns.forEach((column, i) => this.userWidths.set(columnId(column, i), { width: widths[i], declared: column.width }));
    this.setWidths(widths);
    this.applyWidths();
    this.table.tHead?.querySelector(`th[data-col="${col}"] .gtv-rz`)?.setAttribute('aria-valuenow', String(widths[col]));
    // Data bars and hover titles depend on the width.
    this.inChart(() => this.renderWindow(true));
    this.paintSketch();
  }

  private onScroll(): void {
    this.scroll = { top: this.host.scrollTop, left: this.host.scrollLeft };
    if (this.frame !== 0) return;
    let ran = false;
    const run = () => {
      ran = true;
      this.frame = 0;
      this.inChart(() => this.renderWindow(false));
      this.paintSketch();
    };
    const id = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(run)
      : (setTimeout(run, 16) as unknown as number);
    if (!ran) this.frame = id || -1;
  }

  private visibleRange(): [number, number] {
    const o = this.opts;
    if (!this.windowed) return [0, o.rowCount];
    const m = this.style.metrics;
    const header = this.headerRowCount * m.headerHeight;
    // The frame height bounds the viewport; reading the host's own height here would
    // force a layout mid-rebuild.
    const viewport = o.rect.height;
    // There may be fewer rows than when the user scrolled; the browser only clamps later.
    const reachable = Math.max(0, Math.min(this.scroll.top, this.contentHeight() - viewport));
    const top = Math.max(0, reachable - header);
    const start = Math.max(0, Math.floor(top / m.rowHeight) - BUFFER_ROWS);
    const end = Math.min(o.rowCount, Math.ceil((top + viewport) / m.rowHeight) + BUFFER_ROWS);
    return [start, Math.max(start, end)];
  }

  /** Mount the rows around the viewport, reusing those already there (`force` rebinds them too). */
  private renderWindow(force: boolean): void {
    const [start, end] = this.visibleRange();
    if (!force && start === this.start && end === this.end) return;
    this.start = start;
    this.end = end;
    const kept = new Map<number, RowSlot>();
    const free: RowSlot[] = [];
    for (const slot of this.pool) {
      if (slot.row >= start && slot.row < end) kept.set(slot.row, slot);
      else {
        slot.tr.remove();
        free.push(slot);
      }
    }
    const rh = this.style.metrics.rowHeight;
    const info = this.opts.rowInfo ?? defaultRowInfo;
    this.setSpacer(this.topSpacer, start * rh, true);
    this.setSpacer(this.bottomSpacer, (this.opts.rowCount - end) * rh, false);
    this.pool = [];
    // Rows still in view stay where they are in the DOM: moving one would drop its focus.
    let next: ChildNode | null = this.topSpacer.parentNode ? this.topSpacer.nextSibling : this.tbody.firstChild;
    for (let row = start; row < end; row++) {
      const reused = kept.get(row);
      const slot = reused ?? free.pop() ?? this.createRow();
      if (slot.tr === next) next = next.nextSibling;
      else this.tbody.insertBefore(slot.tr, next);
      if (force || !reused) this.bindRow(slot, row, info(row));
      this.pool.push(slot);
    }
    this.syncTabStop();
  }

  /** Selectable rows are one Tab stop: the active row, or the nearest one mounted. */
  private syncTabStop(): void {
    if (!this.opts.onRowClick) return;
    const stop = Math.max(this.start, Math.min(this.activeRow, this.end - 1));
    for (const { tr, row } of this.pool) tr.tabIndex = row === stop ? 0 : -1;
  }

  private setActiveRow(row: number): void {
    if (row < 0 || row === this.activeRow) return;
    this.activeRow = row;
    this.syncTabStop();
  }

  /** Move the focus to a row, first scrolling it clear of the sticky header and footer. */
  private focusRow(row: number): void {
    const o = this.opts;
    const m = this.style.metrics;
    this.activeRow = Math.max(0, Math.min(row, o.rowCount - 1));
    const top = this.activeRow * m.rowHeight;
    const viewport = this.host.clientHeight - this.headerRowCount * m.headerHeight - (o.footerRow ? m.rowHeight : 0);
    const { scrollTop, scrollLeft } = this.host;
    if (top < scrollTop) this.scrollTo(top, scrollLeft);
    else if (viewport > 0 && top + m.rowHeight > scrollTop + viewport) this.scrollTo(top + m.rowHeight - viewport, scrollLeft);
    this.renderWindow(false);
    this.syncTabStop();
    this.pool.find((slot) => slot.row === this.activeRow)?.tr.focus({ preventScroll: true });
  }

  private focusTarget(): FocusTarget | null {
    const active = document.activeElement;
    if (!active || !this.host.contains(active)) return null;
    const col = active.closest('th')?.dataset.col;
    if (col !== undefined) return { part: 'header', column: columnId(this.opts.columns[Number(col)], Number(col)), control: active.className };
    const row = rowOf(active);
    if (row < 0) return null;
    return { part: active.tagName === 'TR' ? 'row' : 'toggle', row, key: this.opts.rowKey?.(row) };
  }

  private restoreFocus(target: FocusTarget): void {
    let element: HTMLElement | null | undefined;
    if (target.part === 'header') {
      const col = this.opts.columns.findIndex((column, i) => columnId(column, i) === target.column);
      element = this.table.tHead?.querySelector<HTMLElement>(`th[data-col="${col}"] .${target.control}`);
    } else {
      const slot = this.pool.find(({ row }) => target.key !== undefined && this.opts.rowKey?.(row) === target.key)
        ?? this.pool.find(({ row }) => row === target.row);
      element = target.part === 'row' ? slot?.tr : slot?.cells.find((cell) => cell.toggle)?.toggle;
    }
    if (element !== document.activeElement) element?.focus({ preventScroll: true });
  }

  /** Spacer rows stand in for windowed-out rows and exist only while they have height. */
  private setSpacer(tr: HTMLTableRowElement, height: number, top: boolean): void {
    if (height <= 0) {
      tr.remove();
      return;
    }
    const td = tr.cells[0];
    const h = `${height}px`;
    if (td.style.height !== h) td.style.height = h;
    if (tr.parentNode !== this.tbody) {
      if (top) this.tbody.insertBefore(tr, this.tbody.firstChild);
      else this.tbody.appendChild(tr);
    }
  }

  private createRow(): RowSlot {
    const tr = document.createElement('tr');
    const cells = this.opts.columns.map((column): CellSlot => {
      const el = document.createElement(column.rowHeader ? 'th' : 'td');
      if (column.rowHeader) (el as HTMLTableCellElement).scope = 'row';
      tr.appendChild(el);
      return { el, kind: 'text', styled: false, titled: false };
    });
    return { tr, cells, row: -1 };
  }

  private bindRow(slot: RowSlot, row: number, info: ViewRowInfo): void {
    const o = this.opts;
    slot.row = row;
    const tr = slot.tr;
    let cls = 'gtv-r';
    if (info.kind === 'group') cls += ' k-group';
    else if (info.kind === 'subtotal') cls += ' k-sub';
    else if (info.kind === 'grandtotal') cls += ' k-grand';
    else if (o.striped && row % 2 === 1) cls += ' s';
    if (o.highlighted?.(row)) cls += ' hl';
    const selected = o.selected?.(row) ?? false;
    if (selected) cls += ' sel';
    if (tr.className !== cls) tr.className = cls;
    if (o.onRowClick) tr.setAttribute('aria-selected', String(selected));
    else {
      tr.removeAttribute('aria-selected');
      tr.removeAttribute('tabindex');
    }
    tr.dataset.row = String(row);
    if (this.windowed) tr.setAttribute('aria-rowindex', String(this.headerRowCount + row + 1));
    else tr.removeAttribute('aria-rowindex');
    for (let col = 0; col < slot.cells.length; col++) this.bindCell(slot.cells[col], row, col, info, o.getCell(row, col));
  }

  private bindCell(slot: CellSlot, row: number, col: number, info: ViewRowInfo, cell: ViewCell): void {
    const o = this.opts;
    const column = o.columns[col];
    const el = slot.el;
    const formatter = o.rowFormatters
      ? (row >= 0 ? o.rowFormatters(row)?.[col] ?? null : null)
      : (o.formatKinds ?? DEFAULT_FORMAT_KINDS).includes(info.kind) ? this.formatters[col] : null;
    const paint = formatter ? formatter(cell) : null;
    const text = paint?.showValue === false ? '' : cellText(cell, column);
    const picked = row >= 0 && (o.highlightedCell?.(row, col) ?? false);
    const className = picked ? `${this.baseClass[col]} hl` : this.baseClass[col];
    if (el.className !== className) el.className = className;
    if (picked && o.onRowClick) el.setAttribute('aria-selected', 'true');
    else el.removeAttribute('aria-selected');
    if (slot.styled) {
      el.style.cssText = '';
      slot.styled = false;
    }
    const color = paint?.color ?? negativeTextColor(cell.value, column, '', this.style.color.negative);
    if (paint?.background) this.setStyle(slot, 'background', paint.background);
    if (color) this.setStyle(slot, 'color', color);
    if (paint?.weight) this.setStyle(slot, 'fontWeight', String(paint.weight));
    if (column.rowHeader) this.bindRowHeader(slot, info, text, row);
    else if (column.sparkline && Array.isArray(cell.value)) this.bindSpark(slot, cell.value, column);
    else if (paint?.bar) this.bindBar(slot, paint, text, col, row);
    else if (paint?.icon) this.bindIcon(slot, paint, text);
    else {
      slot.kind = 'text';
      if (el.firstChild?.nodeType !== 3 || el.childNodes.length !== 1 || el.firstChild.nodeValue !== text) el.textContent = text;
    }
    this.syncTitle(slot, text, col, info.kind !== 'leaf' || Boolean(paint?.weight), info.depth);
  }

  private setStyle(slot: CellSlot, key: 'background' | 'color' | 'fontWeight' | 'paddingLeft', value: string): void {
    slot.el.style[key] = value;
    slot.styled = true;
  }

  private bindRowHeader(slot: CellSlot, info: ViewRowInfo, text: string, row: number): void {
    const m = this.style.metrics;
    if (slot.kind !== 'rh') {
      slot.el.replaceChildren();
      slot.toggle = document.createElement('button');
      slot.toggle.type = 'button';
      slot.toggle.className = 'gtv-tog';
      slot.toggle.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      slot.pad = document.createElement('span');
      slot.pad.className = 'gtv-pad';
      slot.val = document.createElement('span');
      slot.el.append(slot.toggle, slot.pad, slot.val);
      slot.kind = 'rh';
    }
    const indent = m.paddingX + info.depth * m.indent;
    if (indent !== m.paddingX) this.setStyle(slot, 'paddingLeft', `${indent}px`);
    const expandable = Boolean(info.expandable) && row >= 0 && Boolean(this.opts.onToggle);
    slot.toggle!.style.display = expandable ? '' : 'none';
    slot.pad!.style.display = expandable || !this.hierarchy ? 'none' : '';
    if (expandable) {
      slot.toggle!.setAttribute('aria-expanded', String(info.expanded !== false));
      slot.toggle!.setAttribute('aria-label', word(info.expanded !== false ? 'Collapse {name}' : 'Expand {name}', { name: text }));
    }
    if (slot.val!.textContent !== text) slot.val!.textContent = text;
  }


  private bindBar(slot: CellSlot, paint: CellPaint, text: string, col: number, row: number): void {
    const o = this.opts;
    const bar = paint.bar!;
    const column = o.columns[col];
    const track = barTrack(this.widths[col] ?? 0, this.style.metrics.paddingX, this.layout?.valueWidths[col] ?? 0, column.align, paint.showValue !== false);
    const left = track.left + bar.from * track.width;
    const width = Math.max(0, (bar.to - bar.from) * track.width);
    const fill = barFill(bar.color, track.overlay ? BAR_OVERLAY_ALPHA : BAR_LANE_ALPHA);
    if (slot.kind !== 'bar') {
      slot.el.replaceChildren();
      slot.bar = document.createElement('div');
      slot.zero = document.createElement('div');
      slot.zero.className = 'gtv-zero';
      slot.val = document.createElement('span');
      slot.val.className = 'gtv-val';
      slot.el.append(slot.bar, slot.zero, slot.val);
      slot.kind = 'bar';
    }
    if (o.sketch) {
      const seed = (o.sketch.seed ^ Math.imul(row + 2, 374761393) ^ Math.imul(col + 1, 668265263)) >>> 0;
      const m = this.style.metrics;
      const next = buildSketchDataBar(o.sketch, fill, left, width, m.barHeight, seed) ?? document.createElement('div');
      slot.bar!.replaceWith(next);
      slot.bar = next;
    } else {
      const s = slot.bar!.style;
      if (slot.bar!.className !== 'gtv-bar') slot.bar!.className = 'gtv-bar';
      s.left = `${left}px`;
      s.width = `${width}px`;
      s.background = fill;
    }
    slot.zero!.style.display = bar.zero === undefined ? 'none' : '';
    if (bar.zero !== undefined) slot.zero!.style.left = `${Math.round(track.left + bar.zero * track.width)}px`;
    if (slot.val!.textContent !== text) slot.val!.textContent = text;
  }

  private bindIcon(slot: CellSlot, paint: CellPaint, text: string): void {
    if (slot.kind !== 'icon') {
      slot.el.replaceChildren();
      const wrap = document.createElement('span');
      wrap.className = 'gtv-flex';
      slot.icon = document.createElement('span');
      slot.icon.className = 'gtv-icon';
      slot.icon.setAttribute('aria-hidden', 'true');
      slot.val = document.createElement('span');
      slot.val.className = 'gtv-val';
      wrap.append(slot.icon, slot.val);
      slot.el.appendChild(wrap);
      slot.kind = 'icon';
    }
    const wrap = slot.icon!.parentElement!;
    if (paint.iconPosition === 'right') {
      if (wrap.firstChild !== slot.val) wrap.insertBefore(slot.val!, slot.icon!);
    } else if (wrap.firstChild !== slot.icon) wrap.insertBefore(slot.icon!, slot.val!);
    slot.icon!.textContent = paint.icon ?? '';
    slot.icon!.style.color = paint.iconColor ?? '';
    if (slot.val!.textContent !== text) slot.val!.textContent = text;
  }

  private bindSpark(slot: CellSlot, values: unknown[], column: ViewColumn): void {
    const spark = column.sparkline!;
    if (slot.kind !== 'spark') {
      slot.el.replaceChildren();
      slot.el.innerHTML = '<svg class="gtv-spark" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true"><path vector-effect="non-scaling-stroke"/><path vector-effect="non-scaling-stroke"/></svg>';
      slot.kind = 'spark';
    }
    const color = spark.color ?? this.opts.tokens.color.accent;
    const shape = sparklinePath(values, spark, 100, 20);
    const [fillPath, linePath] = Array.from(slot.el.querySelectorAll('path'));
    fillPath.setAttribute('d', shape.area);
    fillPath.setAttribute('fill', spark.type === 'line' ? 'none' : barFill(color, spark.type === 'bar' ? 0.85 : 0.18));
    fillPath.setAttribute('stroke', 'none');
    linePath.setAttribute('d', shape.line);
    linePath.setAttribute('fill', 'none');
    linePath.setAttribute('stroke', spark.type === 'bar' ? 'none' : color);
    linePath.setAttribute('stroke-width', '1.5');
    linePath.setAttribute('stroke-linejoin', 'round');
    slot.el.setAttribute('aria-label', shape.summary);
  }

  /** Full text on hover for anything the column width cuts short. */
  private syncTitle(slot: CellSlot, text: string, col: number, strong: boolean, depth: number): void {
    const column = this.opts.columns[col];
    let clipped = false;
    if (text && !column.wrap) {
      const m = this.style.metrics;
      const font = strong ? this.boldFont : this.bodyFont;
      const key = `${strong ? 'b' : 'n'}${text}`;
      let w = this.textWidths.get(key);
      if (w === undefined) {
        w = measureText(text, font).width;
        if (this.textWidths.size < 8192) this.textWidths.set(key, w);
      }
      const budget = (this.widths[col] ?? 0) - m.paddingX * 2 - (column.rowHeader ? depth * m.indent + m.toggle + 4 : 0);
      clipped = w > budget + 0.5;
    }
    if (clipped) {
      if (slot.el.title !== text) slot.el.title = text;
      slot.titled = true;
    } else if (slot.titled) {
      slot.el.removeAttribute('title');
      slot.titled = false;
    }
  }

  private onBodyClick(event: MouseEvent): void {
    const target = event.target as Element | null;
    const row = rowOf(target);
    if (row < 0) return;
    if (target?.closest('.gtv-tog')) {
      this.opts.onToggle?.(row);
      return;
    }
    const cell = target?.closest<HTMLTableCellElement>('td,th');
    if (!cell || !this.opts.onRowClick) return;
    // Releasing the mouse after dragging over text to copy it isn't a pick.
    const text = document.getSelection();
    if (text && !text.isCollapsed && this.host.contains(text.anchorNode)) return;
    this.setActiveRow(row);
    this.opts.onRowClick(row, cell.cellIndex);
  }

  /** On a selectable row, arrows move between rows and Enter or Space picks like a click. */
  private onBodyKey(event: KeyboardEvent): void {
    const { onRowClick, rowCount, rect } = this.opts;
    if ((event.target as HTMLElement | null)?.tagName !== 'TR' || !onRowClick) return;
    const row = rowOf(event.target);
    if (row < 0) return;
    const page = Math.max(1, Math.floor(rect.height / this.style.metrics.rowHeight) - this.headerRowCount - 1);
    const moves: Record<string, number | undefined> = {
      ArrowDown: row + 1, ArrowUp: row - 1, PageDown: row + page, PageUp: row - page, Home: 0, End: rowCount - 1,
    };
    const move = moves[event.key];
    if (move !== undefined) this.focusRow(move);
    else if (event.key === 'Enter' || event.key === ' ') onRowClick(row, 0);
    else return;
    event.preventDefault();
  }

  private mountSketch(height: number): void {
    const o = this.opts;
    this.sketchCanvas?.canvas.remove();
    this.sketchCanvas = null;
    if (!o.sketch) return;
    const overlay = createSketchGridCanvas({ ...o.rect, height });
    o.container.appendChild(overlay.canvas);
    this.sketchCanvas = overlay;
    this.paintSketch();
  }

  private paintSketch(): void {
    const o = this.opts;
    const canvas = this.sketchCanvas;
    if (!o.sketch || !canvas?.ctx) return;
    const height = parseFloat(canvas.canvas.style.height) || o.rect.height;
    paintSketchGridOverlay(canvas.ctx, {
      sketch: o.sketch,
      tokens: o.tokens,
      rect: { ...o.rect, height },
      dpr: canvas.dpr,
      columns: o.columns,
      widths: this.widths,
      rowCount: o.rowCount,
      headerRowCount: this.headerRowCount,
      hasFooter: Boolean(o.footerRow),
      rowHeaderSpan: o.frozenColumns ?? 0,
      metrics: this.style.metrics,
      scrollLeft: this.scroll.left,
      scrollTop: this.scroll.top,
    });
  }

  recordEvidence(): void {
    const o = this.opts;
    const evidence = o.evidence;
    if (!evidence) return;
    const m = this.style.metrics;
    const first = clampInt(this.start, 0, o.rowCount);
    const last = clampInt(this.end, first, o.rowCount);
    recordDataEvidence(o, first, last);
    const host = this.host.getBoundingClientRect();
    const origin = { x: host.left - o.rect.x, y: host.top - o.rect.y };
    const headerHeight = this.headerRowCount * m.headerHeight;
    const viewTop = this.host.scrollTop || 0;
    const viewBottom = viewTop + (this.host.clientHeight || o.rect.height);
    // Rows slide under the sticky header and footer; their text only counts where it can be read.
    const bodyTop = viewTop + (o.stickyHeader === false ? 0 : headerHeight);
    const bodyBottom = viewBottom - (o.footerRow ? m.rowHeight : 0);
    const info = o.rowInfo ?? defaultRowInfo;
    for (const slot of this.pool) {
      const row = slot.row;
      if (row < first || row >= last) continue;
      const kind = info(row).kind;
      const y = headerHeight + row * m.rowHeight;
      // Rows scrolled out of view still count as drawn marks, measured arithmetically.
      const inView = y + m.rowHeight >= viewTop - m.rowHeight && y <= viewBottom + m.rowHeight;
      let x = o.rect.x - (this.host.scrollLeft || 0);
      for (let col = 0; col < slot.cells.length; col++) {
        const el = slot.cells[col].el;
        const width = this.widths[col] ?? 0;
        const cell = o.getCell(row, col);
        const background = el.style.background || rowBackground(this.style, kind, o.striped === true && row % 2 === 1);
        const color = el.style.color || this.style.color.text;
        const actual = inView ? el.getBoundingClientRect() : null;
        const measured = Boolean(actual && actual.width > 0 && actual.height > 0);
        if (inView && !measured) evidence.partial('geometry', 'text');
        const box = measured && actual
          ? { x: actual.left - origin.x, y: actual.top - origin.y, width: actual.width, height: actual.height }
          : { x, y: o.rect.y + y - viewTop, width, height: m.rowHeight };
        if (countsAsMark(o, col, cell)) evidence.mark('cell', box.x, box.y, box.width, box.height, color, 1, o.rect, 1, background);
        if (measured && y >= bodyTop - 1 && y + m.rowHeight <= bodyBottom + 1) {
          recordDomLabels(o.labels, el, origin, background, 'data-label', undefined, o.rect);
        }
        x += width;
      }
    }
    for (const th of Array.from(this.table.tHead?.querySelectorAll('th') ?? [])) {
      if (!recordDomLabels(o.labels, th, origin, this.style.color.headerBg, 'axis-label', '/columns', o.rect)) evidence.partial('text');
    }
    const foot = this.table.tFoot?.rows[0];
    if (foot) {
      for (let col = 0; col < foot.cells.length; col++) {
        const el = foot.cells[col];
        const actual = el.getBoundingClientRect();
        if (actual.width <= 0 || actual.height <= 0) continue;
        if (o.dataRepresentation === 'aggregate' && countsAsMark(o, col, o.footerRow?.cells[col] ?? { value: null, raw: null })) {
          evidence.mark('cell', actual.left - origin.x, actual.top - origin.y, actual.width, actual.height,
            el.style.color || this.style.color.text, 1, o.rect, 1, el.style.background || this.style.color.totalBg);
        }
        recordDomLabels(o.labels, el, origin, el.style.background || this.style.color.totalBg, 'data-label', undefined, o.rect);
      }
    }
  }
}

function countsAsMark(o: TableViewInput, col: number, cell: ViewCell): boolean {
  if (o.dataRepresentation !== 'aggregate') return true;
  return !o.columns[col]?.rowHeader && typeof cell.raw === 'number' && Number.isFinite(cell.raw);
}

function recordDataEvidence(o: TableViewInput, first: number, last: number): void {
  const evidence = o.evidence;
  if (!evidence) return;
  const rendered = o.columns.length ? last - first : 0;
  const deferred = o.columns.length ? Math.max(0, o.rowCount - rendered) : 0;
  if (o.dataRepresentation === 'rows') {
    evidence.data(rendered, 'rows', 0, deferred);
  } else if (o.dataRepresentation === 'aggregate') {
    evidence.data(o.sourceRepresentedRows ?? Math.max(0, evidence.snapshot().data.inputRows - deferred), 'aggregate', 0, deferred);
  }
}

function columnClass(column: ViewColumn, index: number, frozen: number, windowed: boolean): string {
  const classes: string[] = [];
  if (column.align === 'right') classes.push('a-r');
  else if (column.align === 'center') classes.push('a-c');
  if (column.isMeasure || column.type === 'quantitative') classes.push('num');
  if (index < frozen) classes.push('fz', `fz${index}`);
  if (index === frozen - 1) classes.push('fz-edge');
  if (index > 0 && column.groupStart) classes.push('gs');
  if (column.total) classes.push('tc');
  if (column.wrap && !windowed) classes.push('wrap');
  return classes.join(' ');
}

function spacerRow(): HTMLTableRowElement {
  const tr = document.createElement('tr');
  tr.className = 'gtv-sp';
  tr.setAttribute('aria-hidden', 'true');
  tr.appendChild(document.createElement('td'));
  return tr;
}

/** The body row an event happened in, or -1. */
function rowOf(target: EventTarget | null): number {
  const row = (target as Element | null)?.closest('tr')?.dataset.row;
  return row === undefined ? -1 : Number(row);
}

function hasHierarchy({ rowInfo, rowCount }: TableViewInput): boolean {
  if (!rowInfo) return false;
  for (let i = 0; i < Math.min(rowCount, 200); i++) if (rowInfo(i).expandable) return true;
  return false;
}

function scrollbarWidth(): number {
  if (cachedScrollbarWidth != null) return cachedScrollbarWidth;
  if (typeof document === 'undefined' || !document.body) return 0;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll;visibility:hidden';
  document.body.appendChild(probe);
  cachedScrollbarWidth = probe.offsetWidth - probe.clientWidth;
  probe.remove();
  return cachedScrollbarWidth;
}
