/**
 * Dashboard stress fixtures.
 *
 * Dashboards have their own rendering path, layout engine, and card/page chrome,
 * so the chart stress matrix cannot cover them. These cases exercise the BI-page
 * permutations that commonly break fidelity without expanding into a full
 * product matrix.
 */

import type { DashboardSpec } from '../spec/dashboard';
import type { ChartType } from '../spec/types';
import { starterSpec } from '../spec/templates';
import type { Size } from '../types';
import { STRESS_TYPE_COVERAGE, type StressDiagnosticExpectation } from './stress.coverage';
import { dashboardExpectedLimits } from './dashboardStress.expectations';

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
  expected: {
    valid: boolean;
    viewIds: readonly string[];
    emptyViews: readonly string[];
    unusableViews: readonly string[];
    clippedViews: readonly string[];
    invisibleViews: readonly string[];
    diagnostics: StressDiagnosticExpectation[];
  };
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

export const DASHBOARD_STRESS_PAIRS = [
  { sizeId: 'tile', size: { width: 260, height: 180 }, theme: 'light' as const },
  { sizeId: 'card', size: { width: 420, height: 300 }, theme: 'dark' as const },
  { sizeId: 'page', size: { width: 900, height: 620 }, theme: 'light' as const },
  { sizeId: 'wide', size: { width: 1280, height: 720 }, theme: 'dark' as const },
];

const DASHBOARD_VIEWS: Record<string, readonly string[]> = {
  'one-view-auto': ['total'],
  'three-view-grid-long': ['region', 'total', 'mix'],
  'six-view-sections-cjk': ['regions', 'search', 'sales-range', 'dates', 'trend', 'scatter'],
  'thirteen-view-kpi-first-many': ['region-filter', 'segment-filter', 'revenue', 'orders', 'markets', 'bar-a', 'bar-b', 'trend-a', 'trend-b', 'scatter-a', 'scatter-b', 'pie', 'table'],
  'six-view-sidebar-empty': ['search', 'range', 'dates', 'total', 'empty-bar', 'empty-line'],
  'twelve-view-auto-page-chrome': ['region', 'search', 'range', 'dates', 'k1', 'k2', 'b1', 'b2', 'l1', 'l2', 's1', 's2'],
  'heterogeneous-partial': ['mix', 'total', 'detail'],
  'zero-match-filter': ['filtered', 'literal', 'region'],
  'all-unusable-measure': ['unusable', 'total'],
  'invalid-child': ['invalid'],
};

const additionalDashboards: typeof dashboards = [
  {
    id: 'heterogeneous-partial',
    make: () => ({
      type: 'dashboard',
      data: [{ note: 'Heterogeneous first row' }, ...baseRows, { ...baseRows[0], sales: null }],
      layout: { cols: 12, rowHeight: 80 },
      views: [bar('mix'), kpi('total'), { id: 'detail', spec: { type: 'table', columns: [{ field: 'region' }, { field: 'sales' }] } }],
    }),
  },
  {
    id: 'zero-match-filter',
    empty: true,
    make: () => ({
      type: 'dashboard',
      data: baseRows,
      views: [
        { id: 'filtered', spec: { ...bar('filtered').spec, filter: [{ field: 'region', equals: 'No such region' }] } },
        { id: 'literal', spec: { type: 'kpi', value: 0, label: 'Literal zero is not missing' } },
        { id: 'region', spec: { type: 'dropdown', field: 'region' } },
      ],
    }),
  },
  {
    id: 'all-unusable-measure',
    empty: true,
    make: () => ({
      type: 'dashboard',
      data: baseRows.map((row) => ({ ...row, sales: 'not-a-number' })),
      views: [bar('unusable'), kpi('total')],
    }),
  },
  {
    id: 'invalid-child',
    make: () => ({
      type: 'dashboard',
      data: baseRows,
      views: [{ id: 'invalid', spec: { type: 'bar', encoding: { x: { field: 'region' } } } }],
    }) as unknown as DashboardSpec,
  },
];

export function dashboardCoverageManifest() {
  return [
    ...[...dashboards, ...additionalDashboards].map(({ id }) => ({
      id,
      viewIds: DASHBOARD_VIEWS[id],
      pairs: id === 'invalid-child' ? DASHBOARD_STRESS_PAIRS.slice(2, 3) : DASHBOARD_STRESS_PAIRS,
    })),
    ...(Object.keys(STRESS_TYPE_COVERAGE) as ChartType[]).map((type) => ({
      id: `catalog-${type}`,
      viewIds: [type],
      pairs: [DASHBOARD_STRESS_PAIRS[1], DASHBOARD_STRESS_PAIRS[2]],
    })),
  ];
}

/** Expand the representative dashboard stress subset. */
export function dashboardStressCases(): DashboardStressCase[] {
  const definitions = [
    ...dashboards,
    ...additionalDashboards,
    ...(Object.keys(STRESS_TYPE_COVERAGE) as ChartType[]).map((type) => ({
      id: `catalog-${type}`,
      empty: false,
      make: (): DashboardSpec => ({
        type: 'dashboard',
        layout: { cols: 1, rowHeight: 100, padding: 8 },
        views: [{ id: type, spec: starterSpec(type), w: 1, h: 2 }],
      }),
    })),
  ];
  return dashboardCoverageManifest().flatMap((entry) =>
    entry.pairs.map(({ sizeId, size, theme }) => {
      const dashboard = definitions.find(({ id }) => id === entry.id)!;
      const emptyViews = entry.id === 'six-view-sidebar-empty'
        ? ['search', 'range', 'dates', 'empty-bar', 'empty-line']
        : entry.id === 'zero-match-filter' ? ['filtered'] : [];
      const unusableViews = entry.id === 'all-unusable-measure' ? ['unusable', 'total'] : [];
      const spec = { ...dashboard.make(), theme };
      const limits = dashboardExpectedLimits(entry.id, sizeId, entry.viewIds.length, spec.data?.length ?? 0, theme);
      return {
      id: entry.id,
      sizeId,
      theme,
      size,
      empty: dashboard.empty === true,
      spec,
      expected: {
        valid: entry.id !== 'invalid-child',
        viewIds: entry.viewIds,
        emptyViews,
        unusableViews,
        clippedViews: limits.clippedViews,
        invisibleViews: limits.invisibleViews,
        diagnostics: [
          ...limits.diagnostics,
          ...emptyViews.map((viewId) => ({ code: 'empty-data', viewId, max: 1, reason: 'This fixture intentionally has no matching rows in this view; other views remain independently observable.' })),
          ...unusableViews.map((viewId) => ({ code: 'unrepresented-data', viewId, max: 1, reason: 'Every measure is deliberately unusable in this named view.' })),
          ...(entry.id === 'heterogeneous-partial' ? ['mix', 'total'].map((viewId) => ({
            code: 'unrepresented-data', viewId, max: 1, reason: 'The first heterogeneous row and final null measure are intentionally unavailable to this numeric view.',
          })) : []),
        ],
      },
    };
    }),
  );
}
