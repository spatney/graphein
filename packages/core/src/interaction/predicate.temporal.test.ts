import { describe, expect, it } from 'vitest';
import { matchesValue } from './predicate';

describe('temporal-aware selection predicates', () => {
  it('matches set selections across Date objects and equivalent date strings', () => {
    expect(matchesValue(
      { d: '2024-01-01' },
      { kind: 'set', field: 'd', values: [new Date(2024, 0, 1)] },
    )).toBe(true);
    expect(matchesValue(
      { d: new Date(2024, 0, 1) },
      { kind: 'set', field: 'd', values: ['2024-01-01'] },
    )).toBe(true);
  });

  it('matches point selections temporally per field without changing non-date keys', () => {
    expect(matchesValue(
      { d: '2024-01-01', category: '1' },
      { kind: 'point', fields: ['d', 'category'], tuples: [[new Date(2024, 0, 1), 1]] },
    )).toBe(true);
  });

  it('includes the whole max date-only period in range selections', () => {
    expect(matchesValue(
      { d: '2024-01-31T12:00:00' },
      { kind: 'range', field: 'd', max: '2024-01-31' },
    )).toBe(true);
    expect(matchesValue(
      { d: '2024-02-01T00:00:00' },
      { kind: 'range', field: 'd', max: '2024-01-31' },
    )).toBe(false);
  });
});
