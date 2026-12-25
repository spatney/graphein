import { describe, expect, it } from 'vitest';
import type { Datum } from '../../types';
import { pivot } from '../../pivot';
import {
  applyAggregate,
  applyBin,
  applyFilter,
  applyFold,
  applyTimeUnit,
  applyTransforms,
  compilePredicate,
  computeBins,
} from './index';
import type { ImputeTransform, WindowOp, WindowTransform } from './types';
import { validateSpec } from '../validate';

const sales: Datum[] = [
  { region: 'East', category: 'A', sales: 100, date: '2024-01-15' },
  { region: 'East', category: 'B', sales: 150, date: '2024-02-20' },
  { region: 'West', category: 'A', sales: 50, date: '2024-01-05' },
  { region: 'West', category: 'B', sales: 75, date: '2024-03-11' },
  { region: 'West', category: 'A', sales: 125, date: '2024-02-28' },
];

describe('applyFilter', () => {
  it('keeps rows matching leaf predicates', () => {
    expect(applyFilter({ filter: { field: 'region', equals: 'West' } }, sales)).toHaveLength(3);
    expect(applyFilter({ filter: { field: 'sales', gt: 100 } }, sales)).toHaveLength(2);
    expect(applyFilter({ filter: { field: 'sales', gte: 100 } }, sales)).toHaveLength(3);
    expect(applyFilter({ filter: { field: 'category', oneOf: ['A'] } }, sales)).toHaveLength(3);
    expect(applyFilter({ filter: { field: 'region', ne: 'West' } }, sales)).toHaveLength(2);
  });

  it('composes predicates with and/or/not', () => {
    const both = applyFilter(
      { filter: { and: [{ field: 'region', equals: 'West' }, { field: 'sales', gte: 100 }] } },
      sales,
    );
    expect(both).toHaveLength(1);
    expect(both[0].sales).toBe(125);

    const either = applyFilter(
      { filter: { or: [{ field: 'sales', lt: 60 }, { field: 'sales', gt: 140 }] } },
      sales,
    );
    expect(either.map((r) => r.sales).sort((a, b) => (a as number) - (b as number))).toEqual([50, 150]);

    const negated = applyFilter({ filter: { not: { field: 'region', equals: 'West' } } }, sales);
    expect(negated).toHaveLength(2);
  });

  it('treats range bounds as temporal when comparing dates', () => {
    const q1 = applyFilter({ filter: { field: 'date', range: ['2024-01-01', '2024-01-31'] } }, sales);
    expect(q1.map((r) => r.region)).toEqual(['East', 'West']);
  });

  it('does not mutate the input array', () => {
    const copy = [...sales];
    applyFilter({ filter: { field: 'region', equals: 'West' } }, sales);
    expect(sales).toEqual(copy);
  });

  it('compiles an unknown leaf to match-nothing', () => {
    // @ts-expect-error — exercising the defensive runtime branch.
    const test = compilePredicate({ field: 'sales' });
    expect(sales.filter(test)).toHaveLength(0);
  });

  it('handles contains, valid, reversed temporal ranges, and invalid comparisons', () => {
    const data: Datum[] = [
      { name: 'Alpha', v: 1, date: '2024-01-01' },
      { name: 'beta', v: null, date: '2024-02-01' },
      { name: 'Gamma', v: Number.NaN, date: 'bad' },
    ];
    expect(applyFilter({ filter: { field: 'name', contains: 'AL' } }, data).map((r) => r.name)).toEqual(['Alpha']);
    expect(applyFilter({ filter: { field: 'city', contains: 'zurich' } }, [{ city: 'Zürich' }, { city: 'Bern' }])).toEqual([{ city: 'Zürich' }]);
    expect(applyFilter({ filter: { field: 'v', valid: false } }, data).map((r) => r.name)).toEqual(['beta', 'Gamma']);
    expect(applyFilter({ filter: { field: 'date', range: ['2024-02-28', '2024-01-15'] } }, data).map((r) => r.name)).toEqual([
      'beta',
    ]);
    expect(applyFilter({ filter: { field: 'name', gt: 'zzz' } }, data)).toHaveLength(0);
  });
});

