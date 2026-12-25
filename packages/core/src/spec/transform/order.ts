/** Natural ordering of column values: numbers, dates, calendar names, then text. */

import type { Datum } from '../../types';
import type { SortKey } from './types';
import { accessor, toNumber } from '../../util/data';
import { temporalInstant } from '../../util/calendar';

const CALENDAR_NAMES: readonly (readonly string[])[] = [
  ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'],
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
];
const CALENDAR_WORD =
  /^(?:(jan)(?:uary)?|(feb)(?:ruary)?|(mar)(?:ch)?|(apr)(?:il)?|(may)|(june?)|(july?)|(aug)(?:ust)?|(sept?)(?:ember)?|(oct)(?:ober)?|(nov)(?:ember)?|(dec)(?:ember)?|(mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?)\.?$/i;

/** Position of a month or weekday name in its cycle, e.g. `[0, 1]` for "February"; null for other text. */
function calendarPosition(value: unknown): [cycle: number, position: number] | null {
  if (typeof value !== 'string' || !CALENDAR_WORD.test(value.trim())) return null;
  const stem = value.trim().slice(0, 3).toLowerCase();
  const cycle = CALENDAR_NAMES[0].includes(stem) ? 0 : 1;
  return [cycle, CALENDAR_NAMES[cycle].indexOf(stem)];
}

const isMissing = (value: unknown): boolean =>
  value == null || value === '' || (typeof value === 'number' && Number.isNaN(value));

/** Whether every value present is a month name, or every one a weekday name (Jan…, Monday…). */
export function isCalendarNames(values: Iterable<unknown>): boolean {
  let cycle: number | undefined;
  for (const value of values) {
    if (isMissing(value)) continue;
    const position = calendarPosition(value);
    if (!position || (cycle !== undefined && cycle !== position[0])) return false;
    cycle = position[0];
  }
  return cycle !== undefined;
}

/** Sort keys for one column: numbers (dates as instants, month and weekday names as positions), text, or null when missing. */
export function orderKeys(values: readonly unknown[]): (number | string | null)[] {
  const names = isCalendarNames(values);
  return values.map((value) => {
    if (isMissing(value)) return null;
    if (names) return calendarPosition(value)![1];
    const number = value instanceof Date ? value.getTime() : toNumber(value);
    if (!Number.isNaN(number)) return number;
    const instant = temporalInstant(value);
    return Number.isNaN(instant) ? String(value) : instant;
  });
}

let collator: Intl.Collator | undefined;

/** Compare two keys from {@link orderKeys}; numbers precede text, and "Item 2" precedes "Item 10". */
export function compareKeys(a: number | string, b: number | string): number {
  if (typeof a === 'number') return typeof b === 'number' ? a - b : -1;
  if (typeof b === 'number') return 1;
  return (collator ??= new Intl.Collator('en', { numeric: true })).compare(a, b);
}

/** Rows ordered by `sort` (stable). Missing values go last in either direction. */
export function sortRows<T extends Datum>(rows: readonly T[], sort: SortKey | readonly SortKey[]): T[] {
  const columns = (Array.isArray(sort) ? (sort as readonly SortKey[]) : [sort as SortKey]).map((key) => ({
    keys: orderKeys(rows.map(accessor(key.field))),
    sign: key.order === 'descending' ? -1 : 1,
  }));
  const order = rows.map((_, i) => i);
  order.sort((i, j) => {
    for (const { keys, sign } of columns) {
      const a = keys[i];
      const b = keys[j];
      if (a === b) continue;
      if (a === null) return 1;
      if (b === null) return -1;
      const result = compareKeys(a, b);
      if (result !== 0) return result * sign;
    }
    return 0;
  });
  return order.map((i) => rows[i]);
}
