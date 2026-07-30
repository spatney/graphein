import { describe, expect, it } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartType } from '../spec/types';
import type { Datum } from '../types';
import { recommendChart } from './recommend';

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
