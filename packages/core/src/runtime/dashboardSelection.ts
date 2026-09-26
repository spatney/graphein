import type { SelectionValue } from '../spec/selection';
import type { SelectionListener, SelectionStore } from '../interaction/store';
import { DASHBOARD_SOURCE_CLASS } from './dashboardChrome';

/** Dashboard-facing selection bus that defers child chart notifications. */
export type CoalescedSelectionStore = SelectionStore & { flush(): void; destroy(): void };

/** Is a resolved selection value visually active enough to mark a source card? */
export function selectionIsActive(value: SelectionValue | null | unknown): boolean {
  if (value == null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value !== 'object') return true;
  const v = value as Partial<SelectionValue>;
  if (v.kind === 'point') return Array.isArray(v.tuples) && v.tuples.length > 0;
  if (v.kind === 'set') return Array.isArray(v.values) && v.values.length > 0;
  if (v.kind === 'range') return v.min != null || v.max != null;
  if (v.kind === 'text') return typeof v.query === 'string' && v.query.length > 0;
  return true;
}

/**
 * Wrap a selection store so dashboard children redraw at most once per microtask
 * while `getSelection()`/`report()` stay synchronous: public dashboard setters
 * flush immediately, ordinary store broadcasts coalesce.
 */
export function coalescedStore(base: SelectionStore): CoalescedSelectionStore {
  const listeners = new Set<SelectionListener>();
  const pending = new Map<string, SelectionValue | null>();
  let queued = false;
  const flush = (): void => {
    if (pending.size === 0) return;
    queued = false;
    const batch = [...pending];
    pending.clear();
    for (const [name, value] of batch) {
      for (const listener of [...listeners]) listener(name, value);
    }
  };
  const schedule = (name: string, value: SelectionValue | null): void => {
    pending.set(name, value);
    if (queued) return;
    queued = true;
    queueMicrotask(flush);
  };
  const unsubscribe = base.subscribe(schedule);
  return {
    get: (name) => base.get(name),
    set: (name, value) => base.set(name, value),
    clear: (name) => base.clear(name),
    all: () => base.all(),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush,
    destroy() {
      unsubscribe();
      pending.clear();
      listeners.clear();
    },
  };
}

/** Tracks every card that can publish a param so active source styling is not one-to-one. */
export class SourceCellRegistry {
  private cells = new Map<string, Set<HTMLElement>>();

  clear(): void {
    this.cells = new Map();
  }

  add(name: string, cell: HTMLElement, value: SelectionValue | null): void {
    const cells = this.cells.get(name) ?? new Set<HTMLElement>();
    cells.add(cell);
    this.cells.set(name, cells);
    this.sync(name, value);
  }

  sync(name: string, value: SelectionValue | null): void {
    const cells = this.cells.get(name);
    if (!cells) return;
    for (const cell of cells) cell.classList.toggle(DASHBOARD_SOURCE_CLASS, selectionIsActive(value));
  }
}