describe('applyAggregate', () => {
  it('groups and summarizes into one row per group', () => {
    const out = applyAggregate(
      { groupby: ['region'], aggregate: [{ op: 'sum', field: 'sales', as: 'total' }] },
      sales,
    );
    expect(out).toEqual([
      { region: 'East', total: 250 },
      { region: 'West', total: 250 },
    ]);
  });

  it('counts rows when no field is given', () => {
    const out = applyAggregate(
      { groupby: ['region'], aggregate: [{ op: 'count', as: 'n' }] },
      sales,
    );
    expect(out).toEqual([
      { region: 'East', n: 2 },
      { region: 'West', n: 3 },
    ]);
  });

  it('collapses the whole dataset with no groupby', () => {
    const out = applyAggregate({ aggregate: [{ op: 'sum', field: 'sales', as: 'total' }] }, sales);
    expect(out).toEqual([{ total: 500 }]);
  });

  it('preserves first-seen group order', () => {
    const out = applyAggregate({ groupby: ['region'], aggregate: [{ op: 'count', as: 'n' }] }, sales);
    expect(out.map((r) => r.region)).toEqual(['East', 'West']);
  });

  it('skips non-numeric values in numeric aggregations', () => {
    const data: Datum[] = [{ v: '' }, { v: 'x' }, { v: '2' }, { v: Number.POSITIVE_INFINITY }];
    const out = applyAggregate(
      {
        aggregate: [
          { op: 'sum', field: 'v', as: 'sum' },
          { op: 'mean', field: 'v', as: 'mean' },
          { op: 'min', field: 'v', as: 'min' },
          { op: 'max', field: 'v', as: 'max' },
          { op: 'median', field: 'v', as: 'median' },
          { op: 'count', field: 'v', as: 'count' },
        ],
      },
      data,
    );
    expect(out).toEqual([{ sum: 2, mean: 2, min: 2, max: 2, median: 2, count: 4 }]);
  });

  it('uses the same numeric aggregation coercion in pivot cells', () => {
    const out = pivot(
      [
        { group: 'A', v: '' },
        { group: 'A', v: '2' },
        { group: 'A', v: Number.NaN },
      ],
      { rows: ['group'], values: [{ field: 'v', op: 'mean' }] },
    );
    const cell = out.rows[0].cellsByColumnKey.get('');
    expect(cell?.values[0]).toBe(2);
  });

  it('handles empty inputs, first/last, countDistinct, and composite group keys', () => {
    expect(applyAggregate({ aggregate: [{ op: 'count', as: 'n' }] }, [])).toEqual([{ n: 0 }]);
    const data: Datum[] = [
      { a: 'x', b: 1, v: '10' },
      { a: 'x', b: 1, v: '10' },
      { a: 'x', b: 2, v: '20' },
    ];
    const out = applyAggregate(
      {
        groupby: ['a', 'b'],
        aggregate: [
          { op: 'first', field: 'v', as: 'first' },
          { op: 'last', field: 'v', as: 'last' },
          { op: 'countDistinct', field: 'v', as: 'distinct' },
        ],
      },
      data,
    );
    expect(out).toEqual([
      { a: 'x', b: 1, first: 10, last: 10, distinct: 1 },
      { a: 'x', b: 2, first: 20, last: 20, distinct: 1 },
    ]);
  });
});

