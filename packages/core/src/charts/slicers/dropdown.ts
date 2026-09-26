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
  // Close any menu left open by this surface's previous render.
  openMenus.get(surface)?.();

  const shell = mountSlicerShell(surface, tokens, size, {
    title: s.title,
    label: slicerLabel(s),
  });

  const optionRecords = slicerOptionRecords(s, context);
  const options = optionRecords.map((o) => o.value);
  const display = (v: unknown): string => formatValue(v, undefined) || '—';
  const placeholder = s.placeholder ?? (s.multiple ? 'Any' : 'All');

  const current = currentValue(s, context) as SetSelection | null;
  const selected = new Set((current?.kind === 'set' ? current.values : []).map((v) => toKey(v)));

  const summary = (): string => {
    if (selected.size === 0) return placeholder;
    const picks = options.filter((o) => selected.has(toKey(o)));
    if (picks.length === 1) return display(picks[0]);
    if (s.multiple) return `${picks.length} selected`;
    return display(picks[0]);
  };

  const trigger = makeSelectButton(tokens, summary());
  const listId = nextDomId('dropdown', surface);
  trigger.setAttribute('role', 'combobox');
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', listId);
  shell.body.appendChild(trigger);

  const refreshChrome = (): void => {
    (trigger.firstChild as HTMLElement).textContent = summary();
    shell.setClear(selected.size ? clearAll : null);
  };

  const emit = (): void => {
    const values = options.filter((o) => selected.has(toKey(o)));
    publish(s, context, values.length ? { kind: 'set', field: s.field, values } : null);
    refreshChrome();
  };

  const clearAll = (): void => {
    selected.clear();
    closeMenu();
    emit();
  };

  let pop: HTMLDivElement | null = null;
  const reposition = (): void => {
    if (!pop) return;
    if (!trigger.isConnected) {
      closeMenu();
      return;
    }
    positionPopover(pop, trigger);
  };
  const closeMenu = (): void => {
    if (pop) {
      pop.remove();
      pop = null;
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-activedescendant');
      if (typeTimer) clearTimeout(typeTimer);
      typeTimer = undefined;
      typeAhead = '';
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      openMenus.delete(surface);
    }
  };
  const onOutside = (e: PointerEvent): void => {
    if (pop && !pop.contains(e.target as Node) && !trigger.contains(e.target as Node)) closeMenu();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && pop) {
      closeMenu();
      trigger.focus();
    }
  };

  let activeIndex = Math.max(0, optionRecords.findIndex((o) => selected.has(o.key)));
  let typeAhead = '';
  let typeTimer: ReturnType<typeof setTimeout> | undefined;
  const rowHeight = 30;
  const windowed = optionRecords.length > 200;

  const openMenu = (): void => {
    if (pop) {
      closeMenu();
      return;
    }
    if (context?.signal?.aborted) return;
    pop = makePopover(tokens);
    pop.id = listId;
    pop.setAttribute('role', 'listbox');
    pop.setAttribute('aria-label', slicerLabel(s));
    if (s.multiple) pop.setAttribute('aria-multiselectable', 'true');

    const activate = (index: number): void => {
      if (!pop || optionRecords.length === 0) return;
      activeIndex = Math.max(0, Math.min(optionRecords.length - 1, index));
      if (windowed) {
        const top = activeIndex * rowHeight;
        const bottom = top + rowHeight;
        if (top < pop.scrollTop) pop.scrollTop = top;
        else if (bottom > pop.scrollTop + pop.clientHeight) pop.scrollTop = bottom - pop.clientHeight;
      }
      renderOptions();
    };
    const choose = (index: number): void => {
      const opt = optionRecords[index];
      if (!opt) return;
      const key = opt.key;
      if (s.multiple) {
        if (selected.has(key)) selected.delete(key);
        else selected.add(key);
        emit();
        renderOptions();
      } else {
        if (selected.has(key) && selected.size === 1) selected.clear();
        else {
          selected.clear();
          selected.add(key);
        }
        emit();
        closeMenu();
      }
    };
    const typeTo = (char: string): void => {
      if (typeTimer) clearTimeout(typeTimer);
      typeAhead += char;
      typeTimer = setTimeout(() => {
        typeAhead = '';
      }, 700);
      const start = activeIndex + 1;
      const match = (i: number): boolean => optionMatches(display(optionRecords[i].value), typeAhead);
      for (let offset = 0; offset < optionRecords.length; offset += 1) {
        const i = (start + offset) % optionRecords.length;
        if (match(i)) {
          activate(i);
          break;
        }
      }
    };
    const renderOptions = (): void => {
      if (!pop) return;
      pop.replaceChildren();
      const height = pop.clientHeight || Number.parseFloat(pop.style.maxHeight) || 240;
      const start = windowed ? Math.max(0, Math.floor(pop.scrollTop / rowHeight) - 4) : 0;
      const count = windowed ? Math.ceil(height / rowHeight) + 8 : optionRecords.length;
      const end = Math.min(optionRecords.length, start + count);
      if (windowed && start > 0) {
        const spacer = document.createElement('div');
        spacer.style.height = `${start * rowHeight}px`;
        pop.appendChild(spacer);
      }
      for (let i = start; i < end; i += 1) {
        const opt = optionRecords[i];
        const key = opt.key;
      const row = makeOptionRow(tokens, {
        label: display(opt.value),
        selected: selected.has(key),
        checkbox: s.multiple === true,
        onToggle: () => choose(i),
      });
        row.id = `${listId}-option-${i}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(selected.has(key)));
        row.setAttribute('aria-setsize', String(optionRecords.length));
        row.setAttribute('aria-posinset', String(i + 1));
        row.style.height = `${rowHeight}px`;
        row.style.boxSizing = 'border-box';
        if (i === activeIndex) {
          row.style.outline = `2px solid ${tokens.color.accent}`;
          row.style.outlineOffset = '-2px';
          trigger.setAttribute('aria-activedescendant', row.id);
        }
      pop.appendChild(row);
    }
      if (windowed && end < optionRecords.length) {
        const spacer = document.createElement('div');
        spacer.style.height = `${(optionRecords.length - end) * rowHeight}px`;
        pop.appendChild(spacer);
      }
    };
    pop.addEventListener('scroll', renderOptions);
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activate(activeIndex + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activate(activeIndex - 1);
      } else if (e.key === 'Home') {
        e.preventDefault();
        activate(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        activate(optionRecords.length - 1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        choose(activeIndex);
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        typeTo(e.key);
      }
    });
    // Portal to the document body so the menu floats above any clipping
    // ancestor (e.g. the dashboard view cell's `overflow:hidden`).
    document.body.appendChild(pop);
    positionPopover(pop, trigger);
    renderOptions();
    trigger.setAttribute('aria-expanded', 'true');
    openMenus.set(surface, closeMenu);
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
  };

  const onTriggerKey = (e: KeyboardEvent): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const wasOpen = !!pop;
      if (!pop) openMenu();
      const delta = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (pop && delta) pop.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: true }));
      if (pop && (e.key === 'Home' || e.key === 'End')) pop.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: true }));
      if (pop && wasOpen && (e.key === 'Enter' || e.key === ' ')) pop.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: true }));
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (!pop) openMenu();
      pop?.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: true }));
    }
  };

  trigger.addEventListener('click', openMenu);
  trigger.addEventListener('keydown', onTriggerKey);
  context?.signal?.addEventListener('abort', closeMenu, { once: true });
  refreshChrome();
  observeSlicer(surface, shell.host, () => [trigger], tokens, size, s.title);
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
