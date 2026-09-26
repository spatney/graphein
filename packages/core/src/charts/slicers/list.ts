/**
 * List slicer — a scrollable checkbox list of a field's distinct values.
 *
 * Emits a `set` selection. For long lists it shows a "search within" box and a
 * "Select all / Clear" row. Multi-select by nature; toggling a box republishes
 * immediately.
 */

import type { Surface } from '../../render/surface';
import type { Size } from '../../types';
import type { ChartSpec, ListSlicerSpec } from '../../spec/types';
import type { ThemeTokens } from '../../theme';
import type { SetSelection } from '../../spec/selection';
import type { RenderContext } from '../index';
import { drawTitleBlock } from '../chrome';
import { makeOptionRow, makeTextInput, mountSlicerShell } from '../../render/controls';
import { ellipsize, fontString } from '../../render/text';
import { roundedRect } from '../../shape';
import { formatValue } from '../../format';
import { toKey } from '../../util/data';
import { parseColor, readableTextColor, rgbaToCss } from '../../color';
import {
  currentValue,
  publish,
  slicerLabel,
  slicerOptions,
  slicerOptionRecords,
  observeSlicer,
  optionMatches,
  paintSlicerText,
} from './common';

export function drawList(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  surface.evidence?.begin('control');
  const s = spec as ListSlicerSpec;
  if (surface.headless) {
    drawListCanvas(surface, s, tokens, size, context);
    return;
  }
  const state = createListState(surface, s, tokens, size, context);
  mountListSearch(state);
  mountListToolbar(state);
  mountListBody(state);
  rebuildList(state);
  state.shell.setClear(state.selected.size ? () => clearList(state) : null);
  observeList(state);
}

type ListOption = ReturnType<typeof slicerOptionRecords>[number];

interface ListState {
  surface: Surface;
  spec: ListSlicerSpec;
  tokens: ThemeTokens;
  size: Size;
  context?: RenderContext;
  shell: ReturnType<typeof mountSlicerShell>;
  optionRecords: ListOption[];
  options: unknown[];
  display(value: unknown): string;
  selected: Set<string>;
  query: string;
  toolbar: HTMLDivElement | null;
  listEl: HTMLDivElement;
  hasOptions: boolean;
}

function createListState(
  surface: Surface, spec: ListSlicerSpec, tokens: ThemeTokens, size: Size, context?: RenderContext,
): ListState {
  const shell = mountSlicerShell(surface, tokens, size, { title: spec.title, label: slicerLabel(spec) });
  const optionRecords = slicerOptionRecords(spec, context);
  const current = currentValue(spec, context) as SetSelection | null;
  const selected = new Set((current?.kind === 'set' ? current.values : []).map((v) => toKey(v)));
  return {
    surface, spec, tokens, size, context, shell, optionRecords,
    options: optionRecords.map((o) => o.value),
    display: (v) => formatValue(v, undefined) || '—',
    selected, query: '', toolbar: null, listEl: document.createElement('div'), hasOptions: false,
  };
}

function mountListSearch(state: ListState): void {
  const threshold = typeof state.spec.searchThreshold === 'number' ? state.spec.searchThreshold : 8;
  if (state.options.length <= threshold) return;
  const search = makeTextInput(state.tokens, { type: 'search', placeholder: 'Filter…' });
  search.setAttribute('aria-label', `Filter ${slicerLabel(state.spec)} options`);
  search.style.flex = '0 0 auto';
  search.addEventListener('input', () => {
    state.query = search.value.trim();
    rebuildList(state);
  });
  state.shell.body.appendChild(search);
}

function mountListToolbar(state: ListState): void {
  if (state.spec.selectAll === false) return;
  state.toolbar = document.createElement('div');
  Object.assign(state.toolbar.style, {
    display: 'flex',
    gap: `${state.tokens.spacing.md}px`,
    flex: '0 0 auto',
    font: fontString(state.tokens.font.size.small, state.tokens.font.family, state.tokens.font.weight.medium),
  } as Partial<CSSStyleDeclaration>);
  state.shell.body.appendChild(state.toolbar);
}

function mountListBody(state: ListState): void {
  Object.assign(state.listEl.style, {
    flex: '1 1 auto',
    minHeight: '0',
    minWidth: '0',
    overflowY: 'auto',
    border: `1px solid ${state.tokens.color.border}`,
    borderRadius: `${state.tokens.radius.md}px`,
    padding: `${state.tokens.spacing.xs}px`,
  } as Partial<CSSStyleDeclaration>);
  state.listEl.addEventListener('scroll', () => rebuildList(state));
  state.shell.body.appendChild(state.listEl);
}

function visibleListOptions(state: ListState): ListOption[] {
  return state.query
    ? state.optionRecords.filter((o) => optionMatches(state.display(o.value), state.query))
    : state.optionRecords;
}

function emitList(state: ListState): void {
  const values = state.options.filter((o) => state.selected.has(toKey(o)));
  publish(state.spec, state.context, values.length ? { kind: 'set', field: state.spec.field, values } : null);
  state.shell.setClear(state.selected.size ? () => clearList(state) : null);
  observeList(state);
}

