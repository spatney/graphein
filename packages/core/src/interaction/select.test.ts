import { describe, expect, it } from 'vitest';
import { createSelectionStore } from './store';
import {
  applyPick,
  publishPick,
  resolveEmphasis,
  resolveFilterValues,
  dependentParams,
  setSelections,
  type SelectConfig,
} from './select';
import type { PointSelection, SelectionDef } from '../spec/selection';

const pointDef: SelectionDef = { type: 'point' };

function cfg(def: SelectionDef = pointDef): SelectConfig {
  return { store: createSelectionStore(), param: 'sel', def };
}

function pt(...values: unknown[]): PointSelection {
  return { kind: 'point', fields: ['cat'], tuples: values.map((v) => [v]) };
}

describe('applyPick — point toggle semantics', () => {
  it('sets a selection on first pick', () => {
    const c = cfg();
    applyPick(c, pt('A'));
    expect(c.store.get('sel')).toEqual(pt('A'));
  });

  it('toggles the same pick off (clears to null)', () => {
    const c = cfg();
    applyPick(c, pt('A'));
    applyPick(c, pt('A'));
    expect(c.store.get('sel')).toBeNull();
  });

  it('accumulates distinct picks', () => {
    const c = cfg();
    applyPick(c, pt('A'));
    applyPick(c, pt('B'));
    expect(c.store.get('sel')).toEqual(pt('A', 'B'));
  });

  it('removes one tuple of a multi-selection on re-pick', () => {
    const c = cfg();
    applyPick(c, pt('A'));
    applyPick(c, pt('B'));
    applyPick(c, pt('A'));
    expect(c.store.get('sel')).toEqual(pt('B'));
  });

  it('adds or removes a pick of several tuples as a whole', () => {
    const c = cfg();
    applyPick(c, pt('A', 'B'));
    applyPick(c, pt('B', 'C'));
    expect(c.store.get('sel')).toEqual(pt('A', 'B', 'C'));
    applyPick(c, pt('B', 'C'));
    expect(c.store.get('sel')).toEqual(pt('A'));
  });

  it('replaces (no toggle) when toggle is false', () => {
    const c = cfg({ type: 'point', toggle: false });
    applyPick(c, pt('A'));
    applyPick(c, pt('B'));
    expect(c.store.get('sel')).toEqual(pt('B'));
  });

  it('a null pick clears the selection', () => {
    const c = cfg();
    applyPick(c, pt('A'));
    applyPick(c, null);
    expect(c.store.get('sel')).toBeNull();
  });
});

describe('applyPick — declared fields', () => {
  const pick: PointSelection = { kind: 'point', fields: ['month', 'region'], tuples: [['Jan', 'West']] };

  it('widens a pick to the declared fields', () => {
    const c = cfg({ type: 'point', fields: ['region'] });
    applyPick(c, pick);
    expect(c.store.get('sel')).toEqual({ kind: 'point', fields: ['region'], tuples: [['West']] });
  });

  it('reads fields the chart does not encode from the rows under the mark, and toggles them as one', () => {
    const rows = [
      { month: 'Jan', region: 'West', store: 'A' }, { month: 'Jan', region: 'West', store: 'B' }, { month: 'Feb', region: 'West', store: 'C' },
    ];
    const c = { ...cfg({ type: 'point', fields: ['store'] }), rows };
    applyPick(c, pick);
    expect(c.store.get('sel')).toEqual({ kind: 'point', fields: ['store'], tuples: [['A'], ['B']] });
    applyPick(c, pick);
    expect(c.store.get('sel')).toBeNull();
  });

  it('keeps a pick of fewer levels than declared', () => {
    const c = cfg({ type: 'point', fields: ['region', 'product'] });
    applyPick(c, { kind: 'point', fields: ['region'], tuples: [['West']] });
    expect(c.store.get('sel')).toMatchObject({ fields: ['region'] });
  });

  it('publishes one click to every param as a single change', () => {
    const store = createSelectionStore();
    const seen: string[] = [];
    store.subscribe((name) => seen.push(`${name}:${Object.values(store.all()).filter(Boolean).length}`));
    publishPick(store, [
      { name: 'byRegion', select: { type: 'point', fields: ['region'] } }, { name: 'byMonth', select: { type: 'point', fields: ['month'] } },
    ], () => pick);
    expect(store.all()).toMatchObject({ byRegion: { tuples: [['West']] }, byMonth: { tuples: [['Jan']] } });
    expect(seen).toEqual(['byRegion:2', 'byMonth:2']);
  });
});

