import { describe, expect, it } from 'vitest';
import { applyAggregate } from './aggregate';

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
