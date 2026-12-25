import { addLocalDays, addLocalMonths, addLocalYears, startOfLocalDay } from '../util/calendar';
import { tickStep } from './numeric';

type FixedUnit = 'second' | 'minute' | 'hour' | 'day' | 'week';
type CalendarUnit = 'month' | 'year';

interface TimeInterval {
  unit: FixedUnit | CalendarUnit;
  step: number;
  duration: number;
}

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

const INTERVALS: TimeInterval[] = [
  { unit: 'second', step: 1, duration: SECOND },
  { unit: 'second', step: 5, duration: 5 * SECOND },
  { unit: 'second', step: 10, duration: 10 * SECOND },
  { unit: 'second', step: 15, duration: 15 * SECOND },
  { unit: 'second', step: 30, duration: 30 * SECOND },
  { unit: 'minute', step: 1, duration: MINUTE },
  { unit: 'minute', step: 5, duration: 5 * MINUTE },
  { unit: 'minute', step: 15, duration: 15 * MINUTE },
  { unit: 'minute', step: 30, duration: 30 * MINUTE },
  { unit: 'hour', step: 1, duration: HOUR },
  { unit: 'hour', step: 3, duration: 3 * HOUR },
  { unit: 'hour', step: 6, duration: 6 * HOUR },
  { unit: 'hour', step: 12, duration: 12 * HOUR },
  { unit: 'day', step: 1, duration: DAY },
  { unit: 'week', step: 1, duration: WEEK },
  { unit: 'month', step: 1, duration: MONTH },
  { unit: 'month', step: 3, duration: 3 * MONTH },
  { unit: 'year', step: 1, duration: YEAR },
  { unit: 'year', step: 2, duration: 2 * YEAR },
  { unit: 'year', step: 5, duration: 5 * YEAR },
  { unit: 'year', step: 10, duration: 10 * YEAR },
  { unit: 'year', step: 20, duration: 20 * YEAR },
  { unit: 'year', step: 25, duration: 25 * YEAR },
  { unit: 'year', step: 50, duration: 50 * YEAR },
  { unit: 'year', step: 100, duration: 100 * YEAR },
  { unit: 'year', step: 200, duration: 200 * YEAR },
  { unit: 'year', step: 500, duration: 500 * YEAR },
];

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function chooseInterval(span: number, count: number): TimeInterval {
  const desired = Number.isFinite(count) ? Math.max(1, Math.floor(count)) : 10;
  // Outside the calendar table (under a second, over 500 years) steps are decimal.
  if (span / desired < SECOND / 2) {
    const duration = Math.max(1, tickStep(0, span, desired));
    return { unit: 'second', step: duration / SECOND, duration };
  }
  if (span / desired > 750 * YEAR) {
    const step = tickStep(0, span / YEAR, desired);
    return { unit: 'year', step, duration: step * YEAR };
  }
  let best = INTERVALS[0];
  let bestScore = Number.POSITIVE_INFINITY;

  for (const interval of INTERVALS) {
    const produced = span / interval.duration;
    const score = Math.abs(produced - desired);
    if (score < bestScore) {
      best = interval;
      bestScore = score;
    }
  }

  return best;
}

// Boundaries are computed in LOCAL time to match how `toDate` parses bare ISO
// dates and how `formatDate`/`smartDate` render the resulting ticks. Flooring
// these in UTC while the rest of the pipeline is local shifts a tick by the zone
// offset — enough to push a month-start label onto the previous month (and its
// gridline onto the next month's datum) west of UTC, or 6-hour ticks onto 22:00.
function floorFixed(value: number, interval: TimeInterval): number {
  const date = new Date(value);
  if (interval.unit === 'day') {
    return startOfLocalDay(date).getTime();
  }
  if (interval.unit === 'week') {
    const day = date.getDay();
    return startOfLocalDay(addLocalDays(date, -day)).getTime();
  }
  if (interval.unit === 'hour') {
    const hour = Math.floor(date.getHours() / interval.step) * interval.step;
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour).getTime();
  }
  const offset = date.getTimezoneOffset() * MINUTE;
  return Math.floor((value - offset) / interval.duration) * interval.duration + offset;
}

