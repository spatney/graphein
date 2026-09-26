import { describe, expect, it } from 'vitest';
import { applyFilter, applyTimeUnit } from './index';

describe('temporal transform comparisons', () => {
  it('treats date-only year bounds as whole local periods for temporal rows', () => {
    expect(applyFilter(
      { filter: { field: 'd', range: ['2024', '2024'] } },
      [{ d: '2024-06-01' }, { d: '2025-01-01' }],
    )).toEqual([{ d: '2024-06-01' }]);
  });

  it('keeps numeric rows numeric when a bound looks like a year', () => {
    expect(applyFilter(
      { filter: { field: 'n', range: ['2024', '2024'] } },
      [{ n: 2024 }, { n: 2025 }],
    )).toEqual([{ n: 2024 }]);
  });

  it('buckets weeks and days on local calendar boundaries across DST', () => {
    const date = new Date(2024, 10, 3, 12);
    const [row] = applyTimeUnit({ timeUnit: 'day', field: 'd', as: 'day' }, [{ d: date }]);
    const [weekRow] = applyTimeUnit({ timeUnit: 'week', field: 'd', as: 'week' }, [{ d: date }]);
    expect(row.day).toEqual(new Date(2024, 10, 3));
    expect(weekRow.week).toEqual(new Date(2024, 10, 3));
  });
});
