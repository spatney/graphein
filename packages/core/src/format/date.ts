/**
 * Date formatting — strftime-style tokens, plus a "smart" formatter that picks
 * a sensible representation from the time span being shown (used by time axes).
 */

import { addLocalDays, dayOfYear, startOfLocalDay } from '../util/calendar';
import { activeLanguage } from './locale';
import { isNumberFormat } from './number';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** Week of the year (00–53) when weeks start on `firstDay` (0 = Sunday, 1 = Monday). */
function weekOfYear(d: Date, firstDay: 0 | 1): number {
  return Math.floor((dayOfYear(d) + 6 - ((d.getDay() - firstDay + 7) % 7)) / 7);
}

/** ISO 8601 week: the week belongs to the year that contains its Thursday. */
function isoWeek(d: Date): number {
  const thursday = addLocalDays(d, 3 - ((d.getDay() + 6) % 7));
  return Math.floor((dayOfYear(thursday) - 1) / 7) + 1;
}

type DateParts = Intl.DateTimeFormatOptions;

/** What a token names in words, or shows in an order that depends on the language. */
const WORDS: Record<string, DateParts> = {
  b: { month: 'short' },
  B: { month: 'long' },
  a: { weekday: 'short' },
  A: { weekday: 'long' },
  x: { day: 'numeric', month: 'numeric', year: 'numeric' },
  X: { hour: 'numeric', minute: '2-digit', second: '2-digit' },
};

/** Numbers that can stand next to those words. */
const NUMBERS: Record<string, DateParts> = {
  d: { day: 'numeric' },
  e: { day: 'numeric' },
  Y: { year: 'numeric' },
};

const TOKENS: Record<string, (d: Date) => string> = {
  Y: (d) => String(d.getFullYear()),
  y: (d) => pad(d.getFullYear() % 100),
  q: (d) => String(Math.floor(d.getMonth() / 3) + 1),
  m: (d) => pad(d.getMonth() + 1),
  d: (d) => pad(d.getDate()),
  e: (d) => String(d.getDate()),
  H: (d) => pad(d.getHours()),
  I: (d) => pad(((d.getHours() + 11) % 12) + 1),
  M: (d) => pad(d.getMinutes()),
  S: (d) => pad(d.getSeconds()),
  L: (d) => pad(d.getMilliseconds(), 3),
  p: (d) => (d.getHours() < 12 ? 'AM' : 'PM'),
  P: (d) => (d.getHours() < 12 ? 'am' : 'pm'),
  b: (d) => MONTHS[d.getMonth()].slice(0, 3),
  B: (d) => MONTHS[d.getMonth()],
  a: (d) => DAYS[d.getDay()].slice(0, 3),
  A: (d) => DAYS[d.getDay()],
  u: (d) => String(((d.getDay() + 6) % 7) + 1),
  w: (d) => String(d.getDay()),
  j: (d) => pad(dayOfYear(d), 3),
  U: (d) => pad(weekOfYear(d, 0)),
  W: (d) => pad(weekOfYear(d, 1)),
  V: (d) => pad(isoWeek(d)),
  F: (d) => formatDate(d, '%Y-%m-%d'),
  T: (d) => formatDate(d, '%H:%M:%S'),
  R: (d) => formatDate(d, '%H:%M'),
  D: (d) => formatDate(d, '%m/%d/%y'),
  x: (d) => formatDate(d, '%-m/%-d/%Y'),
  X: (d) => formatDate(d, '%-I:%M:%S %p'),
};

const DIRECTIVE_RE = /%([-_])?([A-Za-z%])/g;

/** Whether a hint is a strftime pattern (`%b %Y`) rather than a number format containing `%`. */
export function isDateFormat(hint: string): boolean {
  return /%[-_]?[A-Za-z]/.test(hint) && !isNumberFormat(hint);
}

/** Directives in `pattern` that {@link formatDate} does not know and would print literally. */
export function unknownDateTokens(pattern: string): string[] {
  return [...pattern.matchAll(DIRECTIVE_RE)].filter((m) => m[2] !== '%' && !TOKENS[m[2]]).map((m) => m[0]);
}

interface WordedPattern {
  parts: DateParts;
  /** A clock after the date, which is written as it stands. */
  rest: string;
}

const worded = new Map<string, WordedPattern | null>();

/**
 * A pattern that names its month or weekday (`%a, %b %e, %Y`), as parts a language
 * can put in its own order. Null for any other pattern, `%d/%m/%Y` for example.
 */
function wordedPattern(pattern: string): WordedPattern | null {
  let found = worded.get(pattern);
  if (found === undefined) {
    const [date, rest = ''] = pattern.split(/(?=,? %-?[HI]:)/);
    const tokens = [...date.matchAll(DIRECTIVE_RE)].map((m) => m[2]);
    const wordsOnly = /^[ ,.]*$/.test(date.replace(DIRECTIVE_RE, '')) && tokens.every((token) => WORDS[token] || NUMBERS[token]);
    const parts: DateParts = Object.assign({}, ...tokens.map((token) => WORDS[token] ?? NUMBERS[token]));
    worded.set(pattern, (found = wordsOnly && tokens.some((token) => WORDS[token]) ? { parts, rest } : null));
  }
  return found;
}

/**
 * Format a date with a strftime-like pattern, e.g. `%b %Y` → "Jan 2024".
 * `%-d` drops the leading zero and `%_d` replaces it with a space. In another
 * language, a pattern with a named month or weekday also takes that language's order.
 */
export function formatDate(value: Date | number, pattern: string): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const language = activeLanguage();
  const words = language && wordedPattern(pattern);
  return words ? language.date(d, words.parts) + fillTokens(words.rest, d) : fillTokens(pattern, d);
}

function fillTokens(pattern: string, d: Date): string {
  const language = activeLanguage();
  return pattern.replace(DIRECTIVE_RE, (directive: string, flag: string | undefined, token: string) => {
    if (token === '%') return '%';
    if (!TOKENS[token]) return directive;
    const text = language && WORDS[token] ? language.date(d, WORDS[token]) : TOKENS[token](d);
    return flag ? text.replace(/^0+(?=\d)/, (zeros) => (flag === '-' ? '' : ' '.repeat(zeros.length))) : text;
  });
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
/** Shorter than February, so monthly ticks that start with it still read as months. */
const MONTH = 27 * DAY;
const YEAR = 365 * DAY;

/**
 * Smart, span-aware label for a tick on a time axis. Picks granularity from the
 * distance between adjacent ticks so labels stay compact and legible.
 */
export function smartDate(value: Date | number, stepMs: number): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  if (stepMs < DAY) {
    // Midnight names the day, or a multi-day axis would read "12:00, 00:00, 12:00…".
    if (startOfLocalDay(d).getTime() === d.getTime()) return formatDate(d, '%b %e');
    if (stepMs < SECOND) return formatDate(d, '%H:%M:%S.%L');
    return formatDate(d, stepMs < MINUTE ? '%H:%M:%S' : '%H:%M');
  }
  if (stepMs < MONTH) return formatDate(d, '%b %e');
  return formatDate(d, stepMs < YEAR ? '%b %Y' : '%Y');
}

/** A standalone, context-free pretty date used by tooltips. */
export function prettyDate(value: Date | number): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const hasTime = d.getHours() !== 0 || d.getMinutes() !== 0 || d.getSeconds() !== 0;
  return hasTime ? formatDate(d, '%b %e, %Y %H:%M') : formatDate(d, '%b %e, %Y');
}
