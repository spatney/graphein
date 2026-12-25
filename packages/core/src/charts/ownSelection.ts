import type { Datum } from '../types';
import type { RenderContext } from './index';
import { constrainsRows, isEmptyValue, makeMatcher } from '../interaction/predicate';

/** Tests whether a row was picked in this very visual, or null when nothing (relevant to `rows`) is. */
export function ownSelection(context: RenderContext | undefined, rows: readonly Datum[]): ((row: Datum) => boolean) | null {
  const matchers = (context?.params ?? []).flatMap(({ name }) => {
    const value = context?.store?.get(name) ?? null;
    return value && !isEmptyValue(value) && constrainsRows(rows, value) ? [makeMatcher(value)] : [];
  });
  return matchers.length ? (row) => matchers.some((matches) => matches(row)) : null;
}
