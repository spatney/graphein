import { describe, expect, it } from 'vitest';
import { formatDate } from '../format/date';
import { inferFieldType, inferValueType } from '../spec/infer';
import { timeTicks } from '../ticks/time';
import { inferType, toDate, toKey } from './data';
import { dayOfYear, formatLocalISODate } from './calendar';

describe('canonical value inference', () => {
  it('routes spec and render inference through one numbers-first classifier', () => {
    const year = [{ v: '2019' }, { v: '2020' }];
    const invalidDate = [{ v: '2024-02-30' }];
    const mostlyNumeric = Array.from({ length: 10 }, (_, i) => ({ v: i < 7 ? String(i) : 'x' }));
    const nested = [{ a: { b: '1' } }, { a: { b: '2' } }];

    expect(inferValueType('2024')).toBe('quantitative');
    expect(inferFieldType(year, 'v')).toBe(inferType(year, 'v'));
    expect(inferType(year, 'v')).toBe('quantitative');
    expect(inferFieldType(invalidDate, 'v')).toBe(inferType(invalidDate, 'v'));
    expect(inferType(invalidDate, 'v')).toBe('nominal');
    expect(inferFieldType(mostlyNumeric, 'v')).toBe('nominal');
    expect(inferType(nested, 'a.b')).toBe('quantitative');
    expect(inferFieldType(nested, 'a.b')).toBe('quantitative');
  });
});

describe('calendar policy', () => {
  it('parses bare years as local Jan 1 and rejects invalid calendar dates', () => {
    const date = toDate('2024')!;
    expect([date.getFullYear(), date.getMonth(), date.getDate(), date.getHours()]).toEqual([2024, 0, 1, 0]);
    expect(formatLocalISODate(date)).toBe('2024-01-01');
    expect(toDate('2024-02-30')).toBeNull();
  });

  it('computes day-of-year using local calendar days across DST', () => {
    const date = new Date(2024, 5, 1);
    expect(dayOfYear(date)).toBe(153);
    expect(formatDate(date, '%j')).toBe('153');
  });

  it('uses multi-year time ticks for century spans', () => {
    const ticks = timeTicks(new Date(1900, 0, 1).getTime(), new Date(2000, 0, 1).getTime(), 10);
    expect(ticks.length).toBeLessThanOrEqual(12);
    expect(ticks).toContain(new Date(1950, 0, 1).getTime());
  });
});

describe('toKey semantics', () => {
  it('pins missing, numeric-string, and Date identity coercions', () => {
    const date = new Date(2024, 0, 1);
    expect(toKey(null)).toBe('');
    expect(toKey(undefined)).toBe('');
    expect(toKey('')).toBe('');
    expect(toKey(1)).toBe(toKey('1'));
    expect(toKey(date)).toBe(String(date.getTime()));
  });
});
