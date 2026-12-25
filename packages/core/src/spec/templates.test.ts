import { describe, expect, it } from 'vitest';
import { CHART_TYPES, type ChartType } from './types';
import { listChartTypes, starterSpec } from './templates';
import { validateSpec } from './validate';

describe('starterSpec', () => {
  it('returns a zero-error valid starter for every listed chart type', () => {
    for (const info of listChartTypes()) {
      const result = validateSpec(starterSpec(info.type));
      expect(result.errors, info.type).toEqual([]);
      expect(result.valid, info.type).toBe(true);
    }
  });

  it('returns independent copies', () => {
    const first = starterSpec('bar');
    const second = starterSpec('bar');

    first.title = 'Changed';

    expect(second.title).toBe('Sales by region');
  });
});

describe('listChartTypes', () => {
  it('covers the full ChartType union exported by types.ts', () => {
    const infos = listChartTypes();
    const listedTypes: ChartType[] = infos.map((info) => info.type);

    expect([...listedTypes].sort()).toEqual([...CHART_TYPES].sort());
    expect(new Set(listedTypes).size).toBe(CHART_TYPES.length);
  });

  it('includes metadata and valid example specs for every chart type', () => {
    for (const info of listChartTypes()) {
      const result = validateSpec(info.example);

      expect(info.purpose.length, info.type).toBeGreaterThan(0);
      expect(Array.isArray(info.requiredChannels), info.type).toBe(true);
      expect(info.example.type).toBe(info.type);
      expect(result.errors, info.type).toEqual([]);
      expect(result.valid, info.type).toBe(true);
    }
  });

  it.each([
    ['kpi', ['value']],
    ['gauge', ['value', 'max']],
    ['bullet', ['value']],
    ['matrix', ['rows', 'values']],
    ['combo', ['x', 'layers[].mark', 'layers[].encoding.y']],
  ])('names the parts a %s cannot do without', (type, expected) => {
    type Node = Record<string, unknown>;
    for (const { requiredChannels, example } of listChartTypes().filter((info) => info.type === type)) {
      expect(requiredChannels).toEqual(expected);
      for (const channel of requiredChannels) {
        const spec = structuredClone(example) as unknown as Node;
        const path = (channel in spec || channel.includes('[]') ? channel : `encoding.${channel}`).replace('[]', '.0').split('.');
        const last = path.pop()!;
        const owner = path.reduce((node, key) => node[key] as Node, spec);
        expect(owner[last], channel).toBeDefined();
        delete owner[last];
        expect(validateSpec(spec).valid, channel).toBe(false);
      }
    }
  });

  it('covers every registered type with machine-readable field roles and honest aggregation', () => {
    for (const { type, capabilities } of listChartTypes()) {
      expect(capabilities.fieldRoles.length, type).toBeGreaterThan(0);
      expect(capabilities.requirements.length, type).toBeGreaterThan(0);
      expect(capabilities.cardinality.length, type).toBeGreaterThan(0);
      expect(capabilities.aggregation.caveats.length, type).toBeGreaterThan(0);
      expect(capabilities.features, type).toContain('transform');
      for (const field of capabilities.fieldRoles) {
        expect(field.path.length, type).toBeGreaterThan(0);
        expect(field.types.length, type).toBeGreaterThan(0);
      }
    }
    const info = new Map(listChartTypes().map((item) => [item.type, item.capabilities]));
    expect(info.get('bar')?.aggregation.mode).toBe('rows');
    expect(info.get('pie')?.aggregation).toMatchObject({ mode: 'aggregate', defaultOp: 'sum', operationPath: 'encoding.theta.aggregate' });
    expect(info.get('treemap')?.aggregation).toMatchObject({ mode: 'aggregate', defaultOp: 'sum' });
    expect(info.get('calendarHeatmap')?.aggregation.defaultOp).toBe('sum');
    expect(info.get('slope')?.aggregation).toMatchObject({ mode: 'lookup', defaultOp: 'first' });
    expect(info.get('heatmap')?.aggregation).toMatchObject({ mode: 'lookup', defaultOp: 'last' });
    expect(info.get('choropleth')?.requirements.some((requirement) => requirement.code === 'geojson-join')).toBe(true);
    expect(info.get('matrix')?.aggregation.operationPath).toBe('values[].op');
  });

  it('returns independent metadata copies as well as independent starter specs', () => {
    const first = listChartTypes();
    first[0].capabilities.fieldRoles[0].types.length = 0;
    first[0].capabilities.aggregation.caveats.push('changed');
    first[0].requiredChannels.length = 0;
    const second = listChartTypes();
    expect(second[0].capabilities.fieldRoles[0].types.length).toBeGreaterThan(0);
    expect(second[0].capabilities.aggregation.caveats).not.toContain('changed');
    expect(second[0].requiredChannels.length).toBeGreaterThan(0);
  });
});