describe('computeBins / applyBin', () => {
  it('chooses a nice step approximating maxbins', () => {
    const layout = computeBins([0, 1, 2, 9, 10], { maxbins: 5 });
    expect(layout).not.toBeNull();
    expect(layout?.start).toBe(0);
    expect(layout?.step).toBe(2);
  });

  it('keeps every digit of an explicit step in the bin edges', () => {
    const out = applyBin({ bin: 'v', as: ['lo', 'hi'], step: 0.125, extent: [0, 1] }, [{ v: 0.3 }, { v: 0.9 }]);
    expect(out.map((r) => [r.lo, r.hi])).toEqual([[0.25, 0.375], [0.875, 1]]);
  });

  it('assigns each row a bin start and optional end', () => {
    const data: Datum[] = [{ v: 0 }, { v: 3 }, { v: 7 }, { v: 10 }];
    const out = applyBin({ bin: 'v', as: ['lo', 'hi'], step: 5, extent: [0, 10] }, data);
    expect(out.map((r) => [r.lo, r.hi])).toEqual([
      [0, 5],
      [0, 5],
      [5, 10],
      [5, 10],
    ]);
  });

  it('keeps the decimals of a fractional step in its edges', () => {
    const data: Datum[] = [{ v: 1 }, { v: 12.5 }, { v: 30 }, { v: 37.4 }];
    const out = applyBin({ bin: 'v', as: ['lo', 'hi'], step: 12.5 }, data);
    expect(out.map((r) => [r.lo, r.hi])).toEqual([[0, 12.5], [12.5, 25], [25, 37.5], [25, 37.5]]);
    const tenths = applyBin({ bin: 'v', as: ['lo', 'hi'], step: 0.1 }, [{ v: 0.3 }, { v: 0.1 + 0.2 }]);
    expect(tenths.map((r) => [r.lo, r.hi])).toEqual([[0.3, 0.4], [0.3, 0.4]]);
  });

  it('widens a step that needs more bins than the limit, onto the same grid', () => {
    expect(computeBins([0, 1e6], { step: 0.001, limit: 2000 })).toEqual({ start: 0, step: 500, count: 2000, requested: 1e9 });
    expect(computeBins([-1e308, 1e308], { step: 1e-300, limit: 2000 })!.count).toBeLessThanOrEqual(2000);
    expect(computeBins([0, 10], { step: 1, limit: 2000 })).toEqual({ start: 0, step: 1, count: 10 });
  });

  it('emits null bins for non-numeric or out-of-extent values', () => {
    const data: Datum[] = [{ v: 'x' }, { v: 100 }, { v: 5 }];
    const out = applyBin({ bin: 'v', as: 'b', step: 10, extent: [0, 10] }, data);
    expect(out.map((r) => r.b)).toEqual([null, null, 0]);
  });

  it('computes the bin domain from finite values only', () => {
    const data: Datum[] = [{ v: 1 }, { v: 2 }, { v: Number.POSITIVE_INFINITY }, { v: Number.NaN }];
    const out = applyBin({ bin: 'v', as: 'b', step: 1, nice: false }, data);
    expect(out.map((r) => r.b)).toEqual([1, 1, null, null]);
  });

  it('returns null layout for no finite values and handles singleton domains', () => {
    expect(computeBins([Number.NaN, Number.POSITIVE_INFINITY])).toBeNull();
    expect(computeBins([5, 5], { step: 2 })).toEqual({ start: 5, step: 2, count: 1 });
    const out = applyBin({ bin: 'v', as: ['lo', 'hi'] }, [{ v: 'x' }, { v: Number.NaN }]);
    expect(out).toEqual([
      { v: 'x', lo: null, hi: null },
      { v: Number.NaN, lo: null, hi: null },
    ]);
  });

  it('clamps edge values into the final bin and supports non-nice decimal starts', () => {
    const out = applyBin({ bin: 'v', as: ['lo', 'hi'], step: 0.2, extent: [0.1, 0.5], nice: false }, [
      { v: 0.1 },
      { v: 0.3 },
      { v: 0.5 },
      { v: 0.6 },
    ]);
    expect(out.map((r) => [r.lo, r.hi])).toEqual([
      [0.1, 0.3],
      [0.3, 0.5],
      [0.3, 0.5],
      [null, null],
    ]);
  });
});

describe('applyFold', () => {
  it('gathers columns into key/value rows (wide → long)', () => {
    const wide: Datum[] = [{ month: 'Jan', east: 1, west: 2 }];
    const out = applyFold({ fold: ['east', 'west'] }, wide);
    expect(out).toEqual([
      { month: 'Jan', east: 1, west: 2, key: 'east', value: 1 },
      { month: 'Jan', east: 1, west: 2, key: 'west', value: 2 },
    ]);
  });

  it('honors custom key/value names', () => {
    const wide: Datum[] = [{ id: 1, a: 10, b: 20 }];
    const out = applyFold({ fold: ['a', 'b'], as: ['metric', 'amount'] }, wide);
    expect(out.map((r) => [r.metric, r.amount])).toEqual([
      ['a', 10],
      ['b', 20],
    ]);
  });

  it('reads nested columns', () => {
    expect(applyFold({ fold: ['q.a'] }, [{ q: { a: 1 } }])[0]).toMatchObject({ key: 'q.a', value: 1 });
  });

  it('returns an empty array for empty input or no folded columns', () => {
    expect(applyFold({ fold: ['a'] }, [])).toEqual([]);
    expect(applyFold({ fold: [] }, [{ a: 1 }])).toEqual([]);
  });
});

