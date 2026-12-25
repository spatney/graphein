/**
 * The `parse` transform: columns of text read as numbers or dates, in place. Also
 * tells how a column would read, so the validator can propose it.
 */

import type { Datum } from '../../types';
import type { ParseKind, ParseTransform } from './types';
import { accessor } from '../../util/data';
import { dayFirstDate, parseDate } from '../../util/calendar';

/** What people type for "no value". Only a column being parsed reads them so: elsewhere "NA" may well be Namibia. */
const NO_VALUE_RE = /^(?:n\/?a|#n\/a|nan|null|none|[-–—])?$/i;

const CURRENCY = '[A-Z]{0,3}\\p{Sc}|(?:USD|EUR|GBP|JPY|CNY|INR|AUD|CAD|CHF|SEK|NOK|DKK|NZD|SGD|HKD|KRW|BRL|MXN|ZAR|PLN|TRY)(?![A-Z])';
/** Sign, currency, sign, digits, exponent, gap, what follows. */
const NUMBER_RE = /* @__PURE__ */ new RegExp(
  `^([-+−]?)\\s*(${CURRENCY})?\\s*([-+−]?)\\s*(\\d(?:[\\d.,'’\\s]*\\d)?|[.,]\\d+)([eE][-+]?\\d+)?(\\s*)(.*)$`, 'u');
/** After the digits: an abbreviation, a currency, or both. */
const ENDING_RE = /* @__PURE__ */ new RegExp(`^(k|K|m{1,2}|M{1,2}|[Mm]n|[bB]n?|[tT]n?)?\\s*(${CURRENCY})?$`, 'u');
const POWERS: Readonly<Record<string, number>> = { k: 3, m: 6, b: 9, t: 12 };

interface NumberText {
  value: number;
  /** What it counts: `%`, a currency or a unit. Empty for a bare number. */
  unit: string;
  /** Space between the number and its unit. */
  gap: string;
  /** Written in thousands or millions, as in `1.2M`. */
  short: boolean;
  decimals: number;
}

/** Whole and decimal digits, when they are grouped the usual way. Codes such as `007` are not numbers. */
function splitDigits(text: string, decimalComma: boolean): [whole: string, decimals: string] | undefined {
  const at = text.lastIndexOf(decimalComma ? ',' : '.');
  const whole = at < 0 ? text : text.slice(0, at);
  const decimals = at < 0 ? '' : text.slice(at + 1);
  const grouped = decimalComma ? /^[1-9]\d{0,2}(?=([.\s'’]))(?:\1\d{3})+$/ : /^[1-9]\d{0,2}(?=([,\s'’]))(?:\1\d{3})+$|^[1-9]\d?(?:,\d{2})+,\d{3}$/;
  if (/\D/.test(decimals) || !(/^(?:0|[1-9]\d*)?$/.test(whole) || grouped.test(whole))) return undefined;
  return [whole.replace(/\D/g, ''), decimals];
}

function readNumber(text: string, decimalComma: boolean): NumberText | undefined {
  const bracketed = /^\((.+)\)$/.exec(text);
  const parts = NUMBER_RE.exec(bracketed ? bracketed[1].trim() : text);
  const digits = parts && splitDigits(parts[4], decimalComma);
  if (!parts || !digits) return undefined;
  const [, sign, prefix, innerSign, , exponent = 'e0', gap, tail] = parts;
  const ending = ENDING_RE.exec(tail);
  const currency = prefix ?? ending?.[2];
  // `5 m` is metres and `5 mm` millimetres, unless it is money.
  const letters = ending?.[1] && (currency || !/^(?:mm?|b|t)$/.test(ending[1])) ? ending[1] : '';
  const unit = currency ?? (letters ? '' : tail);
  if (/[\d\s]/.test(unit) || unit.length > 12 || (sign && innerSign)) return undefined;
  const power = (letters ? POWERS[letters[0].toLowerCase()] : unit === '%' ? -2 : 0) + Number(exponent.slice(1));
  const size = Number(`${digits[0] || 0}.${digits[1]}e${power}`);
  // An id too long to be exact is not a quantity.
  if (!Number.isFinite(size) || (!digits[1] && !power && !Number.isSafeInteger(size))) return undefined;
  const negative = Boolean(bracketed) || /[-−]/.test(sign + innerSign);
  return { value: negative ? -size : size, unit, gap: unit ? gap : '', short: letters !== '', decimals: digits[1].length };
}

function unixDate(value: number): Date | null {
  if (Number.isInteger(value) && value >= 1000 && value <= 3000) return new Date(value, 0, 1);
  if (value >= 2e4 && value < 8e4) return new Date(1899, 11, 30 + Math.floor(value), 0, 0, Math.round((value % 1) * 86400));
  if (value >= 1e7 && value < 1e8) return parseDate(String(value));
  return parseDate(Math.abs(value) < 1e11 ? value * 1000 : value);
}

/** Reads one value of a column: undefined when it does not read as the column should. */
type Reader = (value: unknown) => number | Date | null | undefined;

function numberReader(values: Iterable<unknown>, decimalComma: boolean): Reader {
  let unit = '';
  for (const value of values) {
    if (typeof value === 'string') unit = readNumber(value.trim(), decimalComma)?.unit ?? '';
    if (unit) break;
  }
  return (value) => {
    if (typeof value === 'number') return value;
    if (typeof value !== 'string') return undefined;
    const text = value.trim();
    if (NO_VALUE_RE.test(text)) return null;
    const read = readNumber(text, decimalComma);
    // A bare 5 among kilograms counts the same thing; among percentages it could be 5% or 500%.
    return read && (read.unit === unit || (!read.unit && (unit !== '%' || read.value === 0))) ? read.value : undefined;
  };
}

function dateReader(dayFirst: boolean): Reader {
  return (value) => {
    if (typeof value === 'number') return unixDate(value) ?? undefined;
    if (typeof value !== 'string') return value instanceof Date ? value : undefined;
    const text = value.trim();
    if (NO_VALUE_RE.test(text)) return null;
    // 05/13/2024 among dates written day first is a mistake, not May 13.
    const written = dayFirst ? dayFirstDate(text) : undefined;
    const date = written === undefined ? parseDate(text) ?? (/^\d{9,13}$/.test(text) ? unixDate(Number(text)) : null) : written;
    return date ?? undefined;
  };
}

function columnReader(kind: ParseKind, values: Iterable<unknown>): Reader {
  return kind === 'date' || kind === 'dayFirst' ? dateReader(kind === 'dayFirst') : numberReader(values, kind === 'decimalComma');
}

function* column(rows: readonly Datum[], read: (row: Datum) => unknown): Generator<unknown> {
  for (const row of rows) yield read(row);
}

/** Apply a {@link ParseTransform}: the listed columns hold numbers or dates afterwards, where they read as such. */
export function applyParse({ parse }: ParseTransform, data: Datum[]): Datum[] {
  const columns = Object.entries(parse).map(([field, kind]) => {
    const read = accessor(field);
    const convert = columnReader(kind, column(data, read));
    return { field, read, convert };
  });
  return data.map((row) => {
    const next = { ...row };
    for (const { field, read, convert } of columns) {
      const value = read(row);
      const parsed = value == null ? undefined : convert(value);
      if (parsed !== undefined) next[field] = parsed;
    }
    return next;
  });
}

/** How a column of text reads, when all of it does. */
export interface ReadableText {
  kind: ParseKind;
  /** A value written the way the column writes them. */
  example: string;
  /** Number format that writes values the way the column did. */
  format?: string;
}

/** What `parse` would make of a column that should be numbers or dates; undefined when some of it stays text. */
export function readableText(rows: readonly Datum[], field: string, type: 'quantitative' | 'temporal'): ReadableText | undefined {
  const read = accessor(field);
  const kinds: ParseKind[] = type === 'temporal' ? ['date', 'dayFirst'] : ['number', 'decimalComma'];
  // Most text is neither, which its first value tells.
  const first = rows.find((row) => typeof read(row) === 'string' && !NO_VALUE_RE.test(String(read(row)).trim()));
  for (const kind of kinds) {
    if (!first || columnReader(kind, [read(first)])(read(first)) === undefined) continue;
    const convert = columnReader(kind, column(rows, read));
    let example: string | undefined;
    let readable = true;
    for (const row of rows) {
      const value = read(row);
      if (value == null || value === '') continue;
      const parsed = convert(value);
      readable = parsed !== undefined;
      if (!readable) break;
      // Prefer an example that shows why the column needs reading.
      if (parsed !== null && typeof value === 'string' && (example === undefined || !Number.isNaN(Number(example)))) example = value.trim();
    }
    if (readable && example !== undefined) {
      return { kind, example, ...(type === 'quantitative' ? { format: writtenFormat(rows, read, kind === 'decimalComma') } : {}) };
    }
  }
  return undefined;
}

/** One number written as text, as in `"$1,234"` or `"72%"`, and the format that writes it so. */
export function readFigure(text: string): { value: number; format?: string } | undefined {
  const { value } = readNumber(text.trim(), false) ?? {};
  return value === undefined ? undefined : { value, format: writtenFormat([{ text }], accessor('text'), false) };
}

/** {@link readableText} for a column nobody has said anything about: numbers, else dates that need a step to be read. */
export function readableColumn(rows: readonly Datum[], field: string): ReadableText | undefined {
  const numbers = readableText(rows, field, 'quantitative');
  if (numbers) return numbers;
  const dates = readableText(rows, field, 'temporal');
  const read = accessor(field);
  const plain = dates?.kind === 'date' && rows.every((row) => [undefined, null, ''].includes(read(row) as null) || parseDate(read(row)) !== null);
  return plain ? undefined : dates;
}

/** The format hint for numbers written like the column's own text. */
function writtenFormat(rows: readonly Datum[], read: (row: Datum) => unknown, decimalComma: boolean): string | undefined {
  let decimals = 0;
  let short = false;
  let counted: NumberText | undefined;
  for (const row of rows) {
    const value = read(row);
    const number = typeof value === 'string' ? readNumber(value.trim(), decimalComma) : undefined;
    if (!number) continue;
    decimals = Math.max(decimals, number.decimals);
    short ||= number.short;
    if (number.unit) counted ??= number;
  }
  const { unit = '', gap = '' } = counted ?? {};
  const digits = `.${Math.min(decimals, 2)}`;
  // Cents keep their zeros; other decimals only show where there are some.
  const trimmed = decimals ? `${digits}~` : digits;
  if (unit === '%') return `${trimmed}%`;
  const currency = /\p{Sc}/u.test(unit) ? unit : '';
  if (short) return `${currency}${digits}s`;
  if (currency) return `${currency},${digits}f`;
  return unit ? `,${trimmed}f${/^[A-Z]{3}$/.test(unit) ? ' ' : gap}${unit}` : undefined;
}
