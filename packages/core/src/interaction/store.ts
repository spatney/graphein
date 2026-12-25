/**
 * SelectionStore — the dependency-free bus that links interactive visuals.
 *
 * It holds the current {@link SelectionValue} for every named param and notifies
 * subscribers when one changes. Visuals **publish** to params they define (click,
 * brush, slicer change) and **subscribe** to params they consume (re-resolve
 * highlight/filter, redraw). A single store shared across `render()` calls links
 * independently-mounted charts; a `DashboardSpec` owns one internally.
 *
 * The store is deliberately "dumb": toggle/accumulate logic lives in the visual
 * that computes the next value. Change detection uses a structural compare so a
 * no-op `set` doesn't trigger redundant redraws.
 */

import type { SelectionDef, SelectionValue } from '../spec/selection';

/** Notified after a param's value changes. */
export type SelectionListener = (name: string, value: SelectionValue | null) => void;

export interface SelectionStore {
  /** Current value for `name`, or `null` if unset/empty. */
  get(name: string): SelectionValue | null;
  /** Replace `name`'s value; no-ops (and skips notifying) if unchanged. */
  set(name: string, value: SelectionValue | null): void;
  /** Clear one param, or all params when `name` is omitted. */
  clear(name?: string): void;
  /** A snapshot of every param's current value. */
  all(): Record<string, SelectionValue | null>;
  /** Defer notifications inside `fn`, emitting each changed param once after it returns. */
  batch?<T>(fn: () => T): T;
  /**
   * Record how a param is declared, so visuals that consume it know what an empty
   * selection means (`empty: 'none'`). Visuals call this for the params they publish.
   */
  define?(name: string, def: SelectionDef): void;
  /** The declaration last recorded for `name`. */
  definition?(name: string): SelectionDef | undefined;
  /** Subscribe to changes; returns an unsubscribe function. */
  subscribe(listener: SelectionListener): () => void;
}

export function sameValue(a: SelectionValue | null, b: SelectionValue | null): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  return JSON.stringify(a) === JSON.stringify(b);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function freezeSelection(value: SelectionValue | null): SelectionValue | null {
  return value == null ? null : deepFreeze(value);
}

function asyncRethrow(error: unknown): void {
  const thrower = (): void => { throw error; };
  if (typeof queueMicrotask === 'function') queueMicrotask(thrower);
  else setTimeout(thrower, 0);
}

export function createSelectionStore(
  initial?: Record<string, SelectionValue | null>,
): SelectionStore {
  const values = new Map<string, SelectionValue | null>();
  if (initial) {
    for (const [k, v] of Object.entries(initial)) values.set(k, freezeSelection(v ?? null));
  }
  const listeners = new Set<SelectionListener>();
  const definitions = new Map<string, SelectionDef>();
  let batchDepth = 0;
  const pending = new Map<string, SelectionValue | null>();

  const emit = (name: string, value: SelectionValue | null): void => {
    if (batchDepth > 0) {
      pending.set(name, value);
      return;
    }
    let firstError: unknown;
    for (const listener of [...listeners]) {
      try {
        listener(name, value);
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError !== undefined) asyncRethrow(firstError);
  };

  const flush = (): void => {
    if (batchDepth > 0 || pending.size === 0) return;
    const changes = [...pending];
    pending.clear();
    for (const [name, value] of changes) emit(name, value);
  };

  const batch = <T>(fn: () => T): T => {
    batchDepth++;
    try {
      return fn();
    } finally {
      batchDepth--;
      flush();
    }
  };

  return {
    get(name) {
      return values.get(name) ?? null;
    },
    set(name, value) {
      const next = freezeSelection(value ?? null);
      if (sameValue(values.get(name) ?? null, next)) return;
      values.set(name, next);
      emit(name, next);
    },
    clear(name) {
      if (name === undefined) {
        batch(() => {
          for (const key of [...values.keys()]) {
            if ((values.get(key) ?? null) === null) continue;
            values.set(key, null);
            emit(key, null);
          }
        });
        return;
      }
      if ((values.get(name) ?? null) === null) return;
      values.set(name, null);
      emit(name, null);
    },
    all() {
      return Object.freeze(Object.fromEntries(values));
    },
    batch,
    define(name, def) {
      const before = definitions.get(name)?.empty ?? 'all';
      definitions.set(name, def);
      // A consumer that drew first read the still-empty param with the other meaning.
      if ((def.empty ?? 'all') !== before) emit(name, values.get(name) ?? null);
    },
    definition: (name) => definitions.get(name),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
