/** Calendar arithmetic behind the `dateDiff` and `dateAdd` expression functions. */

import { addLocalDays } from '../../../util/calendar';

const FIXED_MS: Record<string, number> = {
  millisecond: 1,
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
};
const MONTHS: Record<string, number> = { month: 1, quarter: 3, year: 12 };

export const DATE_UNITS: readonly string[] = [...Object.keys(FIXED_MS), ...Object.keys(MONTHS)];

/** Canonical unit name; plurals are accepted ("days"). Undefined when unknown. */
export function dateUnit(name: string): string | undefined {
  const unit = name.toLowerCase().replace(/s$/, '');
  return DATE_UNITS.includes(unit) ? unit : undefined;
}

/** Local wall-clock time as ms, so day counts ignore daylight-saving shifts. */
const wallClock = (date: Date): number => date.getTime() - date.getTimezoneOffset() * 60_000;

function addMonths(date: Date, months: number): Date {
  const out = new Date(date.getTime());
  out.setDate(1);
  out.setMonth(out.getMonth() + months);
  // Jan 31 plus a month is the last day of February, not March 2.
  const lastDay = new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate();
  out.setDate(Math.min(date.getDate(), lastDay));
  return out;
}

export function addToDate(date: Date, amount: number, unit: string): Date {
  if (unit in MONTHS) return addMonths(date, Math.trunc(amount) * MONTHS[unit]);
  if (unit === 'day' || unit === 'week') return addLocalDays(date, amount * (unit === 'week' ? 7 : 1));
  return new Date(date.getTime() + amount * FIXED_MS[unit]);
}

/** Time from `from` to `to`: exact (possibly fractional) up to weeks, whole elapsed periods from months. */
export function diffDates(from: Date, to: Date, unit: string): number {
  if (unit in MONTHS) {
    let months = (to.getFullYear() - from.getFullYear()) * 12 + to.getMonth() - from.getMonth();
    if (months > 0 && addMonths(from, months) > to) months--;
    else if (months < 0 && addMonths(from, months) < to) months++;
    return Math.trunc(months / MONTHS[unit]) + 0;
  }
  const elapsed = unit === 'day' || unit === 'week' ? wallClock(to) - wallClock(from) : to.getTime() - from.getTime();
  return elapsed / FIXED_MS[unit];
}
