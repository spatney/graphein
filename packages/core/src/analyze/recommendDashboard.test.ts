// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderDashboard } from '../runtime/dashboard';
import { renderToSVG } from '../runtime/export';
import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import { validateSpec } from '../spec/validate';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import type { Datum } from '../types';
import { recommendDashboard, type RecommendDashboardOptions } from './recommendDashboard';

beforeAll(() => installCanvasStub({ measure: (text) => String(text).length * 6 }));
afterAll(restoreCanvasStub);

const pick = <T,>(list: readonly T[], i: number): T => list[i % list.length];
/** Two years of dated orders, each region with its own share of them. */
const orders: Datum[] = Array.from({ length: 365 }, (_, i) => ({
  order_id: 10_000 + i, order_date: `${pick(['2023', '2024'], i)}-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
  region: pick(['North', 'South', 'East', 'East'], i), product: pick(['Desk', 'Chair', 'Lamp', 'Sofa', 'Rug'], i * 7),
  revenue: 100 + (i * 37) % 900 + 0.25, margin: 0.1 + (i % 30) / 100,
}));
const wide: Datum[] = [['France', 900], ['Spain', 700], ['Italy', 800]].map(([country, base]) => ({
  country, '2022': `$1,${base}`, '2023': `$2,${base}`, '2024': `$3,${base}`,
}));
const months: Datum[] = Array.from({ length: 24 }, (_, i) => ({
  month: `${2023 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, revenue: 5000 + i * 90, costs: 4000 + i * 50,
}));
const tickets: Datum[] = Array.from({ length: 60 }, (_, i) => ({ status: pick(['Open', 'Closed', 'Waiting'], i), team: pick(['Billing', 'Platform'], i * 3), priority: pick(['P1', 'P2', 'P3', 'P4'], i * 5) }));

function pageOf(rows: Datum[], options?: RecommendDashboardOptions): DashboardSpec {
  const { spec } = recommendDashboard(rows, options)!;
  const { errors, warnings } = validateSpec(spec);
  expect([...errors, ...warnings]).toEqual([]);
  return spec;
}

const view = (spec: DashboardSpec, id: string): DashboardView => spec.views.find((candidate) => candidate.id === id)!;

describe('recommendDashboard', () => {
  it.each<[string, Datum[]]>([['orders', orders], ['a wide table', wide], ['months', months], ['tickets', tickets]])('makes a full page of %s that draws without a finding', (_, rows) => {
    const before = structuredClone(rows);
    const spec = pageOf(rows, { table: false });
    const { report } = renderToSVG(spec);
    expect(report.diagnostics.filter(({ severity }) => severity !== 'info')).toEqual([]);
    const across = spec.views.reduce((sum, { w }) => sum + (w ?? 0), 0);
    expect(across % 12).toBe(0);
    expect(rows).toEqual(before);
  });

  it('rounds many dates to a period and averages what cannot be added up', () => {
    const { spec, findings } = recommendDashboard(orders)!;
    expect(spec.transform).toEqual([{ timeUnit: 'month', field: 'order_date', as: 'month' }]);
    expect(view(spec, 'total-revenue').spec).toMatchObject({ label: 'Total revenue', value: { field: 'revenue', aggregate: 'sum' } });
    expect(view(spec, 'total-margin').spec).toMatchObject({ label: 'Average margin', value: { aggregate: 'mean' }, format: '.1%' });
    expect(view(spec, 'trend').spec).toMatchObject({ type: 'area', stack: true, encoding: { x: { field: 'month' }, series: { field: 'region' } } });
    expect(spec.views.some(({ id }) => id.includes('order_id'))).toBe(false);
    expect(findings).toEqual([expect.objectContaining({ code: 'aggregation-choice', requiresDecision: true, message: expect.stringContaining('adds up Revenue and averages Margin') })]);
  });

  it('leads with results over quantities, and says what the rows are', () => {
    const sold = orders.map(({ order_id, order_date, region, product, revenue }, i) => ({ order_id, order_date, region, product, quantity: 1 + (i * 7) % 5, revenue }));
    const spec = pageOf(sold);
    expect(spec.title).toBe('Orders overview');
    expect(view(spec, 'trend').title).toBe('Revenue over time');
    expect(view(spec, 'row-count').spec).toMatchObject({ label: 'Orders', sparkline: true });
    expect(view(spec, 'rows')).toMatchObject({ title: 'Orders', spec: { sort: { field: 'revenue' } } });
    // Five quantities would make a scatter plot of five stripes.
    expect(view(spec, 'relation').spec.type).toBe('heatmap');
    expect(view(pageOf(orders), 'relation').spec.type).toBe('scatter');
    expect(pageOf(sold.map(({ order_id, ...rest }) => ({ company_id: order_id, ...rest }))).title).toBe('Companies overview');
  });

  it('groups events at odd times into periods, but not a regular series or what is averaged', () => {
    const at = (days: number[]) => days.map((day, i) => ({ day: new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10), sales: 100 + i * 10, temperature: 10 + i }));
    const timed = (rows: Datum[], measure: string): unknown => pageOf(rows.map((row) => ({ day: row.day, [measure]: row[measure] }))).transform;
    const odd = Array.from({ length: 36 }, (_, i) => Math.floor(i * 2.4));
    expect(timed(at(odd), 'sales')).toEqual([{ timeUnit: 'week', field: 'day', as: 'week' }]);
    expect(timed(at(odd), 'temperature')).toBeUndefined();
    // Working days, with a gap every weekend.
    expect(timed(at(Array.from({ length: 40 }, (_, i) => i + Math.floor((i + 2) / 5) * 2)), 'sales')).toBeUndefined();
  });

  it('writes totals without cents, and the rows as they came', () => {
    const spec = pageOf(orders.map(({ order_date, region, revenue }) => ({ order_date, region, revenue: `${revenue} €` })));
    expect(view(spec, 'total-revenue').spec).toMatchObject({ format: '€,.0f' });
    expect(view(spec, 'rows').spec).toMatchObject({ columns: expect.arrayContaining([expect.objectContaining({ field: 'revenue', format: '€,.2f' })]) });
  });

  it('unfolds a column per year and reads its amounts', () => {
    const spec = pageOf(wide);
    expect(spec.title).toBe('Country overview');
    expect(spec.transform).toEqual([expect.objectContaining({ parse: expect.anything() }), expect.objectContaining({ fold: ['2022', '2023', '2024'] })]);
    expect(view(spec, 'by-country').spec).toMatchObject({ type: 'bar', encoding: { y: { format: '$,.0f' } } });
  });

  it('shows measures of one kind on a shared axis when nothing splits them', () => {
    const spec = pageOf(months);
    expect(view(spec, 'trend')).toMatchObject({ title: 'Revenue and costs over time', spec: { type: 'line', encoding: { series: { field: 'measure' } } } });
  });

  it('counts rows when nothing is measured', () => {
    const spec = pageOf(tickets);
    expect(view(spec, 'row-count').spec).toMatchObject({ type: 'kpi', value: { aggregate: 'count' } });
    expect(view(spec, 'by-status').spec).toMatchObject({ encoding: { y: { aggregate: 'count' } } });
    expect(view(spec, 'relation').spec.type).toBe('heatmap');
  });

  it('filters the whole page from any of its filters', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    const page = renderDashboard(host, pageOf(orders));
    const total = (): string => host.querySelector('[data-view-id="row-count"]')!.textContent!;
    expect(total()).toContain('365');
    page.setSelection({ region: ['East'] });
    await vi.waitFor(() => expect(total()).toContain('182'));
    page.destroy();
  });

  it('has nothing to say about rows without a measure or a group', () => {
    expect(recommendDashboard([])).toBeNull();
    expect(recommendDashboard([{ note: null }, { note: null }])).toBeNull();
  });
});
