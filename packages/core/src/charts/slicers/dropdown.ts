/**
 * Dropdown slicer — single or multi select of a field's distinct values.
 *
 * Emits a `set` selection (`{ field, values }`) and auto-wires to any visual
 * filtering/highlighting on its param. A closed trigger summarizes the choice;
 * clicking opens a themed popover of options.
 */

import type { Surface } from '../../render/surface';
import type { Size } from '../../types';
import type { ChartSpec, DropdownSlicerSpec } from '../../spec/types';
import type { ThemeTokens } from '../../theme';
import type { SetSelection } from '../../spec/selection';
import type { RenderContext } from '../index';
import { drawTitleBlock } from '../chrome';
import {
  makeOptionRow,
  makePopover,
  makeSelectButton,
  mountSlicerShell,
  positionPopover,
} from '../../render/controls';
import { formatValue } from '../../format';
import { toKey } from '../../util/data';
import { fontString } from '../../render/text';
import { roundedRect } from '../../shape';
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
import { nextDomId } from '../domIds';

/**
 * Tracks the open popover per surface so a re-render (e.g. a dashboard view
 * redrawing after its own selection changes) tears down the previous menu —
 * the popover lives on `document.body`, outside the surface, so clearing the
 * surface alone would otherwise orphan it.
 */
const openMenus = new WeakMap<Surface, () => void>();

export function drawDropdown(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  surface.evidence?.begin('control');
  const s = spec as DropdownSlicerSpec;
  if (surface.headless) {
    drawDropdownCanvas(surface, s, tokens, size, context);
    return;
  }
  openMenus.get(surface)?.();
  const state = createDropdownState(surface, s, tokens, size, context);
  bindDropdownTrigger(state);
  refreshDropdownChrome(state);
  observeSlicer(surface, state.shell.host, () => [state.trigger], tokens, size, s.title);
}

interface DropdownState {
  surface: Surface;
  spec: DropdownSlicerSpec;
  tokens: ThemeTokens;
  context?: RenderContext;
  shell: ReturnType<typeof mountSlicerShell>;
  optionRecords: ReturnType<typeof slicerOptionRecords>;
  options: unknown[];
  display(value: unknown): string;
  placeholder: string;
  selected: Set<string>;
  trigger: HTMLButtonElement;
  listId: string;
  pop: HTMLDivElement | null;
  activeIndex: number;
  typeAhead: string;
  typeTimer?: ReturnType<typeof setTimeout>;
  rowHeight: number;
  windowed: boolean;
  reposition(): void;
  onOutside(e: PointerEvent): void;
  onKey(e: KeyboardEvent): void;
}

function createDropdownState(
  surface: Surface, spec: DropdownSlicerSpec, tokens: ThemeTokens, size: Size, context?: RenderContext,
): DropdownState {
  const shell = mountSlicerShell(surface, tokens, size, { title: spec.title, label: slicerLabel(spec) });
  const optionRecords = slicerOptionRecords(spec, context);
  const current = currentValue(spec, context) as SetSelection | null;
  const selected = new Set((current?.kind === 'set' ? current.values : []).map((v) => toKey(v)));
  const options = optionRecords.map((o) => o.value);
  const display = (v: unknown): string => formatValue(v, undefined) || '—';
  const trigger = makeSelectButton(tokens, dropdownSummary(options, selected, display, spec));
  const listId = nextDomId('dropdown', surface);
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', listId);
  shell.body.appendChild(trigger);
  const state = {
    surface, spec, tokens, context, shell, optionRecords, options, display,
    placeholder: spec.placeholder ?? (spec.multiple ? 'Any' : 'All'), selected, trigger, listId,
    pop: null, activeIndex: Math.max(0, optionRecords.findIndex((o) => selected.has(o.key))),
    typeAhead: '', rowHeight: 30, windowed: optionRecords.length > 200,
  } as DropdownState;
  state.reposition = () => repositionDropdown(state);
  state.onOutside = (e) => {
    if (state.pop && !state.pop.contains(e.target as Node) && !state.trigger.contains(e.target as Node)) {
      closeDropdownMenu(state);
    }
  };
  state.onKey = (e) => {
    if (e.key === 'Escape' && state.pop) {
      closeDropdownMenu(state);
      state.trigger.focus();
    }
  };
  return state;
}

