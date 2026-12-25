import { describe, expect, it } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartType, FieldDef } from '../spec/types';
import type { Datum } from '../types';
import { recommendChart, type RecommendOptions } from './recommend';

function expectAllValid(data: Datum[]) {
  const results = recommendChart(data, { maxResults: 10 });
  expect(results.length).toBeGreaterThan(0);
  for (const rec of results) {
    const validation = validateSpec(rec.spec);
    expect(validation.valid, JSON.stringify(validation.errors)).toBe(true);
  }
  return results;
}

function typesOf(data: Datum[]): ChartType[] {
  return expectAllValid(data).map((rec) => rec.spec.type);
}

const funnelData: Datum[] = [
  { stage: 'Visited', users: 12000 },
  { stage: 'Signed up', users: 5200 },
  { stage: 'Activated', users: 3100 },
  { stage: 'Subscribed', users: 1400 },
  { stage: 'Renewed', users: 760 },
];

const waterfallData: Datum[] = [
  { stage: 'Opening', delta: 1200 },
  { stage: 'Product', delta: 540 },
  { stage: 'Services', delta: 320 },
  { stage: 'Churn', delta: -180 },
  { stage: 'Refunds', delta: -90 },
  { stage: 'Opex', delta: -260 },
];

const sankeyData: Datum[] = [
  { source: 'Coal', target: 'Electricity', value: 120 },
  { source: 'Gas', target: 'Electricity', value: 90 },
  { source: 'Gas', target: 'Heat', value: 70 },
  { source: 'Electricity', target: 'Residential', value: 170 },
  { source: 'Electricity', target: 'Commercial', value: 115 },
];

const treemapData: Datum[] = [
  { product: 'Platform', revenue: 420 },
  { product: 'Analytics', revenue: 310 },
  { product: 'Automation', revenue: 180 },
  { product: 'Marketing', revenue: 260 },
  { product: 'Sales', revenue: 230 },
  { product: 'Success', revenue: 140 },
  { product: 'Training', revenue: 90 },
  { product: 'Security', revenue: 170 },
  { product: 'Data', revenue: 150 },
];

const boxData: Datum[] = [
  { cohort: 'A', ms: 62 },
  { cohort: 'A', ms: 65 },
  { cohort: 'A', ms: 59 },
  { cohort: 'A', ms: 71 },
  { cohort: 'A', ms: 68 },
  { cohort: 'B', ms: 78 },
  { cohort: 'B', ms: 82 },
  { cohort: 'B', ms: 75 },
  { cohort: 'B', ms: 88 },
  { cohort: 'B', ms: 80 },
];

const calendarHeatmapData: Datum[] = Array.from({ length: 365 }, (_, day) => {
  const date = new Date(Date.UTC(2024, 0, day + 1));
  return { date: date.toISOString().slice(0, 10), commits: day % 13 };
});

const slopeData: Datum[] = [
  { period: 'Before', brand: 'Aurora', share: 34 },
  { period: 'After', brand: 'Aurora', share: 22 },
  { period: 'Before', brand: 'Borealis', share: 18 },
  { period: 'After', brand: 'Borealis', share: 29 },
  { period: 'Before', brand: 'Cirrus', share: 27 },
  { period: 'After', brand: 'Cirrus', share: 31 },
];

const dumbbellData: Datum[] = [
  { country: 'Rwanda', group: 'Baseline', life: 48 },
  { country: 'Rwanda', group: 'Current', life: 69 },
  { country: 'India', group: 'Baseline', life: 63 },
  { country: 'India', group: 'Current', life: 70 },
  { country: 'Brazil', group: 'Baseline', life: 70 },
  { country: 'Brazil', group: 'Current', life: 76 },
];

const targetData: Datum[] = [{ actual: 82, target: 90, max: 100 }];

