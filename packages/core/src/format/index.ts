import { formatNumber, isNumberFormat } from './number';
import { formatDate, isDateFormat, prettyDate } from './date';
import { word } from './locale';
import { toDate, toNumber } from '../util/data';

/**
 * Format any field value for display. Routes by value type and an optional
 * format hint:
 *   - a hint with strftime directives (`%b %Y`) → date pattern
 *   - otherwise → number format mini-language (when the value is numeric)
 *   - Dates without a hint use a friendly default; everything else stringifies.
 *
 * Because JSON has no Date type, agent-authored specs pass dates as ISO-ish
 * strings. When a date hint is supplied for such a string we parse it and
 * format as a date, so e.g. a table column `{ format: '%b %e, %Y' }` over
 * `"2024-05-02"` renders `May 2, 2024` rather than the raw string.
 * An explicit numeric hint also formats numeric strings; without a hint strings
 * stay intact, including identifiers with leading zeros.
 */
export function formatValue(value: unknown, hint?: string): string {
  if (value == null) return '';
  if (value instanceof Date) return hint && isDateFormat(hint) ? formatDate(value, hint) : prettyDate(value);
  if (typeof value === 'number') {
    if (!hint || !isDateFormat(hint)) return formatNumber(value, hint);
    // A year column formatted with %Y holds years, not 2024 ms after the epoch.
    return hint === '%Y' && Number.isInteger(value) && value >= 1000 && value < 10_000
      ? String(value)
      : formatDate(value, hint);
  }
  if (typeof value === 'boolean') return word(value ? 'true' : 'false');
  if (typeof value === 'string') {
    if (!hint) return value;
    if (isNumberFormat(hint)) {
      const number = toNumber(value);
      return Number.isFinite(number) ? formatNumber(number, hint) : value;
    }
    const date = isDateFormat(hint) ? toDate(value) : null;
    return date ? formatDate(date, hint) : value;
  }
  return String(value);
}

/**
 * {@link formatValue} for a quantity, whose thousands are grouped unless a hint says
 * otherwise. Years and identifiers are numbers too, but `2,024` misreads them.
 */
export function formatMeasure(value: unknown, hint?: string): string {
  return formatValue(value, hint ?? (typeof value === 'number' ? ',' : undefined));
}

/**
 * A number to read at a glance, such as a headline, a label or a sentence: it keeps the
 * digits that matter. Text that looks a value up, like a tooltip, keeps them all. Where
 * figures are read side by side, the `largest` decides how many decimals each may have.
 */
export function roundFigure(value: number, largest = 0): number {
  const size = Math.abs(value);
  if (size === 0 || !Number.isFinite(value)) return value;
  const scale = Math.max(size, largest);
  const decimals = scale >= 10_000 ? 0 : scale >= 1 ? 2 : Math.min(100, 2 - Math.floor(Math.log10(scale)));
  // A small one among large ones keeps two digits of its own.
  return Number(size * 10 ** decimals < 10 ? value.toPrecision(2) : value.toFixed(decimals));
}

/** {@link formatMeasure} for a {@link roundFigure figure}; a format decides its digits itself. */
export function formatFigure(value: number, hint?: string, largest?: number): string {
  return formatMeasure(hint ? value : roundFigure(value, largest), hint);
}

/** The size of the largest finite number. */
export function largestOf(values: ArrayLike<number>): number {
  let largest = 0;
  for (let i = 0; i < values.length; i++) {
    const size = Math.abs(values[i]);
    if (size > largest && size < Infinity) largest = size;
  }
  return largest;
}

/** {@link formatFigure} for numbers that are read side by side, such as the labels of one chart. */
export function figurePrinter(values: ArrayLike<number>, hint?: string): (value: number) => string {
  const largest = hint ? 0 : largestOf(values);
  return (value) => formatFigure(value, hint, largest);
}

/**
 * The format for the ticks of an axis: its own, else the one its channel gives the values.
 * That may ask for decimals no tick has, so `$,.2f` reads `$2,000` on an axis of thousands.
 */
export function tickFormat(own: string | undefined, channel: string | undefined, ticks: readonly number[]): string | undefined {
  const [, digits, kind] = (own === undefined && /\.(\d+)([f%])/.exec(channel ?? '')) || [];
  if (!kind) return own ?? channel;
  const whole = ticks.every((tick) => Number((kind === '%' ? tick * 100 : tick).toFixed(Math.min(100, Number(digits)))) % 1 === 0);
  return whole ? channel!.replace(/\.\d+(?=[f%])/, '.0') : channel;
}

/** Decimal places in a finite number's plain decimal string (0 for integers). */
export function decimalPlaces(n: number): number {
  if (!Number.isFinite(n) || Number.isInteger(n)) return 0;
  const s = Math.abs(n).toString();
  if (s.indexOf('e') !== -1 || s.indexOf('E') !== -1) return 6; // sci-notation → cap
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

/**
 * Format one frame of a count-up / value tween so it never shows finer precision
 * than the final value. With an explicit format the decimals are already pinned,
 * so this defers to {@link formatMeasure}. With the smart default it mirrors the
 * final value's own precision (a whole-number target stays whole) — otherwise a
 * tween between integers would flash up to 6 decimals mid-animation.
 */
export function formatCountUp(displayValue: number, finalValue: number, hint?: string): string {
  if (hint) return formatValue(displayValue, hint);
  if (Number.isFinite(finalValue) && finalValue !== 0 && Math.abs(finalValue) < 1e-6) {
    const coefficient = Math.abs(finalValue).toExponential().split('e')[0];
    const precision = coefficient.replace('.', '').length;
    return formatValue(Number(displayValue.toPrecision(precision)));
  }
  const dp = decimalPlaces(finalValue);
  return formatMeasure(dp === 0 ? Math.round(displayValue) : Number(displayValue.toFixed(dp)));
}

export * from './number';
export * from './date';
export { BUILT_IN_WORDS, inLocale, withLocale, word, type BuiltInWord, type LocaleConfig } from './locale';