function addFixed(value: number, interval: TimeInterval): number {
  const date = new Date(value);
  if (interval.unit === 'day') {
    return addLocalDays(date, interval.step).getTime();
  }
  if (interval.unit === 'week') {
    return addLocalDays(date, 7 * interval.step).getTime();
  }
  // Multi-hour steps stay on the same clock hours across a DST change.
  if (interval.unit === 'hour' && interval.step > 1) {
    const hour = (Math.floor(date.getHours() / interval.step) + 1) * interval.step;
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour).getTime();
  }
  return value + interval.duration;
}

function floorMonth(value: number, step: number): number {
  const date = new Date(value);
  const month = Math.floor(date.getMonth() / step) * step;
  return new Date(date.getFullYear(), month, 1).getTime();
}

function floorYear(value: number, step: number): number {
  const date = new Date(value);
  const year = Math.floor(date.getFullYear() / step) * step;
  return new Date(year, 0, 1).getTime();
}

function addCalendar(value: number, interval: TimeInterval): number {
  const date = new Date(value);
  if (interval.unit === 'month') {
    return addLocalMonths(date, interval.step).getTime();
  }

  return addLocalYears(date, interval.step).getTime();
}

function floorTime(value: number, interval: TimeInterval): number {
  if (interval.unit === 'month') {
    return floorMonth(value, interval.step);
  }

  if (interval.unit === 'year') {
    return floorYear(value, interval.step);
  }

  return floorFixed(value, interval);
}

function ceilTime(value: number, interval: TimeInterval): number {
  const floored = floorTime(value, interval);
  if (floored === value) {
    return floored;
  }

  return addTime(floored, interval);
}

function addTime(value: number, interval: TimeInterval): number {
  return interval.unit === 'month' || interval.unit === 'year'
    ? addCalendar(value, interval)
    : addFixed(value, interval);
}

export function timeTicks(start: number, stop: number, count: number): number[] {
  if (!Number.isFinite(start) || !Number.isFinite(stop)) {
    return [];
  }

  if (start === stop) {
    return [start];
  }

  const reverse = stop < start;
  const min = reverse ? stop : start;
  const max = reverse ? start : stop;
  const interval = chooseInterval(max - min, count);
  const first = floorTime(min, interval);
  const last = ceilTime(max, interval);
  const result: number[] = [];

  for (let value = first; value <= last; value = addTime(value, interval)) {
    result.push(value);
    if (result.length > 100_000) {
      break;
    }
  }

  return reverse ? result.reverse() : result;
}

export function timeTickFormat(values: number[]): (t: number) => string {
  const ordered = [...values].sort((a, b) => a - b);
  const span = ordered.length > 1 ? Math.abs(ordered[1] - ordered[0]) : 0;

  return (time: number): string => {
    const date = new Date(time);
    const year = date.getFullYear();
    const month = MONTH_NAMES[date.getMonth()];
    const day = date.getDate();
    const hours = pad2(date.getHours());
    const minutes = pad2(date.getMinutes());
    const seconds = pad2(date.getSeconds());

    if (span >= YEAR * 0.8) {
      return String(year);
    }

    if (span >= MONTH * 0.8) {
      return ordered.some((tick) => new Date(tick).getFullYear() !== year) ? `${month} ${year}` : month;
    }

    // Intraday ticks name the day at midnight, so a multi-day axis stays readable.
    if (span >= DAY * 0.8 || startOfLocalDay(date).getTime() === date.getTime()) {
      return `${month} ${day}`;
    }

    if (span > 0 && span < MINUTE) {
      return `${hours}:${minutes}:${seconds}`;
    }

    return `${hours}:${minutes}`;
  };
}
