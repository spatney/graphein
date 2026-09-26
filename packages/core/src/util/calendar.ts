export type DateOnlyUnit = 'year' | 'month' | 'day';

export interface DateOnlyPeriod {
  start: Date;
  endExclusive: Date;
  unit: DateOnlyUnit;
}

const DATE_ONLY_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?$/;
const SLASH_MDY_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/;
const SLASH_YMD_RE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/;

function validLocalDate(year: number, month: number, day: number): boolean {
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

function normalizeYear(year: string): number {
  const n = Number(year);
  return year.length === 2 ? 2000 + n : n;
}

/** Add local calendar days without fixed-millisecond DST drift. */
export function addLocalDays(date: Date, days: number): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + days,
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );
}

/** Add local calendar months without fixed-millisecond DST drift. */
export function addLocalMonths(date: Date, months: number): Date {
  return new Date(
    date.getFullYear(),
    date.getMonth() + months,
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );
}

/** Add local calendar years without fixed-millisecond DST drift. */
export function addLocalYears(date: Date, years: number): Date {
  return new Date(
    date.getFullYear() + years,
    date.getMonth(),
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  );
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function dayOfYear(date: Date): number {
  const start = new Date(date.getFullYear(), 0, 1);
  const today = startOfLocalDay(date);
  let day = 1;
  for (let cursor = start; cursor.getTime() < today.getTime(); cursor = addLocalDays(cursor, 1)) {
    day++;
  }
  return day;
}

export function formatLocalISODate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Detect bare local date periods; max range bounds use `endExclusive`. */
export function dateOnlyPeriod(value: unknown): DateOnlyPeriod | null {
  if (typeof value !== 'string') return null;
  const m = DATE_ONLY_RE.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = m[2] ? Number(m[2]) : 1;
  const day = m[3] ? Number(m[3]) : 1;
  if (!validLocalDate(year, month, day)) return null;
  const start = new Date(year, month - 1, day);
  const endExclusive = m[3] ? addLocalDays(start, 1) : m[2] ? addLocalMonths(start, 1) : addLocalYears(start, 1);
  return { start, endExclusive, unit: m[3] ? 'day' : m[2] ? 'month' : 'year' };
}

/** Parse supported temporal values using Graphein's local-calendar policy. */
export function parseDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return null;

  const period = dateOnlyPeriod(trimmed);
  if (period) return period.start;
  if (DATE_ONLY_RE.test(trimmed)) return null;

  const iso = ISO_DATETIME_RE.exec(trimmed);
  if (iso && !validLocalDate(Number(iso[1]), Number(iso[2]), Number(iso[3]))) return null;

  const ymd = SLASH_YMD_RE.exec(trimmed);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    return validLocalDate(year, month, day) ? new Date(year, month - 1, day) : null;
  }

  const mdy = SLASH_MDY_RE.exec(trimmed);
  if (mdy) {
    const month = Number(mdy[1]);
    const day = Number(mdy[2]);
    const year = normalizeYear(mdy[3]);
    return validLocalDate(year, month, day) ? new Date(year, month - 1, day) : null;
  }

  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) ? null : new Date(ms);
}

export function looksTemporalString(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 4) return false;
  if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(trimmed)) return parseDate(trimmed) !== null;
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(trimmed)) return parseDate(trimmed) !== null;
  if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(trimmed)) return parseDate(trimmed) !== null;
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(trimmed)) return parseDate(trimmed) !== null;
  return false;
}

export function isTemporalValue(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  return typeof value === 'string' && looksTemporalString(value);
}

export function temporalInstant(value: unknown): number {
  if (!isTemporalValue(value)) return NaN;
  const date = parseDate(value);
  return date ? date.getTime() : NaN;
}

export function temporalRangeBound(value: unknown, side: 'min' | 'max'): { time: number; exclusive: boolean } {
  const period = dateOnlyPeriod(value);
  if (period) {
    return side === 'max'
      ? { time: period.endExclusive.getTime(), exclusive: true }
      : { time: period.start.getTime(), exclusive: false };
  }
  const date = parseDate(value);
  return date ? { time: date.getTime(), exclusive: false } : { time: NaN, exclusive: false };
}
