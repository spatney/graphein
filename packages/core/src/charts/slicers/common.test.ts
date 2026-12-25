import { describe, it, expect } from 'vitest';
import { createSelectionStore } from '../../interaction/store';
import type { RenderContext } from '../index';
import type { BaseSlicerSpec } from '../../spec/types';
import { slicerLabel, slicerSource, slicerChoices, currentValue, publish } from './common';

const base = (over: Partial<BaseSlicerSpec> = {}): BaseSlicerSpec =>
  ({ type: 'dropdown', field: 'region', ...over } as BaseSlicerSpec);

describe('slicer common helpers', () => {

  it('slicerLabel resolves label > title > field', () => {
    expect(slicerLabel(base())).toBe('region');
    expect(slicerLabel(base({ title: 'By region' }))).toBe('By region');
    expect(slicerLabel(base({ title: { text: 'Region' } }))).toBe('Region');
    expect(slicerLabel(base({ label: 'Pick', title: 'X' }))).toBe('Pick');
  });

  it('slicerSource prefers context.sourceData over spec.data', () => {
    const spec = base({ data: [{ region: 'A' }] });
    const ctx = { sourceData: [{ region: 'B' }, { region: 'C' }] } as RenderContext;
    expect(slicerSource(spec, ctx)).toHaveLength(2);
    expect(slicerSource(spec)).toEqual([{ region: 'A' }]);
    expect(slicerSource(base())).toEqual([]);
  });

  const choices = (spec: BaseSlicerSpec, sourceData: Record<string, unknown>[], values: unknown[]) => {
    const store = createSelectionStore({ region: { kind: 'set', field: 'region', values } });
    const { options, selected } = slicerChoices(spec, { store, sourceData });
    return { values: options.map((option) => option.value), selected: options.filter((option) => selected.has(option.key)).map((option) => option.value) };
  };

  it('slicerChoices offers distinct values, and keeps a pick the rows no longer have', () => {
    const rows = [{ region: 'West' }, { region: 'East' }, { region: 'West' }];
    expect(choices(base(), rows, ['East'])).toEqual({ values: ['West', 'East'], selected: ['East'] });
    expect(choices(base(), rows, ['Gone'])).toEqual({ values: ['West', 'East', 'Gone'], selected: ['Gone'] });
  });

  it('slicerChoices recognizes a Date option picked as an ISO string', () => {
    const day = new Date(2024, 0, 15);
    expect(choices(base(), [{ region: new Date(2024, 0, 1) }, { region: day }], ['2024-01-15']).selected).toEqual([day]);
  });

  it('slicerChoices narrows a cascading slicer to the rows left, plus its own pick', () => {
    const rows = ['West', 'East', 'North', 'South'].map((region) => ({ region }));
    const spec = base({ cascade: true, data: [rows[1], rows[3]] });
    expect(choices(spec, rows, ['North'])).toEqual({ values: ['East', 'North', 'South'], selected: ['North'] });
  });

  it('currentValue / publish round-trip through the store', () => {
    const store = createSelectionStore();
    const ctx = { store } as RenderContext;
    const spec = base({ param: 'region' });
    expect(currentValue(spec, ctx)).toBeNull();

    publish(spec, ctx, { kind: 'set', field: 'region', values: ['West'] });
    expect(currentValue(spec, ctx)).toEqual({ kind: 'set', field: 'region', values: ['West'] });
    expect(store.get('region')).not.toBeNull();

    publish(spec, ctx, null);
    expect(currentValue(spec, ctx)).toBeNull();
  });

  it('publish is a no-op without a store', () => {
    expect(() => publish(base(), undefined, null)).not.toThrow();
    expect(() => publish(base(), {} as RenderContext, null)).not.toThrow();
  });
});
