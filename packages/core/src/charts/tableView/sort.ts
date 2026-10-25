import type { FieldType } from '../../types';
import { toDate, toNumber } from '../../util/data';

let collator: Intl.Collator | null = null;
function compareText(a: string, b: string): number {
  collator ??= new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return collator.compare(a, b);
}

const NUMBER = 0;
const TEXT = 1;
const MISSING = 2;

/**
 * Stable row order for one column, computed from precomputed typed keys rather
 * than coercing values inside the comparator: numbers (and dates) compare
 * numerically, text by a locale-aware natural collation of distinct strings,
 * and missing values always sort last in either direction.
 */
export function sortRowIndices(
  count: number,
  read: (index: number) => unknown,
  dir: 'asc' | 'desc',
  type?: FieldType,
): number[] {
  const cls = new Uint8Array(count);
  const num = new Float64Array(count);
  const rank = new Int32Array(count);
  const text: Array<string | undefined> = new Array(count);
  const distinct = new Map<string, number>();
  const temporal = type === 'temporal';
  for (let i = 0; i < count; i++) {
    const value = read(i);
    if (value == null || value === '') {
      cls[i] = MISSING;
      continue;
    }
    if (typeof value === 'number' || typeof value === 'boolean' || value instanceof Date) {
      const n = toNumber(value);
      if (Number.isFinite(n)) {
        num[i] = n;
        cls[i] = NUMBER;
      } else cls[i] = MISSING;
      continue;
    }
    const s = String(value);
    const n = temporal ? (toDate(s)?.getTime() ?? NaN) : toNumber(s);
    if (Number.isFinite(n)) {
      num[i] = n;
      cls[i] = NUMBER;
      continue;
    }
    cls[i] = TEXT;
    text[i] = s;
    distinct.set(s, 0);
  }
  if (distinct.size) {
    const sorted = [...distinct.keys()].sort(compareText);
    let r = 0;
    for (let i = 0; i < sorted.length; i++) {
      if (i > 0 && compareText(sorted[i - 1], sorted[i]) !== 0) r++;
      distinct.set(sorted[i], r);
    }
    for (let i = 0; i < count; i++) if (cls[i] === TEXT) rank[i] = distinct.get(text[i]!)!;
  }
  const sign = dir === 'desc' ? -1 : 1;
  const order = new Array<number>(count);
  for (let i = 0; i < count; i++) order[i] = i;
  return order.sort((a, b) => {
    const ca = cls[a];
    const cb = cls[b];
    if (ca !== cb) {
      if (ca === MISSING) return 1;
      if (cb === MISSING) return -1;
      return (ca - cb) * sign;
    }
    if (ca === MISSING) return a - b;
    const d = ca === NUMBER ? num[a] - num[b] : rank[a] - rank[b];
    return d > 0 ? sign : d < 0 ? -sign : a - b;
  });
}
