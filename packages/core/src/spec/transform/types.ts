/**
 * Declarative data transforms.
 *
 * A `transform` is an ordered pipeline that reshapes the `data` array *inside*
 * the spec — so an agent fixes data shape by editing validatable JSON instead of
 * pre-massaging rows in code. Every transform is plain JSON (no functions) and
 * pure: `applyTransforms` never mutates its input.
 *
 * The pipeline is applied before the chart model is built, so encodings can
 * reference fields the transforms produce (e.g. an `aggregate` output column).
 * Selections narrow the rows it starts from, so aggregates follow a cross-filter.
 */

import type { AggOp } from '../../pivot';
import type { Datum } from '../../types';

/** One aggregation within an {@link AggregateTransform}. */
export interface AggregateOp {
  /** Aggregation operation. `count` needs no `field`. */
  op: AggOp;
  /** Source column to aggregate (omit it to `count` rows). */
  field?: string;
  /** Output column receiving the aggregated value. */
  as: string;
}

/**
 * Group rows by `groupby` and summarize each group into a single output row.
 * Omitting `groupby` collapses the whole dataset into one row.
 */
export interface AggregateTransform {
  aggregate: AggregateOp[];
  groupby?: string[];
}

/**
 * Bucket a quantitative `bin` field into evenly sized bins. Drives the histogram
 * chart and any "distribution" view without pre-binning in user code.
 */
export interface BinTransform {
  /** Numeric column to bin. */
  bin: string;
  /**
   * Output column(s). A single name receives the bin **start**; a `[start, end]`
   * pair receives both edges (handy for histogram bars and range labels).
   */
  as: string | [string, string];
  /** Target bin count; a "nice" step approximates it. Default 10. */
  maxbins?: number;
  /** Explicit bin width. Overrides `maxbins` when set. */
  step?: number;
  /** Restrict binning to this `[min, max]`; values outside get a `null` bin. */
  extent?: [number, number];
  /** Snap the bin domain to round numbers (default true). */
  nice?: boolean;
}

/**
 * How a {@link ParseTransform} reads a column. Each also reads "N/A", "-" and the like as null.
 * - `number`: what reports write, such as `$1,200`, `12%` (0.12), `1.2M`, `(45)` for -45 and `45 kg`.
 * - `decimalComma`: the same with the comma as the decimal mark, as in `1.234,50`.
 * - `date`: dates, and also Unix seconds, `20240131` and spreadsheet day numbers.
 * - `dayFirst`: dates such as `31/01/2024`.
 */
export type ParseKind = 'number' | 'decimalComma' | 'date' | 'dayFirst';

/**
 * Read columns of text as numbers or dates, in place. Text that does not read that
 * way, or that counts something else than the rest of its column (`2 GB` among MB),
 * is left alone and reported.
 */
export interface ParseTransform {
  /** How to read each column, by column name. */
  parse: { [column: string]: ParseKind };
}

/**
 * A declarative, JSON predicate for {@link FilterTransform}. Leaf predicates test
 * one `field`; `and` / `or` / `not` compose them. Two numbers (or numeric
 * strings) compare numerically and anything else chronologically, so ISO strings
 * work as bounds. A date-only bound names its whole period: `lte: '2024-03'`
 * keeps all of March and `gt: '2024-03'` starts in April. `equals`, `ne` and
 * `oneOf` match dates by instant.
 */
export type FilterPredicate =
  | { field: string; equals: unknown }
  | { field: string; ne: unknown }
  | { field: string; oneOf: unknown[] }
  /** Inclusive on both ends; `null` leaves an end open. */
  | { field: string; range: [number | string | null, number | string | null] }
  /** Text containing this, ignoring case and accents. */
  | { field: string; contains: string }
  | { field: string; gt: number | string }
  | { field: string; gte: number | string }
  | { field: string; lt: number | string }
  | { field: string; lte: number | string }
  | { field: string; valid: boolean }
  | { and: FilterPredicate[] }
  | { or: FilterPredicate[] }
  | { not: FilterPredicate };

/** Keep only rows matching `filter`. */
export interface FilterTransform {
  filter: FilterPredicate;
}

/**
 * Gather several columns into key/value rows (wide → long). Each input row is
 * repeated once per folded column. Use it to turn a wide table into a tidy one a
 * `series` channel can split.
 */