describe('applyTimeUnit', () => {
  it('truncates timestamps to the start of a unit', () => {
    const data: Datum[] = [{ date: '2024-02-20' }];
    const month = applyTimeUnit({ timeUnit: 'month', field: 'date', as: 'm' }, data)[0].m as Date;
    expect(month.getFullYear()).toBe(2024);
    expect(month.getMonth()).toBe(1);
    expect(month.getDate()).toBe(1);

    const quarter = applyTimeUnit({ timeUnit: 'quarter', field: 'date', as: 'q' }, data)[0].q as Date;
    expect(quarter.getMonth()).toBe(0);
  });

  it('names repeating units and puts the rows in calendar order', () => {
    const rows: Datum[] = [{ d: '2024-05-12' }, { d: '2024-05-06' }, { d: '2024-05-08' }];
    expect(applyTimeUnit({ timeUnit: 'weekday', field: 'd', as: 'w' }, rows).map((r) => r.w)).toEqual(['Mon', 'Wed', 'Sun']);
    const [row] = applyTimeUnit({ timeUnit: 'monthName', field: 'd', as: 'm' }, rows);
    expect(row.m).toBe('May');
    expect(applyTimeUnit({ timeUnit: 'quarterName', field: 'd', as: 'q' }, rows)[0].q).toBe('Q2');
    expect(applyTimeUnit({ timeUnit: 'hourOfDay', field: 't', as: 'h' }, [{ t: '2024-05-06T18:30' }])[0].h).toBe(18);
    expect(rows.map((r) => r.d)).toEqual(['2024-05-12', '2024-05-06', '2024-05-08']);
  });

  it('reads the UTC clock on request, wherever it runs', () => {
    const rows: Datum[] = [{ t: '2024-05-06T23:30:00Z' }, { t: '2024-05-07T00:30:00Z' }];
    expect(applyTimeUnit({ timeUnit: 'day', field: 't', as: 'd', utc: true }, rows).map((r) => r.d)).toEqual([new Date(2024, 4, 6), new Date(2024, 4, 7)]);
    expect(applyTimeUnit({ timeUnit: 'hourOfDay', field: 't', as: 'h', utc: true }, rows).map((r) => r.h).sort()).toEqual([0, 23]);
  });

  it('writes null when the field is not a date', () => {
    const out = applyTimeUnit({ timeUnit: 'month', field: 'date', as: 'm' }, [{ date: 'nope' }]);
    expect(out[0].m).toBeNull();
  });

  it('truncates every supported granularity and preserves source rows', () => {
    const date = new Date(2024, 4, 15, 13, 14, 15, 999);
    const units = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'] as const;
    const out = units.map((unit) => applyTimeUnit({ timeUnit: unit, field: 'date', as: unit }, [{ date }])[0][unit] as Date);
    expect(out.map((d) => d.getMilliseconds())).toEqual(Array(8).fill(0));
    expect(out[0]).toEqual(new Date(2024, 0, 1));
    expect(out[1]).toEqual(new Date(2024, 3, 1));
    expect(out[2]).toEqual(new Date(2024, 4, 1));
    expect(out[3]).toEqual(new Date(2024, 4, 12));
    expect(out[4]).toEqual(new Date(2024, 4, 15));
    expect(out[5]).toEqual(new Date(2024, 4, 15, 13));
    expect(out[6]).toEqual(new Date(2024, 4, 15, 13, 14));
    expect(out[7]).toEqual(new Date(2024, 4, 15, 13, 14, 15));
  });
});

