import { describe, expect, it, vi } from 'vitest';
import type { SelectionValue } from '../spec/selection';
import { createSelectionStore } from './store';

const east: SelectionValue = { kind: 'set', field: 'region', values: ['East'] };
const west: SelectionValue = { kind: 'set', field: 'region', values: ['West'] };

describe('createSelectionStore', () => {
  it('stores and reads values by name', () => {
    const store = createSelectionStore();
    expect(store.get('sel')).toBeNull();
    store.set('sel', east);
    expect(store.get('sel')).toEqual(east);
  });

  it('seeds from initial values', () => {
    const store = createSelectionStore({ sel: east });
    expect(store.get('sel')).toEqual(east);
  });

  it('notifies subscribers on change', () => {
    const store = createSelectionStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set('sel', east);
    expect(listener).toHaveBeenCalledWith('sel', east);
  });

  it('skips notifying when the value is structurally unchanged', () => {
    const store = createSelectionStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set('sel', east);
    store.set('sel', { kind: 'set', field: 'region', values: ['East'] });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('clears a single param and notifies', () => {
    const store = createSelectionStore({ sel: east });
    const listener = vi.fn();
    store.subscribe(listener);
    store.clear('sel');
    expect(store.get('sel')).toBeNull();
    expect(listener).toHaveBeenCalledWith('sel', null);
    listener.mockClear();
    store.clear('sel'); // already null → no-op
    expect(listener).not.toHaveBeenCalled();
  });

  it('clears all params', () => {
    const store = createSelectionStore({ a: east, b: west });
    const listener = vi.fn();
    store.subscribe(listener);
    store.clear();
    expect(store.all()).toEqual({ a: null, b: null });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('unsubscribes', () => {
    const store = createSelectionStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    off();
    store.set('sel', east);
    expect(listener).not.toHaveBeenCalled();
  });

  it('isolates throwing listeners and rethrows the first error asynchronously', () => {
    const store = createSelectionStore();
    const error = new Error('listener failed');
    const queued: (() => void)[] = [];
    vi.stubGlobal('queueMicrotask', (cb: () => void) => {
      queued.push(cb);
    });
    const throwing = vi.fn(() => { throw error; });
    const after = vi.fn();
    store.subscribe(throwing);
    store.subscribe(after);

    expect(() => store.set('sel', east)).not.toThrow();
    expect(after).toHaveBeenCalledWith('sel', east);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toThrow(error);
  });

  it('freezes stored values and snapshots so callers cannot mutate state silently', () => {
    const store = createSelectionStore();
    store.set('sel', { kind: 'set', field: 'region', values: ['East'] });
    const value = store.get('sel')!;
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen((value as { values: unknown[] }).values)).toBe(true);
    expect(() => ((value as { values: unknown[] }).values.push('West'))).toThrow();
    expect(store.get('sel')).toEqual({ kind: 'set', field: 'region', values: ['East'] });

    const snapshot = store.all();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(() => ((snapshot as Record<string, SelectionValue | null>).other = west)).toThrow();
    expect(store.all()).toEqual({ sel: east });
  });

  it('batches changes and emits the last value per param after the batch returns', () => {
    const store = createSelectionStore({ a: east, b: west });
    const listener = vi.fn();
    store.subscribe(listener);

    const result = store.batch!(() => {
      store.set('a', west);
      store.set('a', east);
      store.clear('b');
      expect(listener).not.toHaveBeenCalled();
      return 42;
    });

    expect(result).toBe(42);
    expect(listener.mock.calls).toEqual([
      ['a', east],
      ['b', null],
    ]);
  });
});