describe('recommendChart', () => {
  it('ranks temporal + measure data as a line chart first', () => {
    const results = expectAllValid([
      { month: '2024-01', users: 120 },
      { month: '2024-02', users: 160 },
      { month: '2024-03', users: 190 },
    ]);
    expect(results[0].spec.type).toBe('line');
  });

  it('includes a bar for category + measure data', () => {
    expect(typesOf([
      { region: 'West', sales: 420 },
      { region: 'East', sales: 310 },
      { region: 'South', sales: 180 },
    ])).toContain('bar');
  });

  it('includes a scatter for two measures', () => {
    expect(typesOf([
      { spend: 10, revenue: 24 },
      { spend: 12, revenue: 28 },
      { spend: 18, revenue: 42 },
    ])).toContain('scatter');
  });

  it('includes histogram and kpi for one measure', () => {
    const types = typesOf([{ latency: 42 }, { latency: 55 }, { latency: 71 }, { latency: 38 }]);
    expect(types).toContain('histogram');
    expect(types).toContain('kpi');
  });

  it('includes heatmap and matrix for two categories plus a measure', () => {
    const types = typesOf([
      { region: 'West', channel: 'Organic', sales: 120 },
      { region: 'West', channel: 'Paid', sales: 90 },
      { region: 'East', channel: 'Organic', sales: 140 },
      { region: 'East', channel: 'Paid', sales: 110 },
    ]);
    expect(types).toContain('heatmap');
    expect(types).toContain('matrix');
  });

  it('includes a funnel for ordered conversion stages with decreasing values', () => {
    expect(typesOf(funnelData)).toContain('funnel');
  });

  it('includes a waterfall for stage data with signed deltas', () => {
    expect(typesOf(waterfallData)).toContain('waterfall');
  });

  it('includes a sankey for source-target-value flow rows', () => {
    expect(typesOf(sankeyData)).toContain('sankey');
  });

  it('includes a treemap for high-cardinality categories with positive measures', () => {
    expect(typesOf(treemapData)).toContain('treemap');
  });

  it('includes a box plot for repeated observations per category', () => {
    expect(typesOf(boxData)).toContain('box');
  });

  it('includes a calendar heatmap for daily data spanning about a year', () => {
    expect(typesOf(calendarHeatmapData)).toContain('calendarHeatmap');
  });

  it('includes a slope chart for series measured at exactly two positions', () => {
    expect(typesOf(slopeData)).toContain('slope');
  });

  it('includes a dumbbell chart for two groups within each category', () => {
    expect(typesOf(dumbbellData)).toContain('dumbbell');
  });

  it('includes gauge and bullet charts for a single value against a target and max', () => {
    const types = typesOf(targetData);
    expect(types).toContain('gauge');
    expect(types).toContain('bullet');
  });

  it('validates every recommendation emitted for every detector fixture', () => {
    const fixtures = [
      funnelData,
      waterfallData,
      sankeyData,
      treemapData,
      boxData,
      calendarHeatmapData,
      slopeData,
      dumbbellData,
      targetData,
    ];
    for (const fixture of fixtures) {
      const results = recommendChart(fixture, { maxResults: 50 });
      expect(results.length).toBeGreaterThan(0);
      for (const rec of results) {
        const validation = validateSpec(rec.spec);
        expect(validation.valid, `${rec.spec.type}: ${JSON.stringify(validation.errors)}`).toBe(true);
      }
    }
  });
});