describe('sort and limit', () => {
  const sorted = (rows: Datum[], order?: 'ascending' | 'descending'): unknown[] =>
    applyTransforms([{ sort: { field: 'v', order } }], rows).map((r) => r.v);

  it('orders numbers, dates and calendar names by meaning, with gaps last', () => {
    expect(sorted([{ v: '10' }, { v: 9 }, { v: null }, { v: '2' }])).toEqual(['2', 9, '10', null]);
    expect(sorted([{ v: 10 }, { v: null }, { v: 9 }], 'descending')).toEqual([10, 9, null]);
    const day = new Date(2024, 8, 5);
    expect(sorted([{ v: '2024-10-01' }, { v: day }, { v: '2024-09' }])).toEqual(['2024-09', day, '2024-10-01']);
    expect(sorted([{ v: 'Wed' }, { v: 'Mon' }, { v: 'Fri' }])).toEqual(['Mon', 'Wed', 'Fri']);
    expect(sorted([{ v: 'item 10' }, { v: 'item 9' }])).toEqual(['item 9', 'item 10']);
  });

  it('breaks ties by the next key, then by input order, on a copy', () => {
    const rows: Datum[] = [{ g: 'b', v: 1, i: 0 }, { g: 'a', v: 1, i: 1 }, { g: 'a', v: 2, i: 2 }, { g: 'a', v: 1, i: 3 }];
    const out = applyTransforms([{ sort: [{ field: 'g' }, { field: 'v', order: 'descending' }] }], rows);
    expect(out.map((r) => r.i)).toEqual([2, 1, 3, 0]);
    expect(rows.map((r) => r.i)).toEqual([0, 1, 2, 3]);
  });

  it('keeps the first rows, overall or per group', () => {
    expect(applyTransforms([{ limit: 2 }], sales)).toEqual(sales.slice(0, 2));
    expect(applyTransforms([{ limit: 1, groupby: ['region'] }], sales)).toEqual([sales[0], sales[2]]);
  });
});

describe('top', () => {
  const rows: Datum[] = [
    { city: 'Oslo', year: 1, n: 5 }, { city: 'Rome', year: 1, n: 50 }, { city: 'Bern', year: 1, n: 20 },
    { city: 'Rome', year: 2, n: 10 }, { city: 'Bern', year: 2, n: 1 }, { city: 'Kyiv', year: 2, n: 3 },
  ];

  it('keeps the largest categories and rolls the rest into Other, last', () => {
    expect(applyTransforms([{ top: 2, field: 'city', by: 'n' }], rows)).toEqual([
      { city: 'Rome', n: 60 }, { city: 'Bern', n: 21 }, { city: 'Other', n: 8 },
    ]);
    expect(applyTransforms([{ top: 2, field: 'city', by: 'n', other: false }], rows).map((r) => r.city)).toEqual(['Rome', 'Bern']);
  });

  it('ranks across groups but reports each one', () => {
    const out = applyTransforms([{ top: 1, field: 'city', by: 'n', groupby: ['year'], other: 'Rest' }], rows);
    expect(out).toEqual([
      { year: 1, city: 'Rome', n: 50 }, { year: 2, city: 'Rome', n: 10 }, { year: 1, city: 'Rest', n: 25 }, { year: 2, city: 'Rest', n: 4 },
    ]);
  });

  it('aggregates the rolled-up rows themselves, so a mean stays a mean', () => {
    const out = applyTransforms([{ top: 1, field: 'city', by: 'n', op: 'mean' }], rows);
    expect(out).toEqual([{ city: 'Rome', n: 30 }, { city: 'Other', n: 7.25 }]);
  });
});

describe('window', () => {
  const rows: Datum[] = [
    { g: 'a', t: 3, v: 6 }, { g: 'a', t: 1, v: 1 }, { g: 'b', t: 1, v: 10 }, { g: 'a', t: 2, v: 3 },
  ];
  const run = (op: Omit<WindowOp, 'as'>, extra: Omit<WindowTransform, 'window'> = {}): unknown[] =>
    applyTransforms([{ window: [{ ...op, as: 'out' }], ...extra }], rows).map((r) => r.out);
  const byTime = { groupby: ['g'], sort: { field: 't' } };

  it.each<[Omit<WindowOp, 'as'>, unknown[]]>([
    [{ op: 'cumsum', field: 'v' }, [10, 1, 10, 4]],
    [{ op: 'movingAverage', field: 'v', frame: 2 }, [4.5, 1, 10, 2]],
    [{ op: 'movingAverage', field: 'v', frame: [1, 1] }, [4.5, 2, 10, 10 / 3]],
    [{ op: 'rowNumber' }, [3, 1, 1, 2]],
    [{ op: 'lag', field: 'v' }, [3, null, null, 1]],
    [{ op: 'lead', field: 'v' }, [null, 3, null, 6]],
    [{ op: 'delta', field: 'v' }, [3, null, null, 2]],
    [{ op: 'pctChange', field: 'v' }, [1, null, null, 2]],
    [{ op: 'share', field: 'v' }, [0.6, 0.1, 1, 0.3]],
  ])('computes %o per group in sort order, keeping row order', (op, expected) => {
    expect(run(op, byTime)).toEqual(expected);
  });

  it('ranks the largest first and shares ranks between ties', () => {
    const scores: Datum[] = [{ v: 5 }, { v: 9 }, { v: 5 }, { v: 1 }];
    const [out] = [applyTransforms([{ window: [{ op: 'rank', field: 'v', as: 'r' }, { op: 'denseRank', field: 'v', as: 'd' }] }], scores)];
    expect(out.map((r) => [r.r, r.d])).toEqual([[2, 2], [1, 1], [2, 2], [4, 3]]);
  });

  it('feeds each result to the next operation', () => {
    const [last] = applyTransforms([{ window: [{ op: 'cumsum', field: 'v', as: 'total' }, { op: 'lag', field: 'total', as: 'before' }], sort: { field: 't' }, groupby: ['g'] }], rows);
    expect(last).toMatchObject({ total: 10, before: 4 });
  });
});

