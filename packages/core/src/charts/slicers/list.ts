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
  const shell = mountSlicerShell(surface, tokens, size, {
    title: s.title,
    label: slicerLabel(s),
  });

  const optionRecords = slicerOptionRecords(s, context);
  const options = optionRecords.map((o) => o.value);
  const display = (v: unknown): string => formatValue(v, undefined) || '—';
  const current = currentValue(s, context) as SetSelection | null;
  const selected = new Set((current?.kind === 'set' ? current.values : []).map((v) => toKey(v)));

  const emit = (): void => {
    const values = options.filter((o) => selected.has(toKey(o)));
    publish(s, context, values.length ? { kind: 'set', field: s.field, values } : null);
    shell.setClear(selected.size ? clearAll : null);
    observeSlicer(
      surface,
      shell.host,
      optionRows,
      tokens,
      size,
      s.title,
      listEl,
    );
  };

  const clearAll = (): void => {
    selected.clear();
    emit();
    rebuild();
  };

  const threshold = typeof s.searchThreshold === 'number' ? s.searchThreshold : 8;
  let query = '';
  if (options.length > threshold) {
    const search = makeTextInput(tokens, { type: 'search', placeholder: 'Filter…' });
    search.setAttribute('aria-label', `Filter ${slicerLabel(s)} options`);
    search.style.flex = '0 0 auto';
    search.addEventListener('input', () => {
      query = search.value.trim();
      rebuild();
    });
    shell.body.appendChild(search);
  }

  let toolbar: HTMLDivElement | null = null;
  if (s.selectAll !== false) {
    toolbar = document.createElement('div');
    Object.assign(toolbar.style, {
      display: 'flex',
      gap: `${tokens.spacing.md}px`,
      flex: '0 0 auto',
      font: fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.medium),
    } as Partial<CSSStyleDeclaration>);
    shell.body.appendChild(toolbar);
  }

  const listEl = document.createElement('div');
  Object.assign(listEl.style, {
    flex: '1 1 auto',
    minHeight: '0',
    minWidth: '0',
    overflowY: 'auto',
    border: `1px solid ${tokens.color.border}`,
    borderRadius: `${tokens.radius.md}px`,
    padding: `${tokens.spacing.xs}px`,
  } as Partial<CSSStyleDeclaration>);
  shell.body.appendChild(listEl);
  let hasOptions = false;
  const optionRows = (): ArrayLike<HTMLElement> =>
    hasOptions ? (Array.from(listEl.children).filter((el) => el.getAttribute('aria-hidden') !== 'true') as HTMLElement[]) : [];

  const visible = () =>
    query ? optionRecords.filter((o) => optionMatches(display(o.value), query)) : optionRecords;

  const linkButton = (label: string, onClick: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    Object.assign(b.style, {
      appearance: 'none',
      border: 'none',
      background: 'transparent',
      color: tokens.color.accent,
      cursor: 'pointer',
      padding: '0',
      font: 'inherit',
    } as Partial<CSSStyleDeclaration>);
    b.addEventListener('click', onClick);
    return b;
  };

  const rebuild = (): void => {
    const items = visible();
    if (toolbar) {
      toolbar.replaceChildren();
      toolbar.appendChild(
        linkButton('Select all', () => {
          for (const o of items) selected.add(o.key);
          emit();
          rebuild();
        }),
      );
      toolbar.appendChild(
        linkButton('Clear', () => {
          for (const o of items) selected.delete(o.key);
          emit();
          rebuild();
        }),
      );
      const count = document.createElement('span');
      count.style.marginLeft = 'auto';
      count.style.color = tokens.color.textMuted;
      count.textContent = selected.size ? `${selected.size} selected` : '';
      toolbar.appendChild(count);
    }

    listEl.replaceChildren();
    hasOptions = items.length > 0;
    if (!hasOptions) {
      const none = document.createElement('div');
      none.textContent = 'No matches';
      none.style.color = tokens.color.textMuted;
      none.style.padding = `${tokens.spacing.xs}px ${tokens.spacing.sm}px`;
      listEl.appendChild(none);
      return;
    }
    const rowHeight = 30;
    const windowed = items.length > 200;
    const height = listEl.clientHeight || 240;
    const start = windowed ? Math.max(0, Math.floor(listEl.scrollTop / rowHeight) - 4) : 0;
    const end = windowed ? Math.min(items.length, start + Math.ceil(height / rowHeight) + 8) : items.length;
    if (windowed && start > 0) {
      const spacer = document.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      spacer.style.height = `${start * rowHeight}px`;
      listEl.appendChild(spacer);
    }
    for (let i = start; i < end; i += 1) {
      const opt = items[i];
      const key = opt.key;
      const row = makeOptionRow(tokens, {
        label: display(opt.value),
        selected: selected.has(key),
        checkbox: true,
        onToggle: () => {
          if (selected.has(key)) selected.delete(key);
          else selected.add(key);
          emit();
          if (toolbar) {
            const count = toolbar.lastChild as HTMLElement;
            count.textContent = selected.size ? `${selected.size} selected` : '';
          }
        },
      });
      row.title = display(opt.value);
      row.setAttribute('aria-setsize', String(items.length));
      row.setAttribute('aria-posinset', String(i + 1));
      row.style.height = `${rowHeight}px`;
      row.style.boxSizing = 'border-box';
      row.style.minWidth = '0';
      const text = row.querySelector('span');
      if (text) {
        text.style.minWidth = '0';
        text.style.flex = '1 1 auto';
      }
      listEl.appendChild(row);
    }
    if (windowed && end < items.length) {
      const spacer = document.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      spacer.style.height = `${(items.length - end) * rowHeight}px`;
      listEl.appendChild(spacer);
    }
  };

  // Subtle hover is handled by makeOptionRow.
  listEl.addEventListener('scroll', rebuild);
  rebuild();
  shell.setClear(selected.size ? clearAll : null);
  observeSlicer(
    surface,
    shell.host,
    optionRows,
    tokens,
    size,
    s.title,
    listEl,
  );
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
    const y = rect.y + pad + i * rowH;
    const key = toKey(opt);
    const active = selected.has(key);
    surface.evidence?.mark(
      'control',
      rect.x + pad,
      y,
      Math.max(0, rect.width - pad * 2),
      rowH,
      tokens.color.text,
      1,
      rect,
    );
    if (active) {
      ctx.beginPath();
      roundedRect(ctx, rect.x + pad, y + 1, rect.width - pad * 2, rowH - 2, tokens.radius.sm);
      ctx.fillStyle = tokens.color.background;
      ctx.fill();
    }
    const bx = rect.x + tokens.spacing.sm;
    const by = y + rowH / 2 - checkSize / 2;
    ctx.beginPath();
    roundedRect(ctx, bx, by, checkSize, checkSize, 3);
    ctx.fillStyle = active ? tokens.color.accent : tokens.color.background;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = active ? tokens.color.accent : tokens.color.border;
    ctx.stroke();
    if (active) {
      paintSlicerText(
        surface,
        {
          x: bx + checkSize / 2,
          y: y + rowH / 2,
          text: '✓',
          font: fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.bold),
          color: checkColor,
          size: tokens.font.size.small,
          align: 'center',
          baseline: 'middle',
        },
        { background: tokens.color.accent },
      );
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(
      bx + checkSize + tokens.spacing.sm,
      y,
      Math.max(0, rect.width - checkSize - tokens.spacing.sm * 4),
      rowH,
    );
    ctx.clip();
    const fullText = display(opt);
    const budget = Math.max(0, rect.width - checkSize - tokens.spacing.sm * 4);
    const text = ellipsize(fullText, budget, font);
    if (!text && fullText)
      surface.labels?.omit({
        role: 'data-label',
        reason: 'space',
        required: true,
        example: fullText,
        path: '/field',
      });
    paintSlicerText(
      surface,
      {
        x: bx + checkSize + tokens.spacing.sm,
        y: y + rowH / 2,
        text,
        font,
        color: tokens.color.text,
        size: tokens.font.size.base,
        baseline: 'middle',
      },
      {
        background: active ? tokens.color.background : tokens.color.surface,
        fullText,
        budget,
        clip: { x: bx + checkSize + tokens.spacing.sm, y, width: budget, height: rowH },
      },
    );
    ctx.restore();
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
