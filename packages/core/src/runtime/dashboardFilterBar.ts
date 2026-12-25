/**
 * The dashboard's active-filter bar: what each active selection means in words, and
 * the row of removable chips showing it in the browser. The headless renderer paints
 * the same words.
 */

import type { ChartSpec, FieldDef, TableColumn } from '../spec/types';
import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import type { SelectionValue } from '../spec/selection';
import { isSlicerType, publishedParams } from '../spec/selectionFields';
import type { SelectionStore } from '../interaction/store';
import { isEmptyValue } from '../interaction/predicate';
import { formatValue, word } from '../format';
import { accentTextColor } from '../render/controls';
import type { ThemeTokens } from '../theme';
import { dateOnlyPeriod } from '../util/calendar';
import { FILTER_CHIP_CLASS } from './dashboardChrome';

export interface ActiveFilter {
  param: string;
  /** Short wording ("Region: West, East, North, +2 more"). */
  text: string;
  /** The same, with every value listed. */
  fullText: string;
}

/** Values listed on a chip before the rest are only counted. */
const MAX_LISTED = 3;

interface FieldInfo {
  label: string;
  format?: string;
}

/** The selections in effect on this page, in view order. Params nobody here declares aren't listed. */
export function activeFilters(spec: DashboardSpec, views: readonly DashboardView[], store: SelectionStore): ActiveFilter[] {
  const sources = new Map<string, ChartSpec | null>();
  for (const view of views) {
    for (const { name } of publishedParams(view.spec, spec.data)) if (!sources.has(name)) sources.set(name, view.spec);
  }
  for (const { name } of spec.params ?? []) if (!sources.has(name)) sources.set(name, null);
  return [...sources].flatMap(([param, source]) => {
    const value = store.get(param);
    if (!value || isEmptyValue(value)) return [];
    const specs = [...(source ? [source] : []), ...views.map((view) => view.spec)];
    const infoOf = (field: string): FieldInfo => fieldInfo(field, specs);
    return [{ param, text: describe(value, infoOf, MAX_LISTED), fullText: describe(value, infoOf, Infinity) }];
  });
}

/** How the page itself names and formats a field, asking the selection's source first. */
function fieldInfo(field: string, specs: readonly ChartSpec[]): FieldInfo {
  let label: string | undefined;
  let format: string | undefined;
  for (const spec of specs) {
    for (const def of fieldDefs(spec)) {
      if (def.field !== field) continue;
      label ??= def.title;
      format ??= def.format;
    }
  }
  return { label: label ?? readableName(field), format };
}

function fieldDefs(spec: ChartSpec): Array<Pick<FieldDef, 'field' | 'title' | 'format'>> {
  if (isSlicerType(spec.type)) {
    const slicer = spec as ChartSpec & { field: string; label?: string; format?: string };
    const title = typeof slicer.title === 'string' ? slicer.title : slicer.title?.text;
    return [{ field: slicer.field, title: slicer.label ?? title, format: slicer.format }];
  }
  const { encoding, columns } = spec as { encoding?: Record<string, FieldDef | undefined>; columns?: Array<string | TableColumn> };
  return [
    ...Object.values(encoding ?? {}).filter((def): def is FieldDef => typeof def?.field === 'string'),
    ...(columns ?? []).filter((column): column is TableColumn => typeof column === 'object'),
  ];
}

