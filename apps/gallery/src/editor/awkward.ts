/** Puts a spec's data through the things real data does: long names, gaps, outliers, too much of it. */
import { inferFieldType, listChartTypes, type AnySpec, type ChartSpec, type Datum } from 'graphein';
import { valueAt } from '../lib/json';

type Row = Record<string, unknown>;

/** The columns a spec uses, by what they hold. */
interface Columns {
  measures: string[];
  names: string[];
  /** The names that head the categories, when there are any. */
  category?: string;
  /** The position a dense line can be filled in along. */
  position?: string;
  series?: string;
}

interface AwkwardCase {
  id: string;
  label: string;
  applies(columns: Columns, spec: ChartSpec): boolean;
  apply(rows: Row[], columns: Columns): Row[];
}

const LONG = 'Enterprise Customer Success Operations, Western Region Division';
const DENSE = 10_000;
const MANY = 44;

/** A number between 0 and 1 that is always the same for the same `n`. */
const steady = (n: number) => {
  const value = Math.sin(n * 12.9898) * 43758.5453;
  return value - Math.floor(value);
};

const change = (rows: Row[], columns: string[], to: (value: unknown, row: number) => unknown): Row[] =>
  rows.map((row, index) => ({ ...row, ...Object.fromEntries(columns.filter((column) => column in row).map((column) => [column, to(row[column], index)])) }));

const measured = (to: (value: number, row: number) => unknown) => (rows: Row[], { measures }: Columns) =>
  change(rows, measures, (value, row) => (value === null || !Number.isFinite(Number(value)) ? value : to(Number(value), row)));

const hasMeasures = ({ measures }: Columns) => measures.length > 0;
const hasNames = ({ names }: Columns) => names.length > 0;

function many(rows: Row[], { category, measures }: Columns): Row[] {
  const groups = new Map<unknown, Row[]>();
  for (const row of rows) groups.set(row[category!], [...(groups.get(row[category!]) ?? []), row]);
  const originals = [...groups];
  return Array.from({ length: MANY }, (_, i) => {
    const [name, group] = originals[i % originals.length];
    const round = Math.floor(i / originals.length);
    const copies = round === 0 ? group : group.map((row) => ({ ...row, [category!]: `${name} ${round + 1}` }));
    return change(copies, measures, (value) => (round === 0 || typeof value !== 'number' ? value : Math.round(value * (0.4 + steady(i)))));
  }).flat();
}

function dense(rows: Row[], { position, series, measures }: Columns): Row[] {
  if (!position) {
    return Array.from({ length: DENSE }, (_, i) => change([rows[i % rows.length]], measures, (value) => (typeof value === 'number' ? value * (0.8 + steady(i) * 0.4) : value))[0]);
  }
  const lines = new Map<unknown, Row[]>();
  for (const row of rows) lines.set(series && row[series], [...(lines.get(series && row[series]) ?? []), row]);
  const isDate = typeof rows[0][position] === 'string';
  const number = (row: Row) => (isDate ? Date.parse(String(row[position])) : Number(row[position]));
  const perLine = Math.floor(DENSE / lines.size);
  return [...lines.values()].flatMap((line) =>
    Array.from({ length: perLine }, (_, i) => {
      const at = (i / Math.max(1, perLine - 1)) * (line.length - 1);
      const [from, to] = [line[Math.floor(at)], line[Math.ceil(at)]];
      const between = (a: number, b: number) => a + (b - a) * (at % 1);
      const x = between(number(from), number(to));
      const row = { ...from, [position]: isDate ? new Date(x).toISOString().slice(0, 19) : x };
      for (const measure of measures) {
        const [a, b] = [Number(from[measure]), Number(to[measure])];
        if (Number.isFinite(a) && Number.isFinite(b)) row[measure] = Math.round(between(a, b) * (0.97 + steady(i) * 0.06) * 100) / 100;
      }
      return row;
    }),
  );
}

/** Named after the library's own stress tests. */
const CASES: AwkwardCase[] = [
  { id: 'long-labels', label: 'Long names', applies: hasNames, apply: (rows, { names }) => change(rows, names, (value) => `${LONG} ${value}`) },
  { id: 'unicode-labels', label: 'Names in Japanese', applies: hasNames, apply: (rows, { names }) => change(rows, names, (value) => `売上高の推移・${value}`) },
  { id: 'many-categories', label: `${MANY} categories`, applies: ({ category }) => category !== undefined, apply: many },
  { id: 'dense-10k', label: '10,000 rows', applies: (_columns, { type }) => ['line', 'area', 'scatter', 'histogram', 'table'].includes(type), apply: dense },
  { id: 'single-row', label: 'One row', applies: () => true, apply: (rows) => rows.slice(0, 1) },
  { id: 'empty-data', label: 'No rows', applies: () => true, apply: () => [] },
  { id: 'null-values', label: 'Missing values', applies: hasMeasures, apply: (rows, columns) => measured((value, row) => (row === rows.length - 1 || row % 6 === 4 ? null : value))(rows, columns) },
  { id: 'mixed-sign', label: 'Negative values', applies: hasMeasures, apply: measured((value, row) => (row % 2 ? -value : value)) },
  { id: 'outlier', label: 'One outlier', applies: hasMeasures, apply: measured((value, row) => (row === 0 ? value * 100 : value)) },
  { id: 'all-equal', label: 'All values equal', applies: hasMeasures, apply: measured(() => 42) },
  { id: 'huge-numbers', label: 'Billions', applies: hasMeasures, apply: measured((value) => value * 1.234e9) },
  { id: 'tiny-numbers', label: 'Millionths', applies: hasMeasures, apply: measured((value) => value * 1e-6) },
];

