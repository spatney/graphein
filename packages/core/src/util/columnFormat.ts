import { decimalPlaces } from '../format';
import type { Datum } from '../types';
import { holdsYears } from './years';

const IDENTIFIER_NAME = /(?:^|[_.\s-])(?:id|identifier|zip|postal|postcode|code|sku)(?:$|[_.\s-])/;

/** Column names such as `order_id`, `productCode` or `ZIP`, whose numbers name things. */
export function namesIdentifier(field: string): boolean {
  return IDENTIFIER_NAME.test(field.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase());
}

/**
 * Whether the numbers of a column are names rather than quantities: years and
 * identifiers. They are not summed, and thousands separators would misread them.
 */
export function holdsNames(rows: readonly Datum[], field: string): boolean {
  return namesIdentifier(field) || holdsYears(rows, field);
}

/** The format for a column's numbers: what the spec says, else thousands grouped unless they are names. */
export function columnFormat(rows: readonly Datum[], field: string, format?: string): string | undefined {
  return format ?? (holdsNames(rows, field) ? undefined : ',');
}

/** Numbers too small for this many decimals are easier to read in scientific notation. */
const MAX_DECIMALS = 6;

/**
 * A format that writes a column's numbers with the same decimals, so their digits line up:
 * as many as they have, up to what their range makes meaningful.
 */
export function alignedFormat(values: readonly number[]): string {
  let [low, high, decimals] = [Infinity, -Infinity, 0];
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
    decimals = Math.max(decimals, decimalPlaces(value));
  }
  if (decimals === 0) return ',';
  const span = high - low || Math.abs(high);
  const meaningful = span >= 1 ? 2 : 2 - Math.floor(Math.log10(span));
  return meaningful > MAX_DECIMALS ? ',' : `,.${Math.min(decimals, meaningful)}f`;
}