export interface FoldTransform {
  fold: string[];
  /** Output `[key, value]` column names. Default `['key', 'value']`. */
  as?: [string, string];
}

/**
 * Calendar unit of a {@link TimeUnitTransform}. `year`…`second` truncate to the
 * start of the period. The repeating units compare periods with each other:
 * `quarterName` ("Q1"), `monthName` ("Jan"), `weekday` ("Mon"), `dayOfMonth`
 * (1–31) and `hourOfDay` (0–23).
 */
export type TimeUnit =
  | 'year'
  | 'quarter'
  | 'month'
  | 'week'
  | 'day'
  | 'hour'
  | 'minute'
  | 'second'
  | 'quarterName'
  | 'monthName'
  | 'weekday'
  | 'dayOfMonth'
  | 'hourOfDay';

/**
 * Reduce a temporal `field` to a calendar unit, writing it to `as`: a `Date` at
 * the start of the period, or the name/number of a repeating unit. Repeating
 * units also order the rows by it, so categories read Mon…Sun and Jan…Dec.
 */
export interface TimeUnitTransform {
  timeUnit: TimeUnit;
  field: string;
  as: string;
  /**
   * Read timestamps in UTC instead of local time, so buckets do not depend on
   * the viewer's time zone. Strings without a zone already mean calendar time.
   */
  utc?: boolean;
}

/**
 * Derive a new column from a **safe expression** evaluated per row, writing the
 * result to `as`. The expression language supports arithmetic, comparison,
 * logical and ternary operators, string concatenation, member access
 * (`datum['my field']`), and a whitelist of functions (e.g. `round`, `lower`,
 * `if`, `coalesce`). Bare identifiers reference row columns. It is parsed to an
 * AST and evaluated with **no `eval`/`Function`** and no access to globals.
 */
export interface CalculateTransform {
  calculate: string;
  as: string;
}

/** One sort level: numbers and dates in value order, month and weekday names in calendar order, then text. */
export interface SortKey {
  field: string;
  /** Default `ascending`. Missing values go last either way. */
  order?: 'ascending' | 'descending';
}

/** Order the rows (stable). Categories appear on an axis in row order, so this also orders bars. */
export interface SortTransform {
  sort: SortKey | SortKey[];
}

/** Keep the first `limit` rows, or the first `limit` of every `groupby` group. */
export interface LimitTransform {
  limit: number;
  groupby?: string[];
}

/**
 * Keep the `top` largest categories of `field`, ranked by an aggregate of `by`,
 * and roll the rest into one row. Produces one aggregated row per category (per
 * `groupby` combination), largest first and the rollup last.
 */
export interface TopTransform {
  /** How many categories to keep. */
  top: number;
  /** Category column. */
  field: string;
  /** Measure to aggregate; the result keeps this name. Omit it to count rows into `count`. */
  by?: string;
  /** Default `sum`. */
  op?: AggOp;
  /** Label of the rollup row (default `Other`), or `false` to drop the remaining categories. */
  other?: string | false;
  groupby?: string[];
}

/** Calculations of a {@link WindowTransform}. */
export type WindowOpName =
  | 'cumsum'
  | 'movingAverage'
  | 'rank'
  | 'denseRank'
  | 'rowNumber'
  | 'lag'
  | 'lead'
  | 'delta'
  | 'pctChange'
  | 'share';

/** One derived column of a {@link WindowTransform}. */
export interface WindowOp {
  /**
   * `cumsum` running total · `movingAverage` mean over `frame` · `rank` /
   * `denseRank` position with ties (1 = largest `field`, or first by `sort` without
   * one) · `rowNumber` 1-based position · `lag` / `lead` value `offset` rows
   * before / after · `delta` / `pctChange` change since `offset` rows before
   * (0.1 = +10%) · `share` fraction of the group total.
   */
  op: WindowOpName;
  /** Input column; not used by `rowNumber` and optional for ranks. */
  field?: string;
  /** Output column. */
  as: string;
  /** `movingAverage`: the number of trailing rows including the current one, or `[before, after]`. */
  frame?: number | [number, number];
  /** Row distance of `lag`, `lead`, `delta` and `pctChange` (default 1). */
  offset?: number;
}