function dropdownSummary(
  options: readonly unknown[], selected: Set<string>, display: (value: unknown) => string, spec: DropdownSlicerSpec,
): string {
  const placeholder = spec.placeholder ?? (spec.multiple ? 'Any' : 'All');
  if (selected.size === 0) return placeholder;
  const picks = options.filter((o) => selected.has(toKey(o)));
  if (picks.length === 1) return display(picks[0]);
  return spec.multiple ? `${picks.length} selected` : display(picks[0]);
}

function refreshDropdownChrome(state: DropdownState): void {
  (state.trigger.firstChild as HTMLElement).textContent =
    dropdownSummary(state.options, state.selected, state.display, state.spec);
  state.shell.setClear(state.selected.size ? () => clearDropdown(state) : null);
}

function emitDropdown(state: DropdownState): void {
  const values = state.options.filter((o) => state.selected.has(toKey(o)));
  publish(state.spec, state.context, values.length ? { kind: 'set', field: state.spec.field, values } : null);
  refreshDropdownChrome(state);
}

function clearDropdown(state: DropdownState): void {
  state.selected.clear();
  closeDropdownMenu(state);
  emitDropdown(state);
}

function closeDropdownMenu(state: DropdownState): void {
  const pop = state.pop;
  if (!pop) return;
  pop.remove();
  state.pop = null;
  state.trigger.setAttribute('aria-expanded', 'false');
  state.trigger.removeAttribute('aria-activedescendant');
  if (state.typeTimer) clearTimeout(state.typeTimer);
  state.typeTimer = undefined;
  state.typeAhead = '';
  document.removeEventListener('pointerdown', state.onOutside, true);
  document.removeEventListener('keydown', state.onKey, true);
  window.removeEventListener('scroll', state.reposition, true);
  window.removeEventListener('resize', state.reposition);
  openMenus.delete(state.surface);
}

function repositionDropdown(state: DropdownState): void {
  if (!state.pop) return;
  if (!state.trigger.isConnected) {
    closeDropdownMenu(state);
    return;
  }
  positionPopover(state.pop, state.trigger);
}

function openDropdownMenu(state: DropdownState): void {
  if (state.pop) {
    closeDropdownMenu(state);
    return;
  }
  if (state.context?.signal?.aborted) return;
  const pop = makePopover(state.tokens);
  state.pop = pop;
  pop.id = state.listId;
  pop.setAttribute('role', 'listbox');
  pop.setAttribute('aria-label', slicerLabel(state.spec));
  if (state.spec.multiple) pop.setAttribute('aria-multiselectable', 'true');
  pop.addEventListener('scroll', () => renderDropdownOptions(state));
  pop.addEventListener('keydown', (e) => handleDropdownListKey(state, e));
  // Portal to the document body so the menu floats above any clipping
  // ancestor (e.g. the dashboard view cell's `overflow:hidden`).
  document.body.appendChild(pop);
  positionPopover(pop, state.trigger);
  renderDropdownOptions(state);
  state.trigger.setAttribute('aria-expanded', 'true');
  openMenus.set(state.surface, () => closeDropdownMenu(state));
  document.addEventListener('pointerdown', state.onOutside, true);
  document.addEventListener('keydown', state.onKey, true);
  window.addEventListener('scroll', state.reposition, true);
  window.addEventListener('resize', state.reposition);
}

