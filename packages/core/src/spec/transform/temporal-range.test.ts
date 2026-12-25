import { describe, expect, it } from 'vitest';
import { applyFilter, applyTimeUnit } from './index';
import type { FilterPredicate } from './types';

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

  it('reads date-only bounds as whole periods in every comparison', () => {
    const rows = [{ d: '2023-12-31' }, { d: '2024-01-15' }, { d: '2024-01-31T18:00' }, { d: '2024-02-01' }];
    const kept = (filter: FilterPredicate): unknown[] => applyFilter({ filter }, rows).map((row) => row.d);
    expect(kept({ field: 'd', lte: '2024-01' })).toEqual(['2023-12-31', '2024-01-15', '2024-01-31T18:00']);
    expect(kept({ field: 'd', gt: '2024-01' })).toEqual(['2024-02-01']);
    expect(kept({ field: 'd', gte: '2024-01-31' })).toEqual(['2024-01-31T18:00', '2024-02-01']);
    expect(kept({ field: 'd', range: [2024, 2024] })).toEqual(['2024-01-15', '2024-01-31T18:00', '2024-02-01']);
    expect(kept({ field: 'd', range: [null, '2024-01-15'] })).toEqual(['2023-12-31', '2024-01-15']);
  });

  it('matches a date by its instant, however it is written', () => {
    const rows = [{ d: new Date(2024, 0, 15) }, { d: new Date(2024, 0, 16) }];
    expect(applyFilter({ filter: { field: 'd', equals: '2024-01-15' } }, rows)).toEqual([rows[0]]);
    expect(applyFilter({ filter: { field: 'd', oneOf: ['2024-01-16'] } }, rows)).toEqual([rows[1]]);
    expect(applyFilter({ filter: { field: 'd', ne: '2024-01-15' } }, rows)).toEqual([rows[1]]);
  });

  it('buckets weeks and days on local calendar boundaries across DST', () => {
    const date = new Date(2024, 10, 3, 12);
    const [row] = applyTimeUnit({ timeUnit: 'day', field: 'd', as: 'day' }, [{ d: date }]);
    const [weekRow] = applyTimeUnit({ timeUnit: 'week', field: 'd', as: 'week' }, [{ d: date }]);
    expect(row.day).toEqual(new Date(2024, 10, 3));
    expect(weekRow.week).toEqual(new Date(2024, 10, 3));
  });
});
