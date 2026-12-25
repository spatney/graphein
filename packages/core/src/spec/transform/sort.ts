/** The `sort`, `limit` and `top` transforms: order rows and keep the leading ones. */

import type { Datum } from '../../types';
import type { LimitTransform, SortTransform, TopTransform } from './types';
import { aggregateRaw } from '../../pivot';
import { accessor, toKey } from '../../util/data';
import { groupKeyRow, groupRows } from './group';
import { sortRows } from './order';

export function applySort(transform: SortTransform, data: Datum[]): Datum[] {
  return sortRows(data, transform.sort);
}

export function applyLimit(transform: LimitTransform, data: Datum[]): Datum[] {
  const { limit, groupby } = transform;
  if (!groupby?.length) return data.slice(0, limit);
  const kept = new Set(groupRows(data, groupby).flatMap((group) => group.rows.slice(0, limit)));
  return data.filter((row) => kept.has(row));
}

/** Rows folded together by {@link applyTop} are labelled this unless `other` says otherwise. */
const OTHER_LABEL = 'Other';

type Category = { keys: unknown[]; rows: Datum[]; score: unknown };

/**
 * Apply a {@link TopTransform}. A category already named like the rollup joins it
 * instead of ranking, so the output never holds two rows with that label.
 */
export function applyTop(transform: TopTransform, data: Datum[]): Datum[] {
  const { top, field, by, op = 'sum', other = OTHER_LABEL, groupby = [] } = transform;
  const measureName = by ?? 'count';
  const summarize = (rows: Datum[]): unknown => (by === undefined ? rows.length : aggregateRaw(rows.map(accessor(by)), op));

  const categories: Category[] = groupRows(data, [field]).map((group) => ({ ...group, score: summarize(group.rows) }));
  const eligible = categories.filter((category) => other === false || toKey(category.keys[0]) !== other);
  const kept = sortRows(eligible, { field: 'score', order: 'descending' }).slice(0, top);
  const output = kept.map((category) => ({ name: category.keys[0], rows: category.rows }));
  if (other !== false) {
    const keep = new Set(kept);
    const rest = categories.filter((category) => !keep.has(category)).flatMap((category) => category.rows);
    if (rest.length) output.push({ name: other, rows: rest });
  }
  return output.flatMap(({ name, rows }) =>
    groupRows(rows, groupby).map((group) => ({
      ...groupKeyRow(groupby, group.keys),
      [field]: name,
      [measureName]: summarize(group.rows),
    })),
  );
}
