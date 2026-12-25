/**
 * The scrolling list of options inside a list slicer and a dropdown's menu.
 *
 * Rows are patched in place, which keeps the focused checkbox focused and the list
 * where the user scrolled it. Long lists only mount the rows near the viewport.
 */

import type { ThemeTokens } from '../../theme';
import { makeOptionRow, setOptionSelected } from '../../render/controls';
import type { SlicerOption } from './common';

/** Row height in px. Fixed, so any option's position is known without measuring. */
const ROW_HEIGHT = 30;
/** Above this many options only a window of rows is mounted. */
const WINDOW_LIMIT = 200;
/** Extra rows mounted on each side of the viewport. */
const OVERSCAN = 4;

export interface OptionListConfig {
  tokens: ThemeTokens;
  /** Rows carry a checkbox (multi-select) rather than a tint. */
  checkbox: boolean;
  /** The host is a plain list of checkboxes; a menu gives itself and its rows roles of its own. */
  list?: boolean;
  label(value: unknown): string;
  toggle(option: SlicerOption): void;
  /** Shown when there are no options. */
  emptyText?: string;
  /** Extra per-row attributes; runs whenever the row is shown. */
  decorate?(row: HTMLElement, index: number): void;
}

export interface OptionList {
  show(options: readonly SlicerOption[], selected: ReadonlySet<string>): void;
  /** Scroll option `index` into view. */
  reveal(index: number): void;
}

/** Manage the options inside `host`, a scroll container the caller has styled. */
export function mountOptionList(host: HTMLElement, config: OptionListConfig): OptionList {
  let options: readonly SlicerOption[] = [];
  let selected: ReadonlySet<string> = new Set();
  let rows = new Map<string, HTMLElement>();
  const above = spacer();
  const below = spacer();
  const none = emptyNote(config);

  const render = (): void => {
    // Read before touching the children: emptying a scrolled element resets its position.
    const { scrollTop } = host;
    const height = host.clientHeight || Number.parseFloat(host.style.maxHeight) || 240;
    const windowed = options.length > WINDOW_LIMIT;
    const size = windowed ? Math.ceil(height / ROW_HEIGHT) + OVERSCAN * 2 : options.length;
    const start = Math.max(0, Math.min(options.length - size, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN));
    const end = Math.min(options.length, start + size);
    const next = new Map<string, HTMLElement>();
    for (let i = start; i < end; i++) {
      const option = options[i];
      const row = rows.get(option.key) ?? createRow(config, option);
      row.setAttribute('aria-setsize', String(options.length));
      row.setAttribute('aria-posinset', String(i + 1));
      config.decorate?.(row, i);
      setOptionSelected(row, config.tokens, selected.has(option.key));
      next.set(option.key, row);
    }
    rows = next;
    if (config.list) {
      if (next.size) host.setAttribute('role', 'list');
      else host.removeAttribute('role');
    }
    above.style.height = `${start * ROW_HEIGHT}px`;
    below.style.height = `${(options.length - end) * ROW_HEIGHT}px`;
    place(host, [
      ...(start > 0 ? [above] : []),
      ...next.values(),
      ...(end < options.length ? [below] : []),
      ...(options.length === 0 && none ? [none] : []),
    ]);
  };

  host.addEventListener('scroll', () => {
    if (options.length > WINDOW_LIMIT) render();
  });

  return {
    show(nextOptions, nextSelected) {
      options = nextOptions;
      selected = nextSelected;
      render();
    },
    reveal(index) {
      const padding = Number.parseFloat(host.style.paddingTop) || 0;
      const top = index * ROW_HEIGHT;
      const bottom = top + ROW_HEIGHT + padding * 2;
      if (top < host.scrollTop) host.scrollTop = top;
      else if (bottom > host.scrollTop + host.clientHeight) host.scrollTop = bottom - host.clientHeight;
    },
  };
}

function createRow(config: OptionListConfig, option: SlicerOption): HTMLElement {
  const label = config.label(option.value);
  const row = makeOptionRow(config.tokens, {
    label, selected: false, checkbox: config.checkbox, onToggle: () => config.toggle(option),
  });
  row.title = label;
  Object.assign(row.style, { height: `${ROW_HEIGHT}px`, boxSizing: 'border-box', minWidth: '0' } as Partial<CSSStyleDeclaration>);
  const text = row.querySelector('span');
  if (text) Object.assign(text.style, { minWidth: '0', flex: '1 1 auto' } as Partial<CSSStyleDeclaration>);
  if (!config.list) return row;
  // A label can't say which of how many it is, so an item around it does.
  const item = document.createElement('div');
  item.setAttribute('role', 'listitem');
  item.appendChild(row);
  return item;
}

function spacer(): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function emptyNote({ tokens, emptyText }: OptionListConfig): HTMLElement | null {
  if (!emptyText) return null;
  const note = document.createElement('div');
  note.textContent = emptyText;
  note.style.color = tokens.color.textMuted;
  note.style.padding = `${tokens.spacing.xs}px ${tokens.spacing.sm}px`;
  return note;
}

/** Make `children` the host's children without moving those already in order (moving drops focus). */
function place(host: HTMLElement, children: readonly HTMLElement[]): void {
  const keep = new Set<Node>(children);
  for (const child of [...host.childNodes]) if (!keep.has(child)) child.remove();
  let cursor = host.firstChild;
  for (const child of children) {
    if (child === cursor) cursor = cursor.nextSibling;
    else host.insertBefore(child, cursor);
  }
}
