/**
 * Whether two specs describe the same chart.
 *
 * `<Chart spec={{ … }} />` makes a new object on every parent render; comparing
 * what it says keeps those renders from redrawing a chart that hasn't changed.
 * Data passed by reference compares instantly, and other data stops at the first
 * difference.
 */
export function sameSpec(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && sameSpec((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
  );
}