describe('pivot, lookup and impute', () => {
  it('turns values into columns, with null where a combination is missing', () => {
    expect(applyTransforms([{ pivot: 'category', value: 'sales', groupby: ['region'] }], sales.slice(0, 3))).toEqual([
      { region: 'East', A: 100, B: 150 }, { region: 'West', A: 50, B: null },
    ]);
  });

  it('joins columns from a second table, first match wins', () => {
    const from = { data: [{ code: 'East', boss: 'Ada' }, { code: 'East', boss: 'Eve' }], key: 'code', fields: ['boss'] };
    expect(applyTransforms([{ lookup: 'region', from }], [sales[0], sales[2]]).map((r) => r.boss)).toEqual(['Ada', null]);
    expect(applyTransforms([{ lookup: 'region', from, as: ['lead'] }], [sales[0]])[0]).toMatchObject({ lead: 'Ada' });
  });

  it('fills missing combinations and gaps', () => {
    const rows: Datum[] = [{ s: 'x', t: 1, v: 10 }, { s: 'x', t: 3, v: 30 }, { s: 'y', t: 2, v: 5 }];
    const filled = (method: ImputeTransform['method']): unknown[] =>
      applyTransforms([{ impute: 'v', key: 't', groupby: ['s'], method }], rows).filter((r) => r.s === 'x').map((r) => [r.t, r.v]);
    expect(filled('linear')).toEqual([[1, 10], [2, 20], [3, 30]]);
    expect(filled('previous')).toEqual([[1, 10], [2, 10], [3, 30]]);
    expect(filled('mean')).toEqual([[1, 10], [2, 20], [3, 30]]);
    const zeros = applyTransforms([{ impute: 'v', key: 't', groupby: ['s'], value: 0 }], rows);
    expect(zeros.filter((r) => r.s === 'y').map((r) => r.v)).toEqual([0, 5, 0]);
  });
});

describe('density', () => {
  it('estimates a curve of unit area that peaks at the data, on one grid for all groups', () => {
    const rows: Datum[] = [1, 2, 2, 3, 8, 9, 9, 10].map((v, i) => ({ v, g: i < 4 ? 'low' : 'high' }));
    const out = applyTransforms([{ density: 'v', groupby: ['g'], steps: 200 }], rows);
    const low = out.filter((r) => r.g === 'low') as { value: number; density: number }[];
    const step = low[1].value - low[0].value;
    expect(low.reduce((sum, r) => sum + r.density * step, 0)).toBeCloseTo(1, 1);
    expect(low.reduce((best, r) => (r.density > best.density ? r : best)).value).toBeCloseTo(2, 0);
    expect(low.map((r) => r.value)).toEqual(out.filter((r) => r.g === 'high').map((r) => r.value));
  });
});