describe('setSelections', () => {
  it('shapes bare values, clears with null and leaves other params alone', () => {
    const store = createSelectionStore({ old: pt('A'), kept: pt('B') });
    const shapes = { region: 'set', sales: 'range', name: 'text' } as Record<string, 'set' | 'range' | 'text'>;
    setSelections(store, { region: ['West'], sales: [10, 50], name: ['ada'], old: null, empty: [] }, (name) => ({ kind: shapes[name] ?? 'set', field: name }));
    expect(store.all()).toEqual({
      region: { kind: 'set', field: 'region', values: ['West'] }, sales: { kind: 'range', field: 'sales', min: 10, max: 50 },
      name: { kind: 'text', field: 'name', query: 'ada' }, old: null, kept: pt('B'),
    });
  });
});

describe('applyPick — non-point replaces', () => {
  it('clears a bin that is clicked again', () => {
    const c = cfg();
    applyPick(c, { kind: 'range', field: 'x', min: 0, max: 5 });
    applyPick(c, { kind: 'range', field: 'x', min: 0, max: 5 });
    expect(c.store.get('sel')).toBeNull();
  });

  it('replaces a range value', () => {
    const c = cfg({ type: 'interval' });
    applyPick(c, { kind: 'range', field: 'x', min: 0, max: 5 });
    applyPick(c, { kind: 'range', field: 'x', min: 2, max: 9 });
    expect(c.store.get('sel')).toEqual({ kind: 'range', field: 'x', min: 2, max: 9 });
  });
});

describe('resolveEmphasis', () => {
  it('returns null when there is no highlight or store', () => {
    const store = createSelectionStore();
    expect(resolveEmphasis(undefined, store)).toBeNull();
    expect(resolveEmphasis({ param: 'sel' }, undefined)).toBeNull();
  });

  it('returns null when the referenced param is empty', () => {
    const store = createSelectionStore();
    expect(resolveEmphasis({ param: 'sel' }, store)).toBeNull();
  });

  it('ignores a selection on a column the rows do not have', () => {
    const store = createSelectionStore({ sel: pt('A') });
    expect(resolveEmphasis({ param: 'sel' }, store, 0.2, [{ other: 1 }])).toBeNull();
    expect(resolveEmphasis({ param: 'sel' }, store, 0.2, [{ cat: 'B' }])).not.toBeNull();
  });

  it('matches rows in the selection and dims the rest', () => {
    const store = createSelectionStore();
    store.set('sel', pt('A'));
    const e = resolveEmphasis({ param: 'sel' }, store, 0.2);
    expect(e).not.toBeNull();
    expect(e!.match({ cat: 'A' })).toBe(true);
    expect(e!.match({ cat: 'B' })).toBe(false);
    expect(e!.dim).toBe(0.2);
  });
});

describe('resolveFilterValues', () => {
  it('reads param clauses from the store and skips empty ones', () => {
    const store = createSelectionStore();
    store.set('a', pt('X'));
    const values = resolveFilterValues([{ param: 'a' }, { param: 'missing' }], store);
    expect(values).toEqual([pt('X')]);
  });

  it('converts literal predicates to selection values', () => {
    const values = resolveFilterValues([{ field: 'n', range: [1, 10] }], undefined);
    expect(values).toEqual([{ kind: 'range', field: 'n', min: 1, max: 10 }]);
  });
});

describe('dependentParams', () => {
  it('collects own params, the highlight param, and filter params', () => {
    const deps = dependentParams({ param: 'h' }, [{ param: 'f' }, { field: 'x', equals: 1 }], ['own']);
    expect([...deps].sort()).toEqual(['f', 'h', 'own']);
  });
});
