/**
 * Tables as people send them, brought into the shape charts read: numbers and dates
 * written as text are parsed, and measures spread over columns (`2022`, `2023`, or
 * `revenue` and `costs`) are unfolded into rows. The steps go into the recommended
 * spec, so its data stays as it was sent.
 */

import type { Datum } from '../types';
import type { ChartSpec } from '../spec/types';
import type { FoldTransform, ParseTransform } from '../spec/transform/types';
import { applyFold } from '../spec/transform/fold';
import { applyParse, readableColumn } from '../spec/transform/parse';
import { isCalendarNames } from '../spec/transform/order';
import { accessor, looksTemporal, toDate } from '../util/data';
import type { DetailedColumnProfile } from '../util/profile';

export interface ReadTable {
  rows: Datum[];
  step?: ParseTransform;
  /** Format that writes a column's values the way its text did. */
  formats: Readonly<Record<string, string>>;
}

/** Read every column of text that holds numbers or dates throughout. */
export function readTable(rows: Datum[], columns: readonly DetailedColumnProfile[]): ReadTable {
  const parse: ParseTransform['parse'] = {};
  const formats: Record<string, string> = {};
  for (const { field, type, valid } of columns) {
    if (type !== 'nominal' || valid === 0) continue;
    const text = readableColumn(rows, field);
    if (!text) continue;
    parse[field] = text.kind;
    if (text.format) formats[field] = text.format;
  }
  if (!Object.keys(parse).length) return { rows, formats };
  const step = { parse };
  return { rows: applyParse(step, rows), step, formats };
}

const PERIOD_NAMES: readonly (readonly [name: string, pattern: RegExp])[] = [
  ['year', /^(?:fy|cy)?[-_ ]?(?:19|20)\d{2}$/i],
  ['quarter', /^(?:(?:19|20)\d{2}[-_ ]?)?q[1-4](?:[-_ ]?(?:19|20)?\d{2})?$/i],
  ['month', /^(?:month|m)[-_ ]?\d{1,2}$/i],
  ['week', /^(?:week|wk|w)[-_ ]?\d{1,2}$/i],
  ['day', /^(?:day|d)[-_ ]?\d{1,3}$/i],
];

/** What the columns of a table are, when each one is a period: `year` for `2022, 2023`. */
function periodOf(fields: readonly string[]): string | undefined {
  if (isCalendarNames(fields)) return /^(?:mon|tue|wed|thu|fri|sat|sun)/i.test(fields[0]) ? 'weekday' : 'month';
  const named = PERIOD_NAMES.find(([, pattern]) => fields.every((field) => pattern.test(field)));
  if (named) return named[0];
  return fields.every((field) => looksTemporal(field) || (/[a-z]/i.test(field) && toDate(field) !== null)) ? 'date' : undefined;
}

/** Quantities that never share an axis with amounts, by what their column is called. */
export const FRACTION_NAME = /%|(?:^|[^a-z])(?:pct|percent|percentage|rate|ratio|share|margin)(?:$|[^a-z])/i;
const COUNT_NAME = /(?:^|[^a-z])(?:count|qty|quantity|units|number|num|orders|users|customers|visitors|visits|sessions|clicks|views|signups|headcount)(?:$|[^a-z])/i;

/** Largest factor between two measures that still both read on one axis. */
const SHARED_SCALE = 25;

/** The largest value a measure reaches, whatever its sign. */
export function measureSize({ quantitative: { range } }: DetailedColumnProfile): number {
  return range ? Math.max(Math.abs(range[0]), Math.abs(range[1])) : 0;
}

/** The measures that can share an axis with the largest one: the same sort of quantity, on a similar scale. */
export function sharesAxis(columns: readonly DetailedColumnProfile[], formats: ReadTable['formats']): DetailedColumnProfile[] {
  const kind = ({ field }: DetailedColumnProfile): string => {
    const name = field.replace(/([a-z])([A-Z])/g, '$1 $2');
    return `${FRACTION_NAME.test(name) ? 'fraction' : COUNT_NAME.test(name) ? 'count' : 'amount'} ${formats[field] ?? ''}`;
  };
  const largest = columns.reduce((best, column) => (measureSize(column) > measureSize(best) ? column : best));
  return columns.filter((column) => kind(column) === kind(largest) && measureSize(column) * SHARED_SCALE >= measureSize(largest));
}

export interface UnfoldedTable {
  /** The rows after `step`, without the measures it unfolded or left aside. */
  rows: Datum[];
  step: FoldTransform;
  /** The column that tells the rows of the original table apart. */
  by: string;
  /** The new column naming the unfolded ones. */
  key: string;
  /** The columns that became rows. */
  fields: string[];
  /** Whether those columns are periods of time, so nothing but time tells them apart. */
  periods: boolean;
  format?: string;
}

/**
 * Unfold the measures of a table whose rows are otherwise told apart by one column.
 * Undefined when they are not one quantity spread over columns, nor several that
 * could share an axis.
 */
export function unfoldTable(
  rows: Datum[], measures: readonly DetailedColumnProfile[], others: readonly DetailedColumnProfile[], formats: ReadTable['formats'],
): UnfoldedTable | undefined {
  const [row] = others;
  if (rows.length < 2 || measures.length < 2 || others.length !== 1 || row.cardinality !== rows.length) return undefined;
  const period = periodOf(measures.map(({ field }) => field));
  const fields = (period ? measures : sharesAxis(measures, formats)).map(({ field }) => field);
  if (fields.length < 2) return undefined;
  const names = new Set([row, ...measures].map(({ field }) => field));
  const [key, value] = [period ?? 'measure', 'value'].map((name) => (names.has(name) ? `${name}_` : name));
  const step: FoldTransform = { fold: fields, as: [key, value] };
  const [format] = fields.map((field) => formats[field]);
  const read = accessor(row.field);
  return {
    rows: applyFold(step, rows).map((long) => {
      const name = long[key] as string;
      return { [row.field]: read(long), [key]: /^\d{4}$/.test(name) ? Number(name) : name, [value]: long[value] };
    }),
    step, by: row.field, key, fields, periods: period !== undefined,
    ...(format && fields.every((field) => formats[field] === format) ? { format } : {}),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function formatted(value: unknown, formats: ReadTable['formats']): unknown {
  if (Array.isArray(value)) return value.map((item) => formatted(item, formats));
  if (!isObject(value)) return value;
  const next = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, formatted(child, formats)]));
  return typeof next.field === 'string' && formats[next.field] && next.format === undefined ? { ...next, format: formats[next.field] } : next;
}

/** Give the parts of a spec that show these columns their formats. */
export function withFormats(spec: ChartSpec, formats: ReadTable['formats']): ChartSpec {
  if (!Object.keys(formats).length) return spec;
  const next: Record<string, unknown> = { ...spec };
  for (const key of ['encoding', 'layers', 'columns', 'values']) if (next[key] !== undefined) next[key] = formatted(next[key], formats);
  const value = isObject(next.value) ? next.value.field : undefined;
  if (typeof value === 'string' && formats[value]) next.format ??= formats[value];
  return next as unknown as ChartSpec;
}