function activateDropdownOption(state: DropdownState, index: number): void {
  if (!state.pop || state.optionRecords.length === 0) return;
  state.activeIndex = Math.max(0, Math.min(state.optionRecords.length - 1, index));
  if (state.windowed) {
    const top = state.activeIndex * state.rowHeight;
    const bottom = top + state.rowHeight;
    if (top < state.pop.scrollTop) state.pop.scrollTop = top;
    else if (bottom > state.pop.scrollTop + state.pop.clientHeight) {
      state.pop.scrollTop = bottom - state.pop.clientHeight;
    }
  }
  renderDropdownOptions(state);
}

function chooseDropdownOption(state: DropdownState, index: number): void {
  const opt = state.optionRecords[index];
  if (!opt) return;
  if (state.spec.multiple) {
    if (state.selected.has(opt.key)) state.selected.delete(opt.key);
    else state.selected.add(opt.key);
    emitDropdown(state);
    renderDropdownOptions(state);
    return;
  }
  if (state.selected.has(opt.key) && state.selected.size === 1) state.selected.clear();
  else {
    state.selected.clear();
    state.selected.add(opt.key);
  }
  emitDropdown(state);
  closeDropdownMenu(state);
}

function typeAheadDropdown(state: DropdownState, char: string): void {
  if (state.typeTimer) clearTimeout(state.typeTimer);
  state.typeAhead += char;
  state.typeTimer = setTimeout(() => {
    state.typeAhead = '';
  }, 700);
  const start = state.activeIndex + 1;
  for (let offset = 0; offset < state.optionRecords.length; offset += 1) {
    const i = (start + offset) % state.optionRecords.length;
    if (optionMatches(state.display(state.optionRecords[i].value), state.typeAhead)) {
      activateDropdownOption(state, i);
      break;
    }
  }
}

function renderDropdownOptions(state: DropdownState): void {
  const pop = state.pop;
  if (!pop) return;
  pop.replaceChildren();
  const height = pop.clientHeight || Number.parseFloat(pop.style.maxHeight) || 240;
  const start = state.windowed ? Math.max(0, Math.floor(pop.scrollTop / state.rowHeight) - 4) : 0;
  const count = state.windowed ? Math.ceil(height / state.rowHeight) + 8 : state.optionRecords.length;
  const end = Math.min(state.optionRecords.length, start + count);
  appendDropdownSpacer(pop, state, start);
  for (let i = start; i < end; i += 1) pop.appendChild(dropdownOptionRow(state, i));
  appendDropdownSpacer(pop, state, state.optionRecords.length - end);
}

function appendDropdownSpacer(pop: HTMLDivElement, state: DropdownState, rows: number): void {
  if (!state.windowed || rows <= 0) return;
  const spacer = document.createElement('div');
  spacer.style.height = `${rows * state.rowHeight}px`;
  pop.appendChild(spacer);
}

function dropdownOptionRow(state: DropdownState, index: number): HTMLElement {
  const opt = state.optionRecords[index];
  const row = makeOptionRow(state.tokens, {
    label: state.display(opt.value),
    selected: state.selected.has(opt.key),
    checkbox: state.spec.multiple === true,
    onToggle: () => chooseDropdownOption(state, index),
  });
  row.id = `${state.listId}-option-${index}`;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', String(state.selected.has(opt.key)));
  row.setAttribute('aria-setsize', String(state.optionRecords.length));
  row.setAttribute('aria-posinset', String(index + 1));
  row.style.height = `${state.rowHeight}px`;
  row.style.boxSizing = 'border-box';
  if (index === state.activeIndex) {
    row.style.outline = `2px solid ${state.tokens.color.accent}`;
    row.style.outlineOffset = '-2px';
    state.trigger.setAttribute('aria-activedescendant', row.id);
  }
  return row;
}

function handleDropdownListKey(state: DropdownState, e: KeyboardEvent): void {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    activateDropdownOption(state, state.activeIndex + 1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    activateDropdownOption(state, state.activeIndex - 1);
  } else if (e.key === 'Home') {
    e.preventDefault();
    activateDropdownOption(state, 0);
  } else if (e.key === 'End') {
    e.preventDefault();
    activateDropdownOption(state, state.optionRecords.length - 1);
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    chooseDropdownOption(state, state.activeIndex);
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    typeAheadDropdown(state, e.key);
  }
}

