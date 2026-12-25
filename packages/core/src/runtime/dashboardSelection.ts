import type { SelectionValue } from '../spec/selection';
import type { SelectionListener, SelectionStore } from '../interaction/store';
import { isEmptyValue } from '../interaction/predicate';
import { DASHBOARD_SOURCE_CLASS } from './dashboardChrome';

/** Dashboard-facing selection bus that defers child chart notifications. */
export type CoalescedSelectionStore = SelectionStore & { flush(): void; destroy(): void };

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
    batch: (fn) => (base.batch ? base.batch(fn) : fn()),
    define: (name, def) => base.define?.(name, def),
    definition: (name) => base.definition?.(name),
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

/** Marks the cards whose own selection is currently shaping the page. */
export class SourceCellRegistry {
  private readonly params = new Map<HTMLElement, readonly string[]>();

  constructor(private readonly store: SelectionStore) {}

  clear(): void {
    this.params.clear();
  }

  /** Declare every param `cell` publishes. */
  set(cell: HTMLElement, params: readonly string[]): void {
    this.params.set(cell, params);
    this.mark(cell, params);
  }

  sync(name: string): void {
    for (const [cell, params] of this.params) if (params.includes(name)) this.mark(cell, params);
  }

  private mark(cell: HTMLElement, params: readonly string[]): void {
    cell.classList.toggle(DASHBOARD_SOURCE_CLASS, params.some((param) => !isEmptyValue(this.store.get(param))));
  }
}
