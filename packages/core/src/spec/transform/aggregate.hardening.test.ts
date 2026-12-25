import { describe, expect, it } from 'vitest';
import { applyAggregate } from './aggregate';

describe('aggregate transform results', () => {
  it('keeps the type of the values it picks', () => {
    const [row] = applyAggregate(
      { aggregate: [{ op: 'first', field: 'name', as: 'first' }, { op: 'max', field: 'day', as: 'latest' }, { op: 'min', field: 'n', as: 'least' }] },
      [{ name: 'Ada', day: '2024-02-01', n: '10' }, { name: 'Bo', day: '2024-03-01', n: '9' }],
    );
    expect(row).toEqual({ first: 'Ada', latest: '2024-03-01', least: 9 });
  });
});

describe('aggregate transform nested fields', () => {
  it('aggregates dot-path fields', () => {
    const out = applyAggregate(
      { aggregate: [{ op: 'sum', field: 'nested.v', as: 'total' }], groupby: ['group'] },
      [
        { group: 'A', nested: { v: 2 } },
        { group: 'A', nested: { v: 3 } },
        { group: 'B', nested: { v: 5 } },
      ],
    );
    expect(out).toEqual([
      { group: 'A', total: 5 },
      { group: 'B', total: 5 },
    ]);
  });
});
