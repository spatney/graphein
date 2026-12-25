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
import type { RenderContext } from '../index';
import { accentTextColor, makeTextInput } from '../../render/controls';
import { ellipsize, fontString } from '../../render/text';
import { roundedRect } from '../../shape';
import { formatValue, inLocale, word } from '../../format';
import { parseColor, readableTextColor, rgbaToCss } from '../../color';
import { drawSlicerLabel, optionMatches, paintSlicerText, slicerChoices, slicerLabel, type SlicerChoices, type SlicerOption } from './common';
import { choiceReader, drawSlicer, type SlicerMount, type SlicerWidget } from './control';
import { mountOptionList } from './optionList';

const DEFAULT_SEARCH_THRESHOLD = 8;
/** The least that shows an option under the toolbar, in px. */
const CONTROL_HEIGHT = 64;

export function drawList(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  surface.evidence?.begin('control');
  const s = spec as ListSlicerSpec;
  if (surface.headless) drawListCanvas(surface, s, tokens, size, context);
  else drawSlicer({ surface, spec: s, tokens, size, context }, CONTROL_HEIGHT, buildList);
}

const display = (value: unknown): string => formatValue(value, undefined) || '—';

function buildList({ frame, shell, publish }: SlicerMount<ListSlicerSpec>): SlicerWidget<ListSlicerSpec> {
  const { spec, tokens } = frame;
  const readChoices = choiceReader();
  const label = inLocale(display);
  let choices: SlicerChoices = { options: [], selected: new Set() };
  const scroller = document.createElement('div');
  Object.assign(scroller.style, {
    flex: '1 1 auto',
    minHeight: '0',
    minWidth: '0',
    overflowY: 'auto',
    border: `1px solid ${tokens.color.border}`,
    borderRadius: `${tokens.radius.md}px`,
    padding: `${tokens.spacing.xs}px`,
  } as Partial<CSSStyleDeclaration>);

  const search = makeTextInput(tokens, { type: 'search', placeholder: word('Filter…') });
  search.setAttribute('aria-label', word('Filter {name} options', { name: slicerLabel(spec) }));
  search.style.flex = '0 0 auto';
  search.addEventListener('input', () => refresh());

  const matching = (): SlicerOption[] => {
    const query = search.value.trim();
    return query ? choices.options.filter((option) => optionMatches(label(option.value), query)) : choices.options;
  };
  /** Publish `change` applied to the selected keys. */
  const select = (change: (keys: Set<string>) => void): void => {
    const keys = new Set(choices.selected);
    change(keys);
    choices = { ...choices, selected: keys };
    const values = choices.options.filter((option) => keys.has(option.key)).map((option) => option.value);
    publish(values.length ? { kind: 'set', field: spec.field, values } : null);
    refresh();
  };

  const list = mountOptionList(scroller, {
    tokens, checkbox: true, list: true, label, emptyText: word('No matches'),
    toggle: ({ key }) => select((keys) => {
      if (!keys.delete(key)) keys.add(key);
    }),
  });
  const toolbar = spec.selectAll === false || shell.space < CONTROL_HEIGHT ? null : makeToolbar(tokens, {
    all: () => select((keys) => {
      for (const { key } of matching()) keys.add(key);
    }),
    none: () => select((keys) => {
      for (const { key } of matching()) keys.delete(key);
    }),
  });
  if (toolbar) shell.body.appendChild(toolbar.el);
  shell.body.appendChild(scroller);

  const refresh = inLocale(() => {
    const { options, selected } = choices;
    const searchable = options.length > (spec.searchThreshold ?? DEFAULT_SEARCH_THRESHOLD) || search.value !== '';
    if (searchable && !search.parentNode) shell.body.prepend(search);
    else if (!searchable) search.remove();
    toolbar?.setCount(selected.size);
    shell.setClear(selected.size ? () => select((keys) => keys.clear()) : null);
    list.show(matching(), selected);
  });

  return {
    sync(next) {
      choices = readChoices(next.spec, next.context);
      refresh();
    },
    controls: () => (matching().length ? [...scroller.children].filter((el) => el.getAttribute('aria-hidden') !== 'true') as HTMLElement[] : []),
    scroller,
  };
}

function makeToolbar(tokens: ThemeTokens, on: { all(): void; none(): void }): { el: HTMLElement; setCount(count: number): void } {
  const el = document.createElement('div');
  Object.assign(el.style, {
    display: 'flex',
    gap: `${tokens.spacing.md}px`,
    flex: '0 0 auto',
    font: fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.medium),
  } as Partial<CSSStyleDeclaration>);
  const link = (label: string, onClick: () => void): void => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    Object.assign(button.style, {
      appearance: 'none', border: 'none', background: 'transparent',
      color: accentTextColor(tokens), cursor: 'pointer', padding: '0', font: 'inherit',
    } as Partial<CSSStyleDeclaration>);
    button.addEventListener('click', onClick);
    el.appendChild(button);
  };
  link(word('Select all'), on.all);
  link(word('Clear'), on.none);
  const count = document.createElement('span');
  count.style.marginLeft = 'auto';
  count.style.color = tokens.color.textMuted;
  el.appendChild(count);
  return {
    el,
    setCount(selected) {
      count.textContent = selected ? word('{n} selected', { n: selected }) : '';
    },
  };
}
function drawListCanvas(
  surface: Surface,
  s: ListSlicerSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  const ctx = surface.marks.ctx;
  const rect = drawSlicerLabel(surface, s, tokens, size, CONTROL_HEIGHT);
  const { options, selected } = slicerChoices(s, context);
  const rowH = Math.max(24, tokens.font.size.base + tokens.spacing.sm + 2);
  const pad = tokens.spacing.xs;
  const capacity = Math.max(0, Math.floor((rect.height - pad * 2) / rowH));
  const cueHeight =
    options.length > capacity ? Math.ceil(tokens.font.size.small * 1.2) + pad * 2 : 0;
  const visibleRows = Math.max(0, Math.floor((rect.height - pad * 2 - cueHeight) / rowH));
  surface.labels?.omit({
    role: 'data-label',
    reason: 'static-viewport',
    required: cueHeight === 0,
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
    paintListCanvasRow({ surface, tokens, rect, rowH, pad, checkSize, checkColor, font, opt: opt.value, index: i, active: selected.has(opt.key), display });
  });
  if (options.length > visibleRows) {
    paintSlicerText(
      surface,
      {
        x: rect.x + rect.width - tokens.spacing.sm,
        y: rect.y + rect.height - tokens.spacing.xs,
        text: word('+{n} more', { n: options.length - visibleRows }),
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