/** `order_date` and `orderDate` both read "Order date". */
function readableName(field: string): string {
  const words = field.replace(/[._-]+/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').trim().split(/\s+/);
  const text = words.map((word) => (word === word.toUpperCase() ? word : word.toLowerCase())).join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function describe(value: SelectionValue, infoOf: (field: string) => FieldInfo, limit: number): string {
  if (value.kind === 'point') {
    const infos = value.fields.map(infoOf);
    const cells = value.tuples.map((tuple) => tuple.map((item, i) => display(item, infos[i]?.format)));
    if (infos.length > 1 && cells.length === 1) return infos.map(({ label }, i) => `${label}: ${cells[0][i]}`).join(' · ');
    return `${infos.map(({ label }) => label).join(' / ')}: ${listed(cells.map((cell) => cell.join(' / ')), limit)}`;
  }
  const { label, format } = infoOf(value.field);
  if (value.kind === 'set') return `${label}: ${listed(value.values.map((item) => display(item, format)), limit)}`;
  if (value.kind === 'text') return `${label}: “${value.query.trim()}”`;
  const { min, max } = value;
  if (min == null) return `${label}: ≤ ${display(max, format)}`;
  return max == null ? `${label}: ≥ ${display(min, format)}` : `${label}: ${display(min, format)} – ${display(max, format)}`;
}

function display(value: unknown, format?: string): string {
  const day = typeof value === 'string' ? dateOnlyPeriod(value) : null;
  return formatValue(day?.unit === 'day' ? day.start : value, format) || word('(blank)');
}

function listed(items: readonly string[], limit: number): string {
  // "+1 more" takes the room of the item it hides.
  if (items.length <= limit + 1) return items.join(', ');
  return `${items.slice(0, limit).join(', ')}, ${word('+{n} more', { n: items.length - limit })}`;
}

/** A row of chips, one per active filter, each a button that removes it. Hidden when there is none. */
export class FilterBar {
  readonly el: HTMLElement;
  private readonly chips = new Map<string, HTMLButtonElement>();
  private readonly clearAll: HTMLButtonElement;

  constructor(
    private readonly tokens: ThemeTokens,
    private readonly clear: (params: string[]) => void,
  ) {
    this.el = document.createElement('div');
    this.el.setAttribute('role', 'group');
    this.el.setAttribute('aria-label', word('Active filters'));
    Object.assign(this.el.style, {
      display: 'none', flexWrap: 'wrap', alignItems: 'center', gap: `${tokens.spacing.xs}px ${tokens.spacing.sm}px`,
      padding: `0 ${tokens.spacing.xs}px`,
    } as Partial<CSSStyleDeclaration>);
    this.clearAll = this.button(word('Clear all'), () => this.clear([...this.chips.keys()]));
    Object.assign(this.clearAll.style, { border: '0', background: 'transparent', color: accentTextColor(tokens), padding: '0' } as Partial<CSSStyleDeclaration>);
    this.el.appendChild(this.clearAll);
  }

  /** The elements showing text, for the render report. */
  get labels(): HTMLElement[] {
    return [...this.chips.values()].map((chip) => chip.firstElementChild as HTMLElement);
  }

  show(filters: readonly ActiveFilter[]): void {
    const order = [...this.chips.values(), this.clearAll];
    const focused = order.indexOf(document.activeElement as HTMLButtonElement);
    for (const [param, chip] of this.chips) {
      if (filters.some((filter) => filter.param === param)) continue;
      chip.remove();
      this.chips.delete(param);
    }
    for (const { param, text, fullText } of filters) {
      const chip = this.chips.get(param) ?? this.addChip(param);
      (chip.firstElementChild as HTMLElement).textContent = text;
      chip.title = fullText;
      chip.setAttribute('aria-label', word('Remove filter {name}', { name: fullText }));
    }
    this.el.style.display = filters.length ? 'flex' : 'none';
    if (focused >= 0 && !order[focused].isConnected) this.focusNear(focused);
    else if (focused >= 0 && !filters.length) this.focusNear(0);
  }

  /** Removing a chip removes the focus with it; pass it on to a neighbour, or to the page when none is left. */
  private focusNear(index: number): void {
    const chips = [...this.chips.values()];
    const target = chips[Math.min(index, chips.length - 1)] ?? this.el.parentElement;
    if (target === this.el.parentElement) target?.setAttribute('tabindex', '-1');
    target?.focus({ preventScroll: true });
  }

  private addChip(param: string): HTMLButtonElement {
    const { color, spacing } = this.tokens;
    const chip = this.button('', () => this.clear([param]));
    const text = document.createElement('span');
    Object.assign(text.style, { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as Partial<CSSStyleDeclaration>);
    const cross = document.createElement('span');
    cross.setAttribute('aria-hidden', 'true');
    cross.textContent = '×';
    cross.style.color = color.textMuted;
    chip.replaceChildren(text, cross);
    Object.assign(chip.style, {
      display: 'inline-flex', alignItems: 'center', gap: `${spacing.xs}px`, maxWidth: '100%', minWidth: '0',
      border: `1px solid ${color.border}`, borderRadius: '999px', background: color.surface, color: color.text,
      padding: `${spacing.xs}px ${spacing.sm}px`,
    } as Partial<CSSStyleDeclaration>);
    this.chips.set(param, chip);
    this.el.insertBefore(chip, this.clearAll);
    return chip;
  }

  private button(label: string, onClick: () => void): HTMLButtonElement {
    const { font } = this.tokens;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = FILTER_CHIP_CLASS;
    button.textContent = label;
    Object.assign(button.style, {
      appearance: 'none', cursor: 'pointer', font: `${font.weight.medium} ${font.size.small}px ${font.family}`,
    } as Partial<CSSStyleDeclaration>);
    button.addEventListener('click', onClick);
    return button;
  }
}