describe('applyTransforms (pipeline)', () => {
  it('applies steps in order: timeUnit → aggregate', () => {
    const out = applyTransforms(
      [
        { timeUnit: 'month', field: 'date', as: 'month' },
        { groupby: ['month'], aggregate: [{ op: 'sum', field: 'sales', as: 'total' }] },
      ],
      sales,
    );
    expect(out).toHaveLength(3);
    const totals = out.map((r) => r.total);
    expect(totals).toEqual([150, 275, 75]);
  });

  it('returns the original reference for an empty pipeline (no-op)', () => {
    expect(applyTransforms(undefined, sales)).toBe(sales);
    expect(applyTransforms([], sales)).toBe(sales);
  });
});

describe('validateSpec — transforms', () => {
  it('accepts a valid pipeline and recognizes its output fields', () => {
    const result = validateSpec({
      type: 'bar',
      data: sales,
      transform: [{ groupby: ['region'], aggregate: [{ op: 'sum', field: 'sales', as: 'total' }] }],
      encoding: { x: { field: 'region' }, y: { field: 'total' } },
    });
    expect(result.valid).toBe(true);
    // `total` is produced by the transform, so it must not warn as missing.
    expect(result.warnings.some((w) => w.message.includes('total'))).toBe(false);
  });

  it('flags an unknown transform operator', () => {
    const result = validateSpec({
      type: 'bar',
      data: sales,
      transform: [{ frobnicate: true }],
      encoding: { x: { field: 'region' }, y: { field: 'sales' } },
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.path === 'transform[0]')).toBe(true);
  });

  it('flags a non-count aggregate missing its field, and a bad op', () => {
    const result = validateSpec({
      type: 'bar',
      data: sales,
      transform: [{ aggregate: [{ op: 'sum', as: 'x' }, { op: 'bogus', field: 'sales', as: 'y' }] }],
      encoding: { x: { field: 'region' }, y: { field: 'x' } },
    });
    expect(result.errors.some((e) => e.path === 'transform[0].aggregate[0].field')).toBe(true);
    expect(result.errors.some((e) => e.path === 'transform[0].aggregate[1].op')).toBe(true);
  });

  it.each([
    [{ limit: 0 }, 'transform[0].limit'],
    [{ top: 3 }, 'transform[0].field'],
    [{ window: [{ op: 'movingAverage', field: 'sales', as: 'm' }] }, 'transform[0].window[0].frame'],
    [{ window: [{ op: 'median', field: 'sales', as: 'm' }] }, 'transform[0].window[0].op'],
    [{ pivot: 'region', groupby: ['category'] }, 'transform[0].value'],
    [{ lookup: 'region', from: { data: [], key: 'code' } }, 'transform[0].from.fields'],
    [{ impute: 'sales', key: 'date' }, 'transform[0].value'],
  ])('explains what is wrong with %o', (step, path) => {
    const { errors } = validateSpec({ type: 'table', data: sales, transform: [step] });
    expect(errors.map((e) => e.path)).toEqual([path]);
  });

  it('flags a step with two operators', () => {
    const result = validateSpec({
      type: 'bar',
      data: sales,
      transform: [{ filter: { field: 'sales', gt: 0 }, bin: 'sales', as: 'b' }],
      encoding: { x: { field: 'region' }, y: { field: 'sales' } },
    });
    expect(result.errors.some((e) => e.path === 'transform[0]')).toBe(true);
  });

  it('validates nested filter predicates', () => {
    const result = validateSpec({
      type: 'bar',
      data: sales,
      transform: [{ filter: { and: [{ field: 'sales' }] } }],
      encoding: { x: { field: 'region' }, y: { field: 'sales' } },
    });
    expect(result.errors.some((e) => e.path === 'transform[0].filter.and[0]')).toBe(true);
  });

  it('accepts a valid calculate and recognizes its output field', () => {
    const result = validateSpec({
      type: 'bar',
      data: sales,
      transform: [{ calculate: 'sales * 2', as: 'doubled' }],
      encoding: { x: { field: 'region' }, y: { field: 'doubled' } },
    });
    expect(result.valid).toBe(true);
    expect(result.warnings.some((w) => w.message.includes('doubled'))).toBe(false);
  });

  it('flags a calculate with an invalid expression', () => {
    const result = validateSpec({
      type: 'bar',
      data: sales,
      transform: [{ calculate: 'sales *', as: 'bad' }],
      encoding: { x: { field: 'region' }, y: { field: 'sales' } },
    });
    expect(result.errors.some((e) => e.path === 'transform[0].calculate')).toBe(true);
  });
});