describe('recommendChart — first choice', () => {
  const day = (i: number): string => `2024-01-${String(i + 1).padStart(2, '0')}`;
  const byDayAndGroup = [0, 1, 2, 3].flatMap((i) => ['a', 'b'].map((group, j) => ({ day: day(i), group, v: i + j + 1 })));
  const regions = [{ region: 'East', sales: 5 }, { region: 'West', sales: 9 }, { region: 'North', sales: 3 }];

  it.each<[string, Datum[], RecommendOptions['intent'], ChartType]>([
    ['prices', [0, 1, 2].map((i) => ({ date: day(i), open: 10 + i, high: 14 + i, low: 8 + i, close: 11 + i, volume: 900 })), undefined, 'candlestick'],
    ['tasks with a start and an end', [{ task: 'Design', start: day(0), end: day(9) }, { task: 'Build', start: day(7), end: day(20) }], undefined, 'gantt'],
    ['coordinates', [{ city: 'Oslo', lat: 59.9, lon: 10.7, pop: 700 }, { city: 'Rome', lat: 41.9, lon: 12.5, pop: 2800 }], undefined, 'bubbleMap'],
    ['numeric years', [2019, 2020, 2021].map((year, i) => ({ year, revenue: 10 * i + 5 })), undefined, 'line'],
    ['parts of a whole', regions, 'composition', 'pie'],
    ['parts of a whole over time', byDayAndGroup, 'composition', 'area'],
  ])('suits %s', (_, rows, intent, type) => {
    const [first] = recommendChart(rows, { intent });
    expect(first.spec.type).toBe(type);
    expect(validateSpec(first.spec)).toMatchObject({ valid: true, warnings: [] });
  });

  it.each<[string, Datum[], ChartType, object]>([
    [' measures side by side', [0, 1, 2].map((i) => ({ day: day(i), revenue: 100 + i, costs: 80 - i, churn: 0.02 })), 'line',
      { transform: [{ fold: ['revenue', 'costs'], as: ['measure', 'value'] }], encoding: { series: { field: 'measure' } }, title: 'Revenue and Costs over Day' }],
    [' a column per year', [{ country: 'France', 2022: 10, 2023: 12, 2024: 15 }, { country: 'Spain', 2022: 8, 2023: 9, 2024: 14 }], 'line',
      { transform: [{ fold: ['2022', '2023', '2024'], as: ['year', 'value'] }], encoding: { x: { field: 'year' }, series: { field: 'country' } } }],
    [' actual and plan', regions.map((row) => ({ region: row.region, actual: row.sales, plan: row.sales + 1 })), 'bar',
      { encoding: { x: { field: 'region' }, series: { field: 'measure' } } }],
    [' two quantities no axis can share', [0, 1, 2].map((i) => ({ day: day(i), revenue: 9000 + i, margin: 0.2 + i / 100 })), 'combo',
      { layers: [{ mark: 'bar', encoding: { y: { field: 'revenue' } } }, { mark: 'line', axis: 'right', encoding: { y: { field: 'margin' } } }] }],
    [' numbers and dates written as text', [{ day: '05/01/2024', price: '$1,200' }, { day: '25/01/2024', price: '$980' }], 'line',
      { transform: [{ parse: { day: 'dayFirst', price: 'number' } }], encoding: { y: { field: 'price', format: '$,.0f' } } }],
    [' text spread over columns', [{ month: 'Jan 2024', revenue: '$1,200', costs: '$900' }, { month: 'Feb 2024', revenue: '$1,300', costs: '$950' }], 'line',
      { transform: [{ parse: { revenue: 'number', costs: 'number' } }, { fold: ['revenue', 'costs'] }], encoding: { y: { field: 'value', format: '$,.0f' } } }],
    [' two categories', byDayAndGroup.map(({ day: d, group, v }) => ({ store: `S${d.slice(-1)}`, group, v })), 'bar',
      { encoding: { x: { field: 'store' }, series: { field: 'group' } } }],
  ])('reads a table of%s', (_, rows, type, spec) => {
    const [first] = recommendChart(rows);
    expect(first.spec).toMatchObject({ type, data: rows, ...spec });
    expect(first.spec.data).toBe(rows);
    expect(validateSpec(first.spec).errors).toEqual([]);
    expect(validateSpec(first.spec).warnings.filter(({ rule }) => rule !== 'combo-dual-axis')).toEqual([]);
  });

  it('asks whether measures that share an axis share a unit, but not whether years do', () => {
    const codes = (rows: Datum[]) => recommendChart(rows)[0].findings?.map(({ code }) => code);
    expect(codes([{ d: day(0), a: 1, b: 2 }, { d: day(1), a: 3, b: 2 }])).toEqual(['shared-unit']);
    expect(codes([{ city: 'Bern', 2023: 1, 2024: 2 }, { city: 'Rome', 2023: 3, 2024: 2 }])).toEqual([]);
  });

  it('never treats identifiers as quantities', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ order_id: 1001 + i, score: (i * 37) % 50 }));
    const quantities = recommendChart(rows, { maxResults: 20 }).flatMap(({ spec }) => {
      const { encoding, value } = spec as { encoding?: Record<string, FieldDef>; value?: { field: string } };
      return [...Object.values(encoding ?? {}).filter((def) => def.type === 'quantitative').map((def) => def.field), value?.field];
    });
    expect(quantities).toContain('score');
    expect(quantities).not.toContain('order_id');
  });

  it('reads the data once however many charts it considers', () => {
    let reads = 0;
    const rows = Array.from({ length: 500 }, (_, i) => ({
      get category() { reads++; return `c${i % 20}`; },
      get value() { reads++; return i; },
    }));
    recommendChart(rows);
    expect(reads / rows.length).toBeLessThan(15);
  });

  it('tells a flow from a cycle in linear time', () => {
    const links = Array.from({ length: 40_000 }, (_, i) => ({ source: `n${i % 8_000}`, target: `n${(i % 8_000) + 1 + (i % 5)}`, value: 1 }));
    const started = performance.now();
    expect(recommendChart(links, { maxResults: 20 }).map((rec) => rec.spec.type)).toContain('sankey');
    // The quadratic version took over 20 s.
    expect(performance.now() - started).toBeLessThan(4_000);
  }, 30_000);
});
