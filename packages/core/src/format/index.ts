import { formatNumber, isNumberFormat } from './number';
import { formatDate, prettyDate } from './date';
import { toDate, toNumber } from '../util/data';

/**
 * Format any field value for display. Routes by value type and an optional
 * format hint:
 *   - a hint containing `%` → strftime date pattern
 *   - otherwise → number format mini-language (when the value is numeric)
 *   - Dates without a hint use a friendly default; everything else stringifies.
 *
 * Because JSON has no Date type, agent-authored specs pass dates as ISO-ish
 * strings. When a `%` (date) hint is supplied for such a string we parse it and
 * format as a date, so e.g. a table column `{ format: '%b %e, %Y' }` over
 * `"2024-05-02"` renders `May 2, 2024` rather than the raw string.
 * An explicit numeric hint also formats numeric strings; without a hint strings
 * stay intact, including identifiers with leading zeros.
 */
export function formatValue(value: unknown, hint?: string): string {
  if (value == null) return '';
  if (value instanceof Date) {
    return hint && hint.indexOf('%') !== -1 ? formatDate(value, hint) : prettyDate(value);
  }
  if (typeof value === 'number') {
    if (hint && hint.indexOf('%') !== -1 && !isNumberFormat(hint)) {
      return formatDate(value, hint);
    }
    return formatNumber(value, hint);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') {
    if (hint && isNumberFormat(hint)) {
      const number = toNumber(value);
      return Number.isFinite(number) ? formatNumber(number, hint) : value;
    }
    if (hint && hint.indexOf('%') !== -1) {
      const d = toDate(value);
      if (d) return formatDate(d, hint);
    }
    return value;
  }
  return String(value);
}

/** Decimal places in a finite number's plain decimal string (0 for integers). */
function decimalPlaces(n: number): number {
  if (!Number.isFinite(n) || Number.isInteger(n)) return 0;
  const s = Math.abs(n).toString();
  if (s.indexOf('e') !== -1 || s.indexOf('E') !== -1) return 6; // sci-notation → cap
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

/**
 * Format one frame of a count-up / value tween so it never shows finer precision
 * than the final value. With an explicit format the decimals are already pinned,
 * so this defers to {@link formatValue}. With the smart default it mirrors the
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
  const q = dp === 0 ? Math.round(displayValue) : Number(displayValue.toFixed(dp));
  return formatValue(q, hint);
}

export * from './number';
export * from './date';
