/** Vega-Lite's data and transforms as rows and transform steps. */

import { aggregateRaw, type AggOp } from '../../pivot';
import type { Datum } from '../../types';
import { accessor } from '../../util/data';
import { dataFields } from '../../util/profile';
import { applyTransforms } from '../transform';
import { groupRows } from '../transform/group';
import type { AggregateOp, FilterPredicate, SortKey, TimeUnit, Transform, WindowOp } from '../transform/types';
import type { TrendlineConfig } from '../types';
import { AGG_OPS } from '../validate/common';
import { columnName, compact, isObject, list, number, object, objects, type Drop, type Json } from './shared';
import { columnCode, expressionPredicate, isShare, translateExpression, type Constants } from './vegaExpression';

/** Column names escape dots and brackets that belong to the name: `a\.b`, and index into lists: `a[0]`. */
export function fieldName(field: unknown): string {
  const path = String(field);
  return path.includes('\\') ? path.replace(/\\(.)/g, '$1') : path.replace(/\[(?:'([^']*)'|"([^"]*)"|(\d+))\]/g, '.$1$2$3').replace(/^\./, '');
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** A constant, with `{ year, month, date }` objects as ISO text; undefined for expressions and references. */
export function literal(value: unknown): unknown {
  if (!isObject(value) || value instanceof Date) return value;
  const { year, month, quarter, date, hours, minutes } = value;
  if (number(year) === undefined) return undefined;
  const ordinal = typeof month === 'string' ? MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1 : (number(month) ?? (number(quarter) ?? 0) * 3 - 2);
  const two = (part: unknown, fallback: number): string => String(number(part) ?? fallback).padStart(2, '0');
  const day = `${String(year)}-${two(Math.max(1, ordinal), 1)}-${two(date, 1)}`;
  return hours === undefined ? day : `${day}T${two(hours, 0)}:${two(minutes, 0)}`;
}


const OPS: Record<string, AggOp> = { average: 'mean', distinct: 'countDistinct', valid: 'count', q1: 'p25', q3: 'p75', stdevp: 'stdev', variancep: 'variance' };

/** The aggregate of the same meaning, or undefined for one there is no counterpart to. */
export function aggregateOp(name: unknown): AggOp | undefined {
  if (typeof name !== 'string') return undefined;
  return OPS[name] ?? (AGG_OPS.includes(name) ? (name as AggOp) : undefined);
}

/** A fit drawn as its own layer: the trendline it amounts to and the columns it relates. */
export interface Trend {
  config: TrendlineConfig;
  x: string;
  y: string;
}

/** Rows on their way to a chart: the inline data, and the steps they go through. */
export class Table {
  readonly steps: Transform[];
  /** Selections these rows are filtered by. */
  readonly selections: string[];
  trend?: Trend;
  /** Columns written for the encoding, by what they hold, so that channels asking for the same share one. */
  private readonly derived: Map<string, string>;
  private evaluated: Datum[] | undefined;

  constructor(public data: Datum[] = [], from?: Table) {
    this.steps = [...(from?.steps ?? [])];
    this.selections = [...(from?.selections ?? [])];
    this.derived = new Map(from?.derived);
    this.trend = from?.trend;
  }

  fork(): Table {
    return new Table(this.data, this);
  }

  add(...steps: Transform[]): void {
    this.steps.push(...steps);
    this.evaluated = undefined;
  }

  /** Take over rows that no step can produce. */
  bake(rows: Datum[]): void {
    this.data = rows;
    this.steps.length = 0;
    this.evaluated = undefined;
  }

  /** The rows after the steps so far. */
  get rows(): Datum[] {
    return (this.evaluated ??= applyTransforms(this.steps, this.data));
  }

  /** Whether another table holds the same rows, so that a chart can draw both from one. */
  equals(other: Table): boolean {
    return this.data === other.data && JSON.stringify(this.steps) === JSON.stringify(other.steps);
  }

  /** The properties of a chart that draws these rows. */
  get source(): Json {
    return { data: this.data, transform: this.steps.length > 0 ? this.steps : undefined };
  }

  /** The column holding `what`, written by the steps `make` returns for its name the first time it is asked for. */
  derive(what: string, wanted: string, fallback: string, make: (as: string) => Transform[]): string {
    const known = this.derived.get(what);
    if (known !== undefined) return known;
    const taken = new Set([...dataFields(this.rows), ...this.derived.values()]);
    const as = columnName(taken.has(wanted) ? fallback : wanted, fallback, taken);
    this.derived.set(what, as);
    this.add(...make(as));
    return as;
  }
}

export interface TimeColumn {
  steps: (as: string) => Transform[];
  /** What to call the column. */
  name: string;
  /** Months, weekdays or hours that come around again, rather than periods along a time axis. */
  repeats: boolean;
}

/** Repeating units with steps of their own. */
const CYCLES: Record<string, [unit: TimeUnit, name: string]> = {
  quarter: ['quarterName', 'quarter'], month: ['monthName', 'month'], day: ['weekday', 'weekday'], date: ['dayOfMonth', 'day'], hours: ['hourOfDay', 'hour'],
};
/** Other repeating units, as the text that names them. */
const CLOCKS: Record<string, [pattern: string, name: string]> = {
  week: ['W%V', 'week'], dayofyear: ['%j', 'day of year'], hoursminutes: ['%H:%M', 'time'], minutes: ['%M', 'minute'], seconds: ['%S', 'second'], dayhours: ['%u %a %H:00', 'weekday hour'],
};
/** The finest part of a unit decides how far it truncates. */
const PERIODS: readonly [suffix: RegExp, unit: TimeUnit][] = [
  [/seconds$/, 'second'], [/minutes$/, 'minute'], [/hours$/, 'hour'], [/(?:date|day|dayofyear)$/, 'day'], [/week$/, 'week'], [/month$/, 'month'], [/quarter$/, 'quarter'], [/year$/, 'year'],
];

/** A `timeUnit` such as `yearmonth` or `{ unit: 'month', utc: true }`, as the steps that compute it. */
export function timeColumn(timeUnit: unknown, field: string): TimeColumn | undefined {
  const given = String(isObject(timeUnit) ? timeUnit.unit : timeUnit).toLowerCase();
  const utc = given.startsWith('utc') || object(timeUnit).utc === true ? { utc: true } : {};
  const unit = given.replace(/^utc|^binned(?:utc)?/, '');
  if (CYCLES[unit]) {
    const [own, name] = CYCLES[unit];
    return { name, repeats: true, steps: (as) => [{ timeUnit: own, field, as, ...utc }] };
  }
  if (CLOCKS[unit]) {
    const [pattern, name] = CLOCKS[unit];
    return { name, repeats: true, steps: (as) => [{ calculate: `format(${columnCode(field)}, '${pattern}')`, as }, { sort: { field: as } }] };
  }
  const own = PERIODS.find(([suffix]) => suffix.test(unit))?.[1];
  if (!own) return undefined;
  if (unit.startsWith('year')) return { name: own, repeats: false, steps: (as) => [{ timeUnit: own, field, as, ...utc }] };
  // Days of any year on one axis: move them all to the same leap year.
  return { name: own, repeats: false, steps: (as) => [{ calculate: `dateAdd(${columnCode(field)}, 2024 - year(${columnCode(field)}), 'year')`, as }, { timeUnit: own, field: as, as }] };
}

/** `bin` parameters that mean the same here. */
export function binOptions(bin: unknown): Json {
  const { maxbins, step, extent, nice } = object(bin);
  return compact({
    maxbins: Number.isInteger(maxbins) && (maxbins as number) > 0 ? maxbins : undefined,
    step: typeof step === 'number' && step > 0 ? step : undefined,
    extent: Array.isArray(extent) && extent.length === 2 && extent.every((end) => number(end) !== undefined) && extent[0] < extent[1] ? extent : undefined,
    nice: nice === false ? false : undefined,
  });
}

/** What a transform step may refer to outside itself. */
export interface Source {
  constants: Constants;
  /** The rows of a `data` property, or undefined when they are elsewhere. */
  rowsOf(data: unknown): Datum[] | undefined;
  drop: Drop;
}

const PARTS: Record<string, string> = { year: 'year', quarter: 'quarter', month: 'month', date: 'day', hours: 'hours', minutes: 'minutes' };
const TESTS: Record<string, string> = { equal: 'equals', lt: 'lt', lte: 'lte', gt: 'gt', gte: 'gte', valid: 'valid' };

/** A filter in the notation used here. `steps` receives the columns it needs computed first. */
function predicate(source: unknown, table: Table, { constants }: Source, steps: Transform[]): FilterPredicate | undefined {
  if (typeof source === 'string') {
    const simple = expressionPredicate(source, constants);
    if (simple) return simple;
    const calculate = translateExpression(source, constants);
    if (calculate === undefined) return undefined;
    const as = columnName('keep', 'keep', new Set(dataFields(table.rows)));
    steps.push({ calculate, as });
    return { field: as, equals: true };
  }
  if (!isObject(source)) return undefined;
  const inner = (part: unknown): FilterPredicate | undefined => predicate(part, table, { constants } as Source, steps);
  for (const key of ['and', 'or'] as const) {
    if (!Array.isArray(source[key])) continue;
    const parts = source[key].map(inner);
    return parts.length > 0 && parts.every((part) => part !== undefined) ? ({ [key]: parts } as FilterPredicate) : undefined;
  }
  if (source.not !== undefined) {
    const negated = inner(source.not);
    return negated && { not: negated };
  }
  if (typeof source.field !== 'string') return undefined;
  let field = fieldName(source.field);
  let plain = literal;
  if (source.timeUnit !== undefined) {
    const unit = String(source.timeUnit);
    const part = PARTS[unit];
    const column = part ? undefined : timeColumn(unit, field);
    if (!part && (!column || column.repeats)) return undefined;
    const from = field;
    field = columnName(part ?? column!.name, 'part', new Set(dataFields(table.rows)));
    steps.push(...(column ? column.steps(field) : [{ calculate: `${part}(${columnCode(from)})`, as: field }]));
    if (part) plain = (value) => (isObject(value) ? value[unit] : typeof value === 'string' && unit === 'month' ? MONTHS.indexOf(value.slice(0, 3).toLowerCase()) + 1 : value);
  }
  if (Array.isArray(source.oneOf)) return { field, oneOf: source.oneOf.map(plain) };
  if (Array.isArray(source.range) && source.range.length === 2) return { field, range: source.range.map(plain) } as FilterPredicate;
  const test = Object.keys(TESTS).find((name) => name in source);
  const value = test && plain(source[test]);
  return test && value !== undefined ? ({ field, [TESTS[test]]: value } as unknown as FilterPredicate) : undefined;
}

function sortKeys(sort: unknown): SortKey[] | undefined {
  const keys = objects(sort).filter(({ field }) => typeof field === 'string').map(({ field, order }): SortKey => ({ field: fieldName(field), ...(order === 'descending' ? { order } : {}) }));
  return keys.length > 0 ? keys : undefined;
}

const WINDOW_OPS: Record<string, WindowOp['op']> = { row_number: 'rowNumber', rank: 'rank', dense_rank: 'denseRank', lag: 'lag', lead: 'lead' };

/** A window calculation, which other than for ranks depends on the rows its frame spans. */
function windowOp({ op, field, param, as }: Json, frame: unknown): WindowOp | undefined {
  const [from, to] = Array.isArray(frame) ? frame : [null, 0];
  const base = { ...(typeof field === 'string' ? { field: fieldName(field) } : {}), as: typeof as === 'string' ? as : `${String(op)}_${String(field ?? '')}` };
  const own = WINDOW_OPS[String(op)];
  if (own) return { op: own, ...base, ...(number(param) !== undefined && param !== 1 ? { offset: number(param) } : {}) };
  if (from === null && to === 0) return op === 'sum' ? { op: 'cumsum', ...base } : op === 'count' ? { op: 'rowNumber', as: base.as } : undefined;
  if ((op === 'mean' || op === 'average') && number(from) !== undefined && number(to) !== undefined && from <= 0 && to >= 0) {
    return { op: 'movingAverage', ...base, frame: to === 0 ? 1 - from : [-from, to] };
  }
  return undefined;
}

function aggregation({ op, field, as }: Json): AggregateOp | undefined {
  const own = aggregateOp(op);
  if (!own || (own !== 'count' && typeof field !== 'string')) return undefined;
  return { op: own, ...(typeof field === 'string' ? { field: fieldName(field) } : {}), as: typeof as === 'string' ? as : `${String(op)}_${String(field ?? '')}` };
}

/** Every op as a definition, or undefined when one of them has no counterpart. */
function every<T>(sources: unknown, make: (source: Json) => T | undefined): T[] | undefined {
  const made = objects(sources).map(make);
  return made.length > 0 && made.every((one) => one !== undefined) ? (made as T[]) : undefined;
}

const names = (fields: unknown): string[] => list(fields).filter((field) => typeof field === 'string').map(fieldName);
const grouping = (fields: unknown): { groupby?: string[] } => (names(fields).length > 0 ? { groupby: names(fields) } : {});

const METHODS: Record<string, TrendlineConfig> = {
  linear: {}, log: { method: 'logarithmic' }, exp: { method: 'exponential' }, pow: { method: 'power' }, quad: { method: 'polynomial' }, poly: { method: 'polynomial', degree: 3 },
};

type Reader = (step: Json, table: Table, source: Source, next: unknown) => Transform[] | undefined;

/** Each transform by the property that names it. */
const READERS: Record<string, Reader> = {
  filter: ({ filter }, table, source) => {
    const selection = isObject(filter) ? filter.param ?? filter.selection : undefined;
    if (selection !== undefined) {
      table.selections.push(String(selection));
      return [];
    }
    const steps: Transform[] = [];
    const kept = predicate(filter, table, source, steps);
    return kept && [...steps, { filter: kept }];
  },
  calculate: ({ calculate, as }, _table, { constants }) => {
    const own = typeof calculate === 'string' ? translateExpression(calculate, constants) : undefined;
    return own === undefined || typeof as !== 'string' ? undefined : [{ calculate: own, as }];
  },
  aggregate: ({ aggregate, groupby }) => {
    const ops = every(aggregate, aggregation);
    return ops && [{ aggregate: ops, ...grouping(groupby) }];
  },
  bin: ({ bin, field, as }) => {
    const [start, end] = names(as);
    if (typeof field !== 'string' || start === undefined) return undefined;
    return [{ bin: fieldName(field), as: end === undefined ? start : [start, end], ...binOptions(bin) }];
  },
  timeUnit: ({ timeUnit, field, as }) => (typeof as === 'string' ? timeColumn(timeUnit, fieldName(field))?.steps(as) : undefined),
  fold: ({ fold, as }) => {
    const [key = 'key', value = 'value'] = names(as);
    return names(fold).length > 0 ? [{ fold: names(fold), as: [key, value] }] : undefined;
  },
  window: ({ window, frame, groupby, sort }) => {
    const ops = every(window, (op) => windowOp(op, frame));
    const keys = sortKeys(sort);
    return ops && [{ window: ops, ...grouping(groupby), ...(keys ? { sort: keys } : {}) }];
  },
  joinaggregate: ({ joinaggregate, groupby }, table, _source, next) => {
    const [only, ...others] = objects(joinaggregate);
    const share = object(next);
    // A total that the next step only divides by is a share.
    if (only?.op === 'sum' && others.length === 0 && typeof share.as === 'string' && isShare(share.calculate, fieldName(only.field), String(only.as))) {
      return [{ window: [{ op: 'share', field: fieldName(only.field), as: share.as }], ...grouping(groupby) }];
    }
    const ops = every(joinaggregate, aggregation);
    if (!ops) return undefined;
    // No step keeps rows beside the aggregate of their group, so compute it here.
    const joined = new Map<Datum, Datum>();
    for (const { rows } of groupRows(table.rows, names(groupby))) {
      const results = Object.fromEntries(ops.map(({ op, field, as }) => [as, aggregateRaw(field === undefined ? rows : rows.map(accessor(field)), op)]));
      for (const row of rows) joined.set(row, { ...row, ...results });
    }
    table.bake(table.rows.map((row) => joined.get(row)!));
    return [];
  },
  pivot: ({ pivot, value, groupby, op }) => {
    const own = op === undefined ? undefined : aggregateOp(op);
    if (typeof pivot !== 'string' || typeof value !== 'string' || names(groupby).length === 0 || (op !== undefined && !own)) return undefined;
    return [{ pivot: fieldName(pivot), value: fieldName(value), groupby: names(groupby), ...(own && own !== 'sum' ? { op: own } : {}) }];
  },
  impute: ({ impute, key, groupby, method, value }) => {
    if (typeof impute !== 'string' || typeof key !== 'string' || (method !== undefined && method !== 'value' && method !== 'mean')) return undefined;
    const filled = method === 'mean' ? { method: 'mean' as const } : { value: (value ?? 0) as number };
    return [{ impute: fieldName(impute), key: fieldName(key), ...grouping(groupby), ...filled }];
  },
  lookup: ({ lookup, from, as }, _table, { rowsOf }) => {
    const { data, key, fields } = object(from);
    const rows = rowsOf(data);
    if (!rows || typeof lookup !== 'string' || typeof key !== 'string' || names(fields).length === 0) return undefined;
    return [{ lookup: fieldName(lookup), from: { data: rows, key: fieldName(key), fields: names(fields) }, ...(names(as).length === names(fields).length ? { as: names(as) } : {}) }];
  },
  density: ({ density, groupby, bandwidth, extent, steps, as }) => {
    if (typeof density !== 'string') return undefined;
    const [value = 'value', height = 'density'] = names(as);
    return [{
      density: fieldName(density), ...grouping(groupby), ...binOptions({ extent }),
      ...(number(bandwidth) ? { bandwidth: number(bandwidth) } : {}), ...(number(steps) ? { steps: number(steps) } : {}), as: [value, height],
    }];
  },
  regression: ({ regression, on, method, order }, table) => {
    const config = METHODS[String(method ?? 'linear')];
    if (!config || typeof on !== 'string') return undefined;
    table.trend = { x: fieldName(on), y: fieldName(regression), config: { ...config, ...(method === 'poly' && number(order) ? { degree: number(order) } : {}) } };
    return [];
  },
  loess: ({ loess, on, bandwidth }, table) => {
    if (typeof on !== 'string') return undefined;
    table.trend = { x: fieldName(on), y: fieldName(loess), config: { method: 'loess', ...(number(bandwidth) ? { span: number(bandwidth) } : {}) } };
    return [];
  },
};

/** Put the rows through a view's own `transform`, noting each step that is lost. */
export function transformRows(transform: unknown, table: Table, source: Source, path: string): void {
  const steps = list(transform);
  for (let i = 0; i < steps.length; i++) {
    const step = object(steps[i]);
    const kind = Object.keys(READERS).find((name) => step[name] !== undefined);
    const before = table.steps.length;
    const own = kind && READERS[kind](step, table, source, steps[i + 1]);
    if (!own) source.drop(`${path}transform[${i}]`);
    else {
      table.add(...own);
      if (kind === 'joinaggregate' && own.length > 0 && table.steps.length > before) i++;
    }
  }
}
