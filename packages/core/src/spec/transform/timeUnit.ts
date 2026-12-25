/** The `timeUnit` transform: reduce a timestamp to a calendar period or repeating unit. */

import type { Datum } from '../../types';
import type { TimeUnit, TimeUnitTransform } from './types';
import { accessor, toDate } from '../../util/data';
import { addLocalDays, startOfLocalDay } from '../../util/calendar';
import { formatDate } from '../../format';

/** Truncate `date` to the start of a calendar `unit` (local time); repeating units leave it unchanged. */
export function truncateTo(date: Date, unit: TimeUnit): Date {
  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();
  const hour = date.getHours();
  const minute = date.getMinutes();
  const second = date.getSeconds();
  switch (unit) {
    case 'year':
      return new Date(year, 0, 1);
    case 'quarter':
      return new Date(year, Math.floor(month / 3) * 3, 1);
    case 'month':
      return new Date(year, month, 1);
    case 'week': {
      return startOfLocalDay(addLocalDays(date, -date.getDay()));
    }
    case 'day':
      return startOfLocalDay(date);
    case 'hour':
      return new Date(year, month, day, hour);
    case 'minute':
      return new Date(year, month, day, hour, minute);
    case 'second':
      return new Date(year, month, day, hour, minute, second);
    default:
      return new Date(date.getTime());
  }
}

type RepeatingUnit = 'quarterName' | 'monthName' | 'weekday' | 'dayOfMonth' | 'hourOfDay';

/** What each repeating unit writes, and its place in the cycle. */
const REPEATING: Record<RepeatingUnit, { value: (date: Date) => string | number; position: (date: Date) => number }> = {
  quarterName: { value: (date) => formatDate(date, 'Q%q'), position: (date) => date.getMonth() },
  monthName: { value: (date) => formatDate(date, '%b'), position: (date) => date.getMonth() },
  // Weeks read Monday to Sunday.
  weekday: { value: (date) => formatDate(date, '%a'), position: (date) => (date.getDay() + 6) % 7 },
  dayOfMonth: { value: (date) => date.getDate(), position: (date) => date.getDate() },
  hourOfDay: { value: (date) => date.getHours(), position: (date) => date.getHours() },
};

const HAS_ZONE = /(?:z|[+-]\d{2}:?\d{2})$/i;

/**
 * The same clock reading in local time as `date` has in UTC. Everything that
 * draws or formats a date does so locally, so this is what shows UTC days.
 */
function utcClock(date: Date): Date {
  return new Date(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  );
}

/**
 * Apply a {@link TimeUnitTransform}. Rows whose field can't be parsed as a date
 * receive `null` (and sort last when the unit repeats).
 */
export function applyTimeUnit(transform: TimeUnitTransform, data: Datum[]): Datum[] {
  const { timeUnit, as, utc } = transform;
  const read = accessor(transform.field);
  const dates = data.map((row) => {
    const raw = read(row);
    const date = toDate(raw);
    // A string without a zone was parsed as local calendar time already.
    return date && utc && (typeof raw !== 'string' || HAS_ZONE.test(raw)) ? utcClock(date) : date;
  });
  const repeating = REPEATING[timeUnit as RepeatingUnit];
  if (!repeating) {
    return data.map((row, i) => {
      const date = dates[i];
      return { ...row, [as]: date ? truncateTo(date, timeUnit) : null };
    });
  }
  return data
    .map((row, i) => {
      const date = dates[i];
      return { row: { ...row, [as]: date ? repeating.value(date) : null }, position: date ? repeating.position(date) : Infinity };
    })
    .sort((a, b) => (a.position === b.position ? 0 : a.position - b.position))
    .map((entry) => entry.row);
}
