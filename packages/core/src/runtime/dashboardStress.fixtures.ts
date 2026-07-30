/**
 * Dashboard stress fixtures.
 *
 * Dashboards have their own rendering path, layout engine, and card/page chrome,
 * so the chart stress matrix cannot cover them. These cases exercise the BI-page
 * permutations that commonly break fidelity without expanding into a full
 * product matrix.
 */

import type { DashboardSpec } from '../spec/dashboard';
import type { Size } from '../types';

const LONG = 'Enterprise Customer Success Operations — Western Region Division';
const CJK = '売上高の推移（東日本エリア）📈';

const baseRows = [
  { month: '2024-01', date: '2024-01-15', region: 'West', segment: 'Enterprise', sales: 128, orders: 21 },
  { month: '2024-01', date: '2024-01-20', region: 'East', segment: 'SMB', sales: 96, orders: 18 },
  { month: '2024-02', date: '2024-02-15', region: 'West', segment: 'Enterprise', sales: 142, orders: 24 },
  { month: '2024-02', date: '2024-02-20', region: 'East', segment: 'SMB', sales: 104, orders: 20 },
  { month: '2024-03', date: '2024-03-15', region: 'South', segment: 'Enterprise', sales: 132, orders: 19 },
  { month: '2024-03', date: '2024-03-20', region: 'North', segment: 'SMB', sales: 88, orders: 17 },
];

const longRows = baseRows.map((row) => ({
  ...row,
  region: `${LONG} ${row.region}`,
  segment: `${LONG} ${row.segment}`,
}));

const cjkRows = baseRows.map((row) => ({
  ...row,
  region: `${CJK}${row.region}`,
  segment: `${CJK}${row.segment}`,
}));

const manyRows = Array.from({ length: 36 }, (_, i) => ({
  month: `2024-${String((i % 12) + 1).padStart(2, '0')}`,
  date: `2024-${String((i % 12) + 1).padStart(2, '0')}-15`,
  region: `Region ${String(i + 1).padStart(2, '0')} — ${LONG}`,
  segment: i % 2 ? 'SMB' : 'Enterprise',
  sales: 40 + i * 7,
  orders: 5 + (i % 12),
}));

const cardTitle = `${LONG} card title with enough text to require measured ellipsis`;
const cardSubtitle = `${CJK} subtitle with CJK and emoji that competes with the plot area`;

function kpi(id: string, title = 'Revenue') {
  return {
    id,
    title,
    subtitle: cardSubtitle,
    accent: '#14b8a6',
    w: 3,
    h: 2,
    spec: { type: 'kpi' as const, value: { field: 'sales', aggregate: 'sum' as const }, format: ',.0f' },
  };
}

function bar(id: string, title = 'Regional mix') {
  return {
    id,
    title,
    subtitle: cardSubtitle,
    accent: '#8b5cf6',
    w: 6,
    h: 4,
    spec: {
      type: 'bar' as const,
      encoding: { x: { field: 'region' }, y: { field: 'sales', title: 'Sales' }, series: { field: 'segment' } },
      stack: true,
    },
  };
}

function line(id: string) {
  return {
    id,
    title: cardTitle,
    accent: '#0ea5e9',
    w: 6,
    h: 4,
    spec: {
      type: 'line' as const,
      encoding: { x: { field: 'month', type: 'temporal' as const }, y: { field: 'sales' }, series: { field: 'region' } },
    },
  };
}

function scatter(id: string) {
  return {
    id,
    title: 'Orders vs revenue',
    background: 'rgba(14, 165, 233, 0.08)',
    w: 6,
    h: 4,
    spec: {
      type: 'scatter' as const,
      encoding: { x: { field: 'orders' }, y: { field: 'sales' }, color: { field: 'segment' }, size: { field: 'sales' } },
    },
  };
}

/** A representative dashboard stress case. */
export interface DashboardStressCase {
  id: string;
  sizeId: string;
  theme: 'light' | 'dark';
  size: Size;
  spec: DashboardSpec;
  empty: boolean;
}