function clearList(state: ListState): void {
  state.selected.clear();
  emitList(state);
  rebuildList(state);
}

function observeList(state: ListState): void {
  const optionRows = (): ArrayLike<HTMLElement> => state.hasOptions
    ? (Array.from(state.listEl.children).filter((el) => el.getAttribute('aria-hidden') !== 'true') as HTMLElement[])
    : [];
  observeSlicer(state.surface, state.shell.host, optionRows, state.tokens, state.size, state.spec.title, state.listEl);
}

function rebuildList(state: ListState): void {
  const items = visibleListOptions(state);
  rebuildListToolbar(state, items);
  state.listEl.replaceChildren();
  state.hasOptions = items.length > 0;
  if (!state.hasOptions) {
    appendNoMatches(state);
    return;
  }
  appendListRows(state, items);
}

function linkButton(state: ListState, label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  Object.assign(b.style, {
    appearance: 'none', border: 'none', background: 'transparent',
    color: state.tokens.color.accent, cursor: 'pointer', padding: '0', font: 'inherit',
  } as Partial<CSSStyleDeclaration>);
  b.addEventListener('click', onClick);
  return b;
}

function rebuildListToolbar(state: ListState, items: readonly ListOption[]): void {
  const toolbar = state.toolbar;
  if (!toolbar) return;
  toolbar.replaceChildren();
  toolbar.appendChild(linkButton(state, 'Select all', () => {
    for (const o of items) state.selected.add(o.key);
    emitList(state);
    rebuildList(state);
  }));
  toolbar.appendChild(linkButton(state, 'Clear', () => {
    for (const o of items) state.selected.delete(o.key);
    emitList(state);
    rebuildList(state);
  }));
  const count = document.createElement('span');
  count.style.marginLeft = 'auto';
  count.style.color = state.tokens.color.textMuted;
  count.textContent = state.selected.size ? `${state.selected.size} selected` : '';
  toolbar.appendChild(count);
}

function appendNoMatches(state: ListState): void {
  const none = document.createElement('div');
  none.textContent = 'No matches';
  none.style.color = state.tokens.color.textMuted;
  none.style.padding = `${state.tokens.spacing.xs}px ${state.tokens.spacing.sm}px`;
  state.listEl.appendChild(none);
}

function appendListRows(state: ListState, items: readonly ListOption[]): void {
  const rowHeight = 30;
  const windowed = items.length > 200;
  const height = state.listEl.clientHeight || 240;
  const start = windowed ? Math.max(0, Math.floor(state.listEl.scrollTop / rowHeight) - 4) : 0;
  const end = windowed ? Math.min(items.length, start + Math.ceil(height / rowHeight) + 8) : items.length;
  appendListSpacer(state, windowed ? start * rowHeight : 0);
  for (let i = start; i < end; i += 1) state.listEl.appendChild(listOptionRow(state, items, i, rowHeight));
  appendListSpacer(state, windowed ? (items.length - end) * rowHeight : 0);
}

function appendListSpacer(state: ListState, height: number): void {
  if (height <= 0) return;
  const spacer = document.createElement('div');
  spacer.setAttribute('aria-hidden', 'true');
  spacer.style.height = `${height}px`;
  state.listEl.appendChild(spacer);
}

function listOptionRow(state: ListState, items: readonly ListOption[], index: number, rowHeight: number): HTMLElement {
  const opt = items[index];
  const row = makeOptionRow(state.tokens, {
    label: state.display(opt.value),
    selected: state.selected.has(opt.key),
    checkbox: true,
    onToggle: () => toggleListOption(state, opt.key),
  });
  row.title = state.display(opt.value);
  row.setAttribute('aria-setsize', String(items.length));
  row.setAttribute('aria-posinset', String(index + 1));
  row.style.height = `${rowHeight}px`;
  row.style.boxSizing = 'border-box';
  row.style.minWidth = '0';
  const text = row.querySelector('span');
  if (text) {
    text.style.minWidth = '0';
    text.style.flex = '1 1 auto';
  }
  return row;
}

function toggleListOption(state: ListState, key: string): void {
  if (state.selected.has(key)) state.selected.delete(key);
  else state.selected.add(key);
  emitList(state);
  if (state.toolbar) {
    const count = state.toolbar.lastChild as HTMLElement;
    count.textContent = state.selected.size ? `${state.selected.size} selected` : '';
  }
}

