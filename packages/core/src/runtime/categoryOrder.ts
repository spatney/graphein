import type { FieldType } from '../types';
import { toNumber, toTime } from '../util/data';
import type { CategoryRecord } from './categories';

/**
 * Put numeric and temporal categories in ascending order, so hours, years and
 * dates read left to right whatever order the rows come in. Nominal and ordinal
 * categories keep the data's order, which is often the intended one (weekdays,
 * stages, a ranking). Values that don't parse go last.
 */
export function orderCategories(records: CategoryRecord[], type: FieldType): CategoryRecord[] {
  if (type !== 'temporal' && type !== 'quantitative') return records;
  const read = type === 'temporal' ? toTime : toNumber;
  const position = new Map(records.map((record) => [record, read(record.raw)]));
  const at = (record: CategoryRecord): number => {
    const value = position.get(record)!;
    return Number.isNaN(value) ? Infinity : value;
  };
  return [...records].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
}
