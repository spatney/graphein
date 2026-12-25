/** The `aggregate` transform: group rows and summarize each group into one row. */

import type { Datum } from '../../types';
import type { AggregateTransform } from './types';
import { aggregateRaw } from '../../pivot';
import { accessor } from '../../util/data';
import { groupKeyRow, groupRows } from './group';

/**
 * Apply an {@link AggregateTransform}. Groups are emitted in first-seen order and
 * keep the **original** group-key values (not stringified). With no `groupby`,
 * the whole dataset collapses to a single summary row.
 */
export function applyAggregate(transform: AggregateTransform, data: Datum[]): Datum[] {
  const groupby = transform.groupby ?? [];
  return groupRows(data, groupby).map(({ keys, rows }) => {
    const out = groupKeyRow(groupby, keys);
    for (const agg of transform.aggregate) {
      const values = agg.field === undefined ? rows : rows.map(accessor(agg.field));
      out[agg.as] = aggregateRaw(values, agg.op);
    }
    return out;
  });
}
