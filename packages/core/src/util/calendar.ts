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
/** `31/01/2024`, `31-01-24`, `31.01.2024 14:30`. */
const DAY_FIRST_RE = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const COMPACT_RE = /^(\d{4})(\d{2})(\d{2})$/;
const QUARTER_RE = /^(?:(\d{4})[-\s]?q([1-4])|q([1-4])[-\s]?['’]?(\d{4}|\d{2}))$/i;
const ISO_WEEK_RE = /^(\d{4})-?w(\d{2})(?:-?([1-7]))?$/i;
/** `Jan 2024`, `Jan-24`, `Jan ’24`, `Jan 5, 2024`, `5 Jan 2024`, `5-Jan-24`. */
const NAMED_MONTH_RE =
  /^(?:(\d{1,2})[-\s]+)?([a-z]{3,9})\.?(?:\s+(\d{1,2})(?=,?\s))?(?:,?[-\s]+(\d{4})|(?:-|\s?['’])(\d{2}))$/i;
const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
];
/** Words the engine's parser may see. It skips or misreads others: `Store 12` would be a day in 2001. */
const DATE_WORD_RE =
  /^(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|[ap]m|utc?|gmt|[ecmp][sd]t|[tz])$/i;

function validLocalDate(year: number, month: number, day: number): boolean {
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daysInMonth(year: number, month: number): number {
  const leap = month === 2 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return leap ? 29 : MONTH_DAYS[month - 1];
}

/** The two digits at `i`, or -1. */
function twoDigits(s: string, i: number): number {
  const a = s.charCodeAt(i) - 48;
  const b = s.charCodeAt(i + 1) - 48;
  return a >= 0 && a <= 9 && b >= 0 && b <= 9 ? a * 10 + b : -1;
}

/**
 * Epoch ms for the ISO shapes that dominate chart data: `YYYY-MM`, `YYYY-MM-DD`,
 * and `YYYY-MM-DD[T ]HH:MM[:SS[.mmm]]` with an optional `Z`. A long series parses
 * every x value, so this path avoids regexes and intermediate Dates. Undefined
 * means "not one of these shapes" (or out of range): the full grammar decides.
 */
function isoTime(s: string): number | undefined {
  const n = s.length;
  if (n < 7 || n > 24 || s.charCodeAt(4) !== 45) return undefined;
  const century = twoDigits(s, 0);
  const rest = twoDigits(s, 2);
  const month = twoDigits(s, 5);
  // Years below 100 mean 19xx to the Date constructor; leave them to the full parser.
  if (century < 1 || rest < 0 || month < 1 || month > 12) return undefined;
  const year = century * 100 + rest;
  if (n === 7) return new Date(year, month - 1, 1).getTime();
  const day = twoDigits(s, 8);
  if (s.charCodeAt(7) !== 45 || day < 1 || day > daysInMonth(year, month)) return undefined;
  if (n === 10) return new Date(year, month - 1, day).getTime();

  const separator = s.charCodeAt(10);
  if (n < 16 || (separator !== 84 && separator !== 32) || s.charCodeAt(13) !== 58) return undefined;
  const hour = twoDigits(s, 11);
  const minute = twoDigits(s, 14);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return undefined;
  let second = 0;
  let ms = 0;
  let end = 16;
  if (s.charCodeAt(16) === 58) {
    second = twoDigits(s, 17);
    if (second < 0 || second > 59) return undefined;
    end = 19;
    if (s.charCodeAt(19) === 46) {
      const tens = twoDigits(s, 20);
      const unit = s.charCodeAt(22) - 48;
      if (tens < 0 || !(unit >= 0 && unit <= 9)) return undefined;
      ms = tens * 10 + unit;
      end = 23;
    }
  }
  if (end === n) return new Date(year, month - 1, day, hour, minute, second, ms).getTime();
  return end === n - 1 && s.charCodeAt(end) === 90
    ? Date.UTC(year, month - 1, day, hour, minute, second, ms)
    : undefined;
}

function normalizeYear(year: string): number {
  const n = Number(year);
  return year.length === 2 ? 2000 + n : n;
}

/** 0–11 for an English month name or its usual abbreviation, else -1. */
function monthIndex(word: string): number {
  const name = word.toLowerCase();
  return MONTH_NAMES.findIndex((month) => month === name || (month.startsWith(name) && (name.length === 3 || name === 'sept')));
}

function localDate(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): Date | null {
  return validLocalDate(year, month, day) && hour < 24 && minute < 60 && second < 60
    ? new Date(year, month - 1, day, hour, minute, second)
    : null;
}

/** Monday of an ISO week, or a later `day` of it; week 1 is the one with January 4 in it. */
function isoWeekDate(year: number, week: number, day: number): Date | null {
  const monday = 4 - ((new Date(year, 0, 4).getDay() + 6) % 7) + (week - 1) * 7;
  const inYear = new Date(year, 0, monday + 3).getFullYear() === year;
  return week > 0 && inYear ? new Date(year, 0, monday + day - 1) : null;
}

/** Read a date written day first, whatever separates its parts; undefined for text in another shape. */
export function dayFirstDate(text: string): Date | null | undefined {
  const parts = DAY_FIRST_RE.exec(text.trim());
  if (!parts) return undefined;
  const [day, month, hour, minute, second] = [parts[1], parts[3], ...parts.slice(5)].map((part) => Number(part ?? 0));
  return localDate(normalizeYear(parts[4]), month, day, hour, minute, second);
}

/**
 * Dates people write that engines misread, reject, or disagree on. Null means the
 * shape is known but the date is impossible, undefined that it is something else.
 */
function writtenDate(text: string): Date | null | undefined {
  // Wherever dates are written with dots, the day comes first.
  if (/^\d{1,2}\./.test(text)) return dayFirstDate(text);
  const compact = COMPACT_RE.exec(text);
  if (compact) return localDate(Number(compact[1]), Number(compact[2]), Number(compact[3]));
  const quarter = QUARTER_RE.exec(text);
  if (quarter) return new Date(normalizeYear(quarter[1] ?? quarter[4]), Number(quarter[2] ?? quarter[3]) * 3 - 3, 1);
  const week = ISO_WEEK_RE.exec(text);
  if (week) return isoWeekDate(Number(week[1]), Number(week[2]), Number(week[3] ?? 1));
  const named = NAMED_MONTH_RE.exec(text);
  if (!named || (named[1] && named[3])) return undefined;
  const month = monthIndex(named[2]);
  return month < 0 ? undefined : localDate(normalizeYear(named[4] ?? named[5]), month + 1, Number(named[1] ?? named[3] ?? 1));
}

/** The engine's own parser, for text made only of digits and words that belong in a date. */
function engineDate(text: string): Date | null {
  const plain = text.replace(/\([^)]*\)/g, '').replace(/(\d)(?:st|nd|rd|th)\b/gi, '$1');
  const words = plain.match(/\p{L}+/gu) ?? [];
  if (/^[\d.]+$/.test(plain) || !words.every((word) => DATE_WORD_RE.test(word) || monthIndex(word) >= 0)) return null;
  const ms = Date.parse(plain);
  return Number.isNaN(ms) ? null : new Date(ms);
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
  const quick = isoTime(value);
  if (quick !== undefined) return new Date(quick);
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

  const written = writtenDate(trimmed);
  return written === undefined ? engineDate(trimmed) : written;
}

/** {@link parseDate} as epoch ms (NaN when unparseable), without allocating a Date for the common shapes. */
export function parseTime(value: unknown): number {
  if (typeof value === 'string') return isoTime(value) ?? parseDate(value)?.getTime() ?? NaN;
  if (value instanceof Date) return value.getTime();
  // Matches `new Date(n).getTime()`: whole milliseconds, NaN outside the Date range.
  if (typeof value === 'number') return Math.abs(value) <= 8.64e15 ? Math.trunc(value) + 0 : NaN;
  return NaN;
}

export function looksTemporalString(value: string): boolean {
  if (isoTime(value) !== undefined) return true;
  const trimmed = value.trim();
  if (trimmed.length < 4) return false;
  if (/^\d{4}(-\d{2}(-\d{2})?)?$/.test(trimmed)) return parseDate(trimmed) !== null;
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(trimmed)) return parseDate(trimmed) !== null;
  if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(trimmed)) return parseDate(trimmed) !== null;
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(trimmed)) return parseDate(trimmed) !== null;
  if (/^\d{1,2}\.\d{1,2}\.\d{4}(?:\D|$)/.test(trimmed)) return parseDate(trimmed) !== null;
  return false;
}

export function isTemporalValue(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  return typeof value === 'string' && looksTemporalString(value);
}

export function temporalInstant(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value !== 'string') return NaN;
  return isoTime(value) ?? (looksTemporalString(value) ? parseTime(value) : NaN);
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
