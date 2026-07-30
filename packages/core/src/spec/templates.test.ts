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
});