function bindDropdownTrigger(state: DropdownState): void {
  state.trigger.addEventListener('click', () => openDropdownMenu(state));
  state.trigger.addEventListener('keydown', (e) => handleDropdownTriggerKey(state, e));
  state.context?.signal?.addEventListener('abort', () => closeDropdownMenu(state), { once: true });
}

function handleDropdownTriggerKey(state: DropdownState, e: KeyboardEvent): void {
  const openKeys = ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '];
  if (openKeys.includes(e.key)) {
    e.preventDefault();
    const wasOpen = !!state.pop;
    if (!state.pop) openDropdownMenu(state);
    const delta = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (state.pop && delta) handleDropdownListKey(state, new KeyboardEvent('keydown', { key: e.key }));
    if (state.pop && (e.key === 'Home' || e.key === 'End')) {
      handleDropdownListKey(state, new KeyboardEvent('keydown', { key: e.key }));
    }
    if (state.pop && wasOpen && (e.key === 'Enter' || e.key === ' ')) {
      handleDropdownListKey(state, new KeyboardEvent('keydown', { key: e.key }));
    }
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (!state.pop) openDropdownMenu(state);
    if (state.pop) typeAheadDropdown(state, e.key);
  }
}

function drawDropdownCanvas(
  surface: Surface,
  s: DropdownSlicerSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  const ctx = surface.marks.ctx;
  const rect = drawTitleBlock(surface, tokens, size, s.title ?? slicerLabel(s));
  const options = slicerOptions(s, context);
  const display = (v: unknown): string => formatValue(v, undefined) || '—';
  const placeholder = s.placeholder ?? (s.multiple ? 'Any' : 'All');
  const current = currentValue(s, context) as SetSelection | null;
  const selected = new Set((current?.kind === 'set' ? current.values : []).map((v) => toKey(v)));
  const picks = options.filter((o) => selected.has(toKey(o)));
  const label = selected.size === 0
    ? placeholder
    : picks.length === 1
      ? display(picks[0])
      : s.multiple
        ? `${picks.length} selected`
        : display(picks[0]);

  const h = Math.min(42, Math.max(32, rect.height));
  const y = rect.y + Math.max(0, (rect.height - h) * 0.12);
  surface.evidence?.mark('control', rect.x, y, rect.width, h, tokens.color.text);
  ctx.save();
  ctx.beginPath();
  roundedRect(ctx, rect.x, y, rect.width, h, tokens.radius.md);
  ctx.fillStyle = tokens.color.surface;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = selected.size ? tokens.color.accent : tokens.color.border;
  ctx.stroke();
  ctx.restore();

  const font = fontString(tokens.font.size.base, tokens.font.family, tokens.font.weight.normal);
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x + tokens.spacing.sm, y, Math.max(0, rect.width - tokens.spacing.sm * 4 - 14), h);
  ctx.clip();
  paintSlicerText(surface, {
    x: rect.x + tokens.spacing.sm,
    y: y + h / 2,
    text: label,
    font,
    color: selected.size ? tokens.color.text : tokens.color.textMuted,
    size: tokens.font.size.base,
    baseline: 'middle',
  }, { background: tokens.color.surface,
    clip: { x: rect.x + tokens.spacing.sm, y, width: Math.max(0, rect.width - tokens.spacing.sm * 4 - 14), height: h } });
  ctx.restore();
  paintSlicerText(surface, {
    x: rect.x + rect.width - tokens.spacing.sm,
    y: y + h / 2,
    text: '▾',
    font,
    color: tokens.color.textMuted,
    size: tokens.font.size.base,
    align: 'right',
    baseline: 'middle',
  });
}