function drawListCanvas(
  surface: Surface,
  s: ListSlicerSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  const ctx = surface.marks.ctx;
  const rect = drawTitleBlock(surface, tokens, size, s.title ?? slicerLabel(s));
  const options = slicerOptions(s, context);
  const display = (v: unknown): string => formatValue(v, undefined) || '—';
  const current = currentValue(s, context) as SetSelection | null;
  const selected = new Set((current?.kind === 'set' ? current.values : []).map((v) => toKey(v)));
  const rowH = Math.max(24, tokens.font.size.base + tokens.spacing.sm + 2);
  const pad = tokens.spacing.xs;
  const capacity = Math.max(0, Math.floor((rect.height - pad * 2) / rowH));
  const cueHeight =
    options.length > capacity ? Math.ceil(tokens.font.size.small * 1.2) + pad * 2 : 0;
  const visibleRows = Math.max(0, Math.floor((rect.height - pad * 2 - cueHeight) / rowH));
  surface.labels?.omit({
    role: 'data-label',
    reason: 'static-viewport',
    required: true,
    count: Math.max(0, options.length - visibleRows),
    path: '/dimensions',
  });

  ctx.save();
  ctx.beginPath();
  roundedRect(ctx, rect.x, rect.y, rect.width, rect.height, tokens.radius.md);
  ctx.fillStyle = tokens.color.surface;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = tokens.color.border;
  ctx.stroke();
  ctx.clip();

  const font = fontString(tokens.font.size.base, tokens.font.family, tokens.font.weight.normal);
  const checkSize = 12;
  const checkFill = parseColor(tokens.color.accent);
  const checkColor = checkFill ? rgbaToCss(readableTextColor(checkFill)) : tokens.color.text;
  options.slice(0, visibleRows).forEach((opt, i) => {
    paintListCanvasRow({ surface, tokens, rect, rowH, pad, checkSize, checkColor, font, opt, index: i, active: selected.has(toKey(opt)), display });
  });
  if (options.length > visibleRows) {
    paintSlicerText(
      surface,
      {
        x: rect.x + rect.width - tokens.spacing.sm,
        y: rect.y + rect.height - tokens.spacing.xs,
        text: `+${options.length - visibleRows} more`,
        font: fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.medium),
        color: tokens.color.textMuted,
        size: tokens.font.size.small,
        align: 'right',
        baseline: 'alphabetic',
      },
      { background: tokens.color.surface },
    );
  }
  ctx.restore();
}

interface ListCanvasRowInput {
  surface: Surface;
  tokens: ThemeTokens;
  rect: { x: number; y: number; width: number; height: number };
  rowH: number;
  pad: number;
  checkSize: number;
  checkColor: string;
  font: string;
  opt: unknown;
  index: number;
  active: boolean;
  display(value: unknown): string;
}

function paintListCanvasRow(o: ListCanvasRowInput): void {
  const y = o.rect.y + o.pad + o.index * o.rowH;
  o.surface.evidence?.mark('control', o.rect.x + o.pad, y, Math.max(0, o.rect.width - o.pad * 2), o.rowH,
    o.tokens.color.text, 1, o.rect);
  paintListCanvasSelection(o, y);
  const bx = o.rect.x + o.tokens.spacing.sm;
  paintListCanvasCheckbox(o, bx, y);
  paintListCanvasLabel(o, bx, y);
}

function paintListCanvasSelection(o: ListCanvasRowInput, y: number): void {
  if (!o.active) return;
  const ctx = o.surface.marks.ctx;
  ctx.beginPath();
  roundedRect(ctx, o.rect.x + o.pad, y + 1, o.rect.width - o.pad * 2, o.rowH - 2, o.tokens.radius.sm);
  ctx.fillStyle = o.tokens.color.background;
  ctx.fill();
}

function paintListCanvasCheckbox(o: ListCanvasRowInput, bx: number, y: number): void {
  const ctx = o.surface.marks.ctx;
  const by = y + o.rowH / 2 - o.checkSize / 2;
  ctx.beginPath();
  roundedRect(ctx, bx, by, o.checkSize, o.checkSize, 3);
  ctx.fillStyle = o.active ? o.tokens.color.accent : o.tokens.color.background;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = o.active ? o.tokens.color.accent : o.tokens.color.border;
  ctx.stroke();
  if (!o.active) return;
  paintSlicerText(o.surface, {
    x: bx + o.checkSize / 2, y: y + o.rowH / 2, text: '✓',
    font: fontString(o.tokens.font.size.small, o.tokens.font.family, o.tokens.font.weight.bold),
    color: o.checkColor, size: o.tokens.font.size.small, align: 'center', baseline: 'middle',
  }, { background: o.tokens.color.accent });
}

function paintListCanvasLabel(o: ListCanvasRowInput, bx: number, y: number): void {
  const ctx = o.surface.marks.ctx;
  const x = bx + o.checkSize + o.tokens.spacing.sm;
  const budget = Math.max(0, o.rect.width - o.checkSize - o.tokens.spacing.sm * 4);
  const fullText = o.display(o.opt);
  const text = ellipsize(fullText, budget, o.font);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, budget, o.rowH);
  ctx.clip();
  if (!text && fullText) o.surface.labels?.omit({ role: 'data-label', reason: 'space', required: true, example: fullText, path: '/field' });
  paintSlicerText(o.surface, {
    x, y: y + o.rowH / 2, text, font: o.font, color: o.tokens.color.text,
    size: o.tokens.font.size.base, baseline: 'middle',
  }, { background: o.active ? o.tokens.color.background : o.tokens.color.surface,
    fullText, budget, clip: { x, y, width: budget, height: o.rowH } });
  ctx.restore();
}