/**
 * Add columns computed from neighbouring rows of the same `groupby` group,
 * walked in `sort` order (input order when omitted). Every row is kept, in place.
 */
export interface WindowTransform {
  window: WindowOp[];
  groupby?: string[];
  sort?: SortKey | SortKey[];
}

/**
 * Spread a column's distinct values into columns (long → wide; the inverse of
 * `fold`): one row per `groupby` combination, `null` where nothing matched.
 */
export interface PivotTransform {
  /** Column whose values become column names. */
  pivot: string;
  /** Column that fills them. */
  value: string;
  groupby: string[];
  /** How rows sharing a cell combine. Default `sum`. */
  op?: AggOp;
}

/** Rows joined in by a {@link LookupTransform}. */
export interface LookupSource {
  data: Datum[];
  /** Column of `data` matched against the `lookup` column; its first match wins. */
  key: string;
  /** Columns to copy from the matching row. */
  fields: string[];
}

/** Copy columns from another table by key (left join): unmatched rows stay, with `null`. */
export interface LookupTransform {
  /** Column of the current rows to match. */
  lookup: string;
  from: LookupSource;
  /** Output names for `from.fields`, in the same order. */
  as?: string[];
}

/**
 * Fill gaps: every `groupby` group gets a row for every `key` value seen in the
 * data, and missing `impute` values are filled in. Rows come out ordered by key.
 */
export interface ImputeTransform {
  /** Column to fill. */
  impute: string;
  /** Column that should be complete in every group, e.g. the month. */
  key: string;
  groupby?: string[];
  /**
   * `value` (default) writes `value`; `previous` repeats the last known value;
   * `linear` interpolates between known values; `mean` uses the group mean.
   */
  method?: 'value' | 'previous' | 'linear' | 'mean';
  /** Fill for method `value`, e.g. 0. */
  value?: number | string | boolean | null;
}

/**
 * Estimate a smooth distribution curve (Gaussian kernel density) of a numeric
 * column. Outputs one row per sample position and `groupby` group; each curve
 * has area 1.
 */
export interface DensityTransform {
  density: string;
  groupby?: string[];
  /** Kernel width in data units; wider is smoother. Chosen from the data by default. */
  bandwidth?: number;
  /** `[min, max]` to sample. Defaults to the data range plus three bandwidths. */
  extent?: [number, number];
  /** Number of sample positions (default 100). */
  steps?: number;
  /** Output `[value, density]` column names. Default `['value', 'density']`. */
  as?: [string, string];
}

/**
 * A single declarative transform step. Distinguished by its operator key
 * (`aggregate`, `bin`, `calculate`, `density`, `filter`, `fold`, `impute`,
 * `limit`, `lookup`, `parse`, `pivot`, `sort`, `timeUnit`, `top` or `window`);
 * a step carries exactly one. Applied in array order by {@link applyTransforms}.
 */
export type Transform =
  | AggregateTransform
  | BinTransform
  | FilterTransform
  | FoldTransform
  | TimeUnitTransform
  | CalculateTransform
  | SortTransform
  | LimitTransform
  | TopTransform
  | WindowTransform
  | PivotTransform
  | LookupTransform
  | ImputeTransform
  | DensityTransform
  | ParseTransform;

/**
 * Operator keys that identify a transform step (one per step). `sort` comes last:
 * a `window` step also carries one as an option.
 */
export const TRANSFORM_KINDS = [
  'aggregate',
  'bin',
  'filter',
  'fold',
  'timeUnit',
  'calculate',
  'limit',
  'top',
  'window',
  'pivot',
  'lookup',
  'impute',
  'density',
  'parse',
  'sort',
] as const;

export type TransformKind = (typeof TRANSFORM_KINDS)[number];

/** The operator of a step, or undefined when it has none. */
export function transformKind(step: object): TransformKind | undefined {
  return TRANSFORM_KINDS.find((kind) => kind in step);
}

/** Supported {@link TimeUnit} values, for validation/UX. */
export const TIME_UNITS: readonly TimeUnit[] = [
  'year',
  'quarter',
  'month',
  'week',
  'day',
  'hour',
  'minute',
  'second',
  'quarterName',
  'monthName',
  'weekday',
  'dayOfMonth',
  'hourOfDay',
];
