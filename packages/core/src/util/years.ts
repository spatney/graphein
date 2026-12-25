import type { Datum } from '../types';
import { accessor, toNumber } from './data';

const YEAR_NAME = /(?:^|[^a-z])(?:years?|yrs?|fy)(?:$|[^a-z])/i;

/** Column names such as `year`, `fiscal_year`, `birthYear` or `FY`. */
function namesYear(field: string): boolean {
  return YEAR_NAME.test(field.replace(/([a-z])([A-Z])/g, '$1 $2'));
}

/** The numbers that read as years in a column: any plausible one when its name says so, else recent ones. */
export function yearRange(field: string): [earliest: number, latest: number] {
  return namesYear(field) ? [1000, 2999] : [1800, 2200];
}

/**
 * Whether a numeric column holds calendar years: whole numbers that a person
 * would write as a year. They need whole-number ticks and no thousands separator
 * (2019, not 2,019.5), and mean years, not milliseconds, when typed temporal.
 */
export function holdsYears(rows: readonly Datum[], field: string): boolean {
  const read = accessor(field);
  const [earliest, latest] = yearRange(field);
  let found = false;
  for (const row of rows) {
    const value = read(row);
    if (value == null || value === '') continue;
    const year = value instanceof Date ? NaN : toNumber(value);
    if (!Number.isInteger(year) || year < earliest || year > latest) return false;
    found = true;
  }
  return found;
}