/** Every column a spec mentions, in the order it mentions them. */
function mentioned(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) mentioned(item, found);
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (key === 'data' || key === 'geo') continue;
      if (typeof item === 'string' && /field$/i.test(key)) found.add(item);
      else if (Array.isArray(item) && ['rows', 'columns', 'levels', 'groupby', 'fold'].includes(key)) for (const name of item) if (typeof name === 'string') found.add(name);
      mentioned(item, found);
    }
  }
  return found;
}

/** The columns of its data that a spec uses. */
export function columnsUsed(spec: AnySpec): string[] {
  const rows = (spec as { data?: Row[] }).data ?? [];
  return [...mentioned(spec)].filter((column) => rows.some((row) => column in row));
}

/** The columns at the paths where a chart type takes one kind of thing, such as `encoding.x` or `levels[]`. */
function columnsFor(spec: ChartSpec, ...roles: string[]): string[] {
  const { fieldRoles } = listChartTypes().find(({ type }) => type === spec.type)!.capabilities!;
  return roles.flatMap((role) =>
    fieldRoles
      .filter((entry) => entry.role === role)
      .flatMap(({ path }) => {
        const value = valueAt(spec, path.split('[]')[0].split('.'));
        const items = path.endsWith('[]') && Array.isArray(value) ? [...value].reverse() : [value];
        return items.map((item) => (typeof item === 'string' ? item : (item as { field?: unknown } | undefined)?.field)).filter((field) => typeof field === 'string');
      }),
  );
}

function columnsOf(spec: ChartSpec, rows: Row[]): Columns {
  const places = columnsFor(spec, 'geography');
  const used = [...mentioned(spec)].filter((column) => !places.includes(column) && rows.some((row) => column in row));
  const kind = new Map(used.map((column) => [column, inferFieldType(rows as Datum[], column)]));
  const line = spec.type === 'line' || spec.type === 'area';
  const position = line ? columnsFor(spec, 'position').find((column) => kind.get(column) === 'quantitative' || kind.get(column) === 'temporal') : undefined;
  const names = used.filter((column) => kind.get(column) === 'nominal' || kind.get(column) === 'ordinal');
  return {
    measures: used.filter((column) => kind.get(column) === 'quantitative' && column !== position),
    names,
    category: columnsFor(spec, 'category', 'position', 'text', 'series').find((column) => names.includes(column)),
    position,
    series: columnsFor(spec, 'series')[0],
  };
}

type Mutable = { data?: Row[]; views?: { spec: ChartSpec & { data?: Row[] } }[] };

/** Rewrites every dataset in the spec. A dashboard's shared rows are used the way its views use them. */
function rewrite(spec: AnySpec, how: (rows: Row[], columns: Columns) => Row[]): AnySpec {
  const next = { ...spec } as unknown as Mutable;
  if (spec.type !== 'dashboard') {
    if (next.data?.length) next.data = how(next.data, columnsOf(spec, next.data));
    return next as unknown as AnySpec;
  }
  if (next.data?.length) {
    const rows = next.data;
    const each = spec.views.filter((view) => !('data' in view.spec)).map((view) => columnsOf(view.spec, rows));
    const all = (of: (columns: Columns) => string[]) => [...new Set(each.flatMap(of))];
    next.data = how(rows, { measures: all((columns) => columns.measures), names: all((columns) => columns.names), category: each.find((columns) => columns.category)?.category });
  }
  next.views = next.views!.map((view) => (view.spec.data?.length ? { ...view, spec: rewrite(view.spec, how) as ChartSpec } : view)) as Mutable['views'];
  return next as unknown as AnySpec;
}

/** The spec with the rows that `source`, an earlier version of it, had. */
export function withRowsOf(spec: AnySpec, source: AnySpec): AnySpec {
  const [next, from] = [{ ...spec }, source] as unknown as [Mutable, Mutable];
  if (from.data) next.data = from.data;
  if (next.views && from.views) {
    next.views = next.views.map((view, index) => {
      const rows = from.views![index]?.spec.data;
      return rows ? { ...view, spec: { ...view.spec, data: rows } as ChartSpec } : view;
    }) as Mutable['views'];
  }
  return next as unknown as AnySpec;
}

/** The cases that mean something for this spec's columns. */
export function awkwardCases(spec: AnySpec): { id: string; label: string }[] {
  const specs = spec.type === 'dashboard' ? spec.views.map((view) => ({ data: spec.data, ...view.spec }) as ChartSpec) : [spec];
  const each = specs.filter((one) => Array.isArray(one.data) && one.data.length > 0).map((one) => [columnsOf(one, one.data as Row[]), one] as const);
  return CASES.filter((option) => each.some(([columns, one]) => option.applies(columns, one)));
}

export function withAwkwardData(spec: AnySpec, id: string): AnySpec {
  const found = CASES.find((option) => option.id === id);
  return found ? rewrite(spec, found.apply) : spec;
}

/** The same chart a while later: every measure moves a little. Shows how the chart takes an update. */
export function withNewNumbers(spec: AnySpec, turn: number): AnySpec {
  return rewrite(spec, (rows, columns) =>
    measured((value, row) => {
      const next = value * (0.65 + steady(row + turn * 101) * 0.7);
      return Number.isInteger(value) ? Math.round(next) : Math.round(next * 100) / 100;
    })(rows, columns),
  );
}