const dashboards: { id: string; empty?: boolean; make: () => DashboardSpec }[] = [
  {
    id: 'one-view-auto',
    make: () => ({
      type: 'dashboard',
      title: cardTitle,
      data: baseRows,
      layout: { preset: 'auto', density: 'compact', padding: 10 },
      views: [kpi('total', cardTitle)],
    }),
  },
  {
    id: 'three-view-grid-long',
    make: () => ({
      type: 'dashboard',
      title: 'Three view grid with long labels',
      data: longRows,
      layout: { cols: 12, rowHeight: 88, gap: 10, navigators: 'inline' },
      views: [
        { id: 'region', title: cardTitle, spec: { type: 'dropdown', field: 'region', multiple: true }, w: 3, h: 2 },
        kpi('total'),
        bar('mix', cardTitle),
      ],
      interactions: 'auto',
    }),
  },
  {
    id: 'six-view-sections-cjk',
    make: () => ({
      type: 'dashboard',
      title: `${CJK} section dashboard`,
      subtitle: cardSubtitle,
      data: cjkRows,
      layout: {
        preset: 'auto',
        density: 'standard',
        maxWidth: 1120,
        sections: [
          { id: 'filters', title: `${CJK} filters`, subtitle: cardSubtitle, views: ['regions', 'search', 'sales-range'], rowHeight: 90 },
          { id: 'charts', title: 'Charts', views: ['dates', 'trend', 'scatter'], cols: 6, rowHeight: 92 },
        ],
      },
      views: [
        { id: 'regions', title: cardTitle, spec: { type: 'list', field: 'region', searchThreshold: 3, selectAll: true } },
        { id: 'search', title: `${CJK} search`, spec: { type: 'search', field: 'segment', debounce: 0 } },
        { id: 'sales-range', title: 'Sales range', spec: { type: 'range', field: 'sales', min: 0, max: 200, step: 5 } },
        { id: 'dates', title: 'Date range', spec: { type: 'dateRange', field: 'date', presets: true } },
        line('trend'),
        scatter('scatter'),
      ],
      interactions: 'auto',
    }),
  },
  {
    id: 'thirteen-view-kpi-first-many',
    make: () => ({
      type: 'dashboard',
      title: 'KPI-first many categories',
      data: manyRows,
      layout: { preset: 'kpi-first', density: 'comfortable', maxWidth: 1180, padding: 18 },
      views: [
        { id: 'region-filter', title: 'Region', accent: '#14b8a6', spec: { type: 'dropdown', field: 'region', multiple: true } },
        { id: 'segment-filter', title: 'Segment', spec: { type: 'list', field: 'segment' } },
        kpi('revenue'),
        kpi('orders', 'Orders'),
        kpi('markets', 'Markets'),
        bar('bar-a', cardTitle),
        bar('bar-b', 'Regional mix B'),
        line('trend-a'),
        line('trend-b'),
        scatter('scatter-a'),
        scatter('scatter-b'),
        {
          id: 'pie',
          title: 'Composition',
          w: 4,
          h: 4,
          spec: { type: 'pie', encoding: { theta: { field: 'sales' }, color: { field: 'segment' } } },
        },
        { id: 'table', title: 'Detail rows', w: 12, h: 3, padding: 'none', spec: { type: 'table', columns: [{ field: 'region' }, { field: 'sales' }] } },
      ],
      interactions: 'auto',
    }),
  },
  {
    id: 'six-view-sidebar-empty',
    empty: true,
    make: () => ({
      type: 'dashboard',
      title: 'Sidebar preset with empty data',
      data: [],
      layout: { preset: 'sidebar', density: 'compact', navigators: 'inline', padding: 12 },
      views: [
        { id: 'search', title: 'Search', spec: { type: 'search', field: 'region' } },
        { id: 'range', title: 'Range', spec: { type: 'range', field: 'sales', min: 0, max: 100 } },
        { id: 'dates', title: 'Dates', spec: { type: 'dateRange', field: 'date' } },
        { id: 'total', title: 'Literal KPI survives empty data', spec: { type: 'kpi', value: 0 } },
        bar('empty-bar', 'Empty bar'),
        line('empty-line'),
      ],
    }),
  },
  {
    id: 'twelve-view-auto-page-chrome',
    make: () => ({
      type: 'dashboard',
      title: cardTitle,
      subtitle: cardSubtitle,
      background: '#f8fafc',
      data: manyRows,
      layout: { preset: 'auto', density: 'comfortable', maxWidth: 1040, padding: 20 },
      views: [
        { id: 'region', title: 'Region', frame: false, padding: 'none', spec: { type: 'dropdown', field: 'region', multiple: true } },
        { id: 'search', title: 'Search', background: 'rgba(20, 184, 166, 0.08)', spec: { type: 'search', field: 'region' } },
        { id: 'range', title: 'Sales range', accent: '#f59e0b', spec: { type: 'range', field: 'sales' } },
        { id: 'dates', title: 'Dates', spec: { type: 'dateRange', field: 'date' } },
        kpi('k1'),
        kpi('k2', 'Orders'),
        bar('b1'),
        bar('b2', 'Bar two'),
        line('l1'),
        line('l2'),
        scatter('s1'),
        scatter('s2'),
      ],
      interactions: 'auto',
    }),
  },
];

const sizeThemePairs = [
  { sizeId: 'tile', size: { width: 260, height: 180 }, theme: 'light' as const },
  { sizeId: 'card', size: { width: 420, height: 300 }, theme: 'dark' as const },
  { sizeId: 'page', size: { width: 900, height: 620 }, theme: 'light' as const },
  { sizeId: 'wide', size: { width: 1280, height: 720 }, theme: 'dark' as const },
];

/** Expand the representative dashboard stress subset. */
export function dashboardStressCases(): DashboardStressCase[] {
  return dashboards.flatMap((dashboard) =>
    sizeThemePairs.map(({ sizeId, size, theme }) => ({
      id: dashboard.id,
      sizeId,
      theme,
      size,
      empty: dashboard.empty === true,
      spec: { ...dashboard.make(), theme },
    })),
  );
}
