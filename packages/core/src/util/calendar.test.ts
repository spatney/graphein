import { describe, expect, it } from 'vitest';
import { looksTemporalString, parseDate } from './calendar';

const at = (year: number, month = 1, day = 1, hour = 0, minute = 0): Date => new Date(year, month - 1, day, hour, minute);

describe('parseDate', () => {
  it.each<[string, Date]>([
    ['Q3 2024', at(2024, 7)],
    ['2024-Q2', at(2024, 4)],
    ["Q4 '24", at(2024, 10)],
    ['2024-W05', at(2024, 1, 29)],
    ['2020-W53-4', at(2020, 12, 31)],
    ['Jan-24', at(2024)],
    ['September 2024', at(2024, 9)],
    ['Jan 5, 2024', at(2024, 1, 5)],
    ['5-Jan-24', at(2024, 1, 5)],
    ['March 3rd, 2024', at(2024, 3, 3)],
    ['05.01.2024', at(2024, 1, 5)],
    ['15.01.2024 14:30', at(2024, 1, 15, 14, 30)],
    ['20240131', at(2024, 1, 31)],
  ])('reads %s', (text, date) => {
    expect(parseDate(text)).toEqual(date);
  });

  it.each(['Store 12', 'Region 5', 'Marketing 5 2024', '5', '12.5', '31 Feb 2024', '2021-W53', '20241340', 'März 2024'])(
    'does not make a date of %s', (text) => {
      expect(parseDate(text)).toBeNull();
    });

  it('takes dotted dates for dates without being told', () => {
    expect(looksTemporalString('15.01.2024')).toBe(true);
    expect(looksTemporalString('1.2.10')).toBe(false);
  });
});
