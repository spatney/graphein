/** Text comparison helpers. */

const NON_ASCII = /[\u0080-\uffff]/;
const COMBINING_MARKS = /[\u0300-\u036f]/g;

/**
 * Case- and accent-insensitive form of a string, so "cafe" finds "Café". ASCII
 * text skips Unicode normalization: this runs per row while a search filters.
 */
export function foldText(value: string): string {
  return (NON_ASCII.test(value) ? value.normalize('NFD').replace(COMBINING_MARKS, '') : value).toLowerCase();
}
