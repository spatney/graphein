/** Filters, and whole pages that react to them. */
import type { AnySpec, DashboardLayout } from 'graphein';
import { rng } from '../content/data';
import type { Story } from './types';

const REGIONS = ['West', 'East', 'North', 'South'];
const PRODUCTS = ['Widgets', 'Gadgets', 'Gizmos'];

/** One row per region and month of a year. */
function monthlySales() {
  const r = rng(11);
  return Array.from({ length: 12 }, (_, m) =>
    REGIONS.map((region, i) => ({
      region,
      month: `2024-${String(m + 1).padStart(2, '0')}`,
      product: PRODUCTS[(m + i) % PRODUCTS.length],
      sales: Math.round(40 + i * 18 + 14 * Math.sin((m / 12) * Math.PI * 2) + r() * 22),
      units: Math.round(8 + r() * 40),
    })),
  ).flat();
}

/** One row per region and month, so charts can plot the rows as they are. */
function pageSales() {
  const r = rng(204);
  return REGIONS.flatMap((region, i) =>
    Array.from({ length: 12 }, (_, m) => {
      const orders = Math.round((74 + i * 13) * (1 + 0.24 * Math.sin(((m - 2 + i * 2.5) / 12) * Math.PI * 2)) + r() * 16);
      return { region, month: `2025-${String(m + 1).padStart(2, '0')}`, orders, sales: Math.round(orders * (58 + i * 4 + r() * 9)) };
    }),
  );
}

/** A year of orders, every other day. */
function dailyOrders() {
  return Array.from({ length: 180 }, (_, i) => ({
    day: new Date(Date.UTC(2024, 0, 1 + i * 2)).toISOString().slice(0, 10),
    orders: Math.round(220 + i * 0.7 + Math.sin(i / 9) * 34 + Math.sin(i * 1.8) * 16),
  }));
}

function regionProductTotals() {
  const totals = new Map<string, { region: string; product: string; sales: number }>();
  for (const { region, product, sales } of monthlySales()) {
    const key = `${region}/${product}`;
    const total = totals.get(key) ?? { region, product, sales: 0 };
    total.sales += sales;
    totals.set(key, total);
  }
  return [...totals.values()];
}

/** Twelve columns, six on a tablet, and one only where two charts no longer fit side by side. About 650 pixels tall at 800 wide. */
const layout: DashboardLayout = { density: 'compact', rowHeight: 72, breakpoints: [{ maxWidth: 480, cols: 1 }, { maxWidth: 960, cols: 6 }] };

let recommended: AnySpec | undefined;

async function loadRecommended() {
  recommended ??= (await import('../content/recommended')).recommendedPage();
}

export const pageStories: Story[] = [
  {
    id: 'dashboard-sales',
    type: 'dashboard',
    group: 'Dashboard',
    title: 'Filters, figures and charts',
    blurb: 'Pick a region, or click a slice, and the rest of the page follows. The spec needs no wiring for it.',
    asks: ['page'],
    tags: ['cross-filter', 'linked', 'report', 'bi'],
    size: 'large',
    spec: () => ({
      type: 'dashboard',
      title: 'Sales, 2025',
      data: pageSales(),
      layout,
      views: [
        { id: 'region', frame: false, spec: { type: 'dropdown', field: 'region', title: 'Region', multiple: true, background: 'transparent' } },
        { id: 'sales', w: 4, h: 2, spec: { type: 'kpi', label: 'Sales', value: { field: 'sales', aggregate: 'sum' }, format: '$,.0f' } },
        { id: 'orders', w: 4, h: 2, spec: { type: 'kpi', label: 'Orders', value: { field: 'orders', aggregate: 'sum' } } },
        { id: 'goal', w: 4, h: 2, spec: { type: 'gauge', label: 'of $400k', value: { field: 'sales', aggregate: 'sum' }, max: 400_000, format: '$,.0s' } },
        {
          id: 'share',
          title: 'By region',
          w: 4,
          h: 4,
          spec: { type: 'pie', donut: true, legend: false, encoding: { theta: { field: 'sales', title: 'Sales', format: '$,.0s' }, color: { field: 'region' } } },
        },
        {
          id: 'trend',
          title: 'By month',
          w: 8,
          h: 4,
          spec: {
            type: 'line',
            encoding: { x: { field: 'month', type: 'temporal', title: '' }, y: { field: 'sales', title: '', format: '$,.0s' }, series: { field: 'region' } },
          },
        },
      ],
      interactions: 'auto',
    }),
  },
  {
    id: 'dashboard-overview-detail',
    type: 'dashboard',
    group: 'Dashboard',
    title: 'Overview and detail',
    blurb: 'Drag across the lower chart. The upper one zooms to that period and the figure adds up its orders.',
    asks: ['page', 'change'],
    tags: ['brush', 'focus and context', 'linked', 'zoom', 'interval'],
    size: 'large',
    spec: () => ({
      type: 'dashboard',
      title: 'Orders in 2024',
      data: dailyOrders(),
      layout,
      views: [
        {
          id: 'total',
          w: 4,
          h: 5,
          responsive: [{ maxWidth: 480, w: 12, h: 2 }],
          spec: { type: 'kpi', label: 'Orders in the period', value: { field: 'orders', aggregate: 'sum' }, filter: [{ param: 'period' }] },
        },
        {
          id: 'detail',
          w: 8,
          h: 5,
          spec: {
            type: 'line',
            encoding: { x: { field: 'day', type: 'temporal', title: '' }, y: { field: 'orders', title: 'Orders' } },
            zoom: { param: 'period', fitY: true },
          },
        },
        {
          id: 'overview',
          w: 12,
          h: 2,
          spec: {
            type: 'area',
            encoding: { x: { field: 'day', type: 'temporal', title: '' }, y: { field: 'orders' } },
            params: [{ name: 'period', select: { type: 'interval' }, value: { kind: 'range', field: 'day', min: '2024-04-01', max: '2024-07-31' } }],
            axes: { y: { show: false } },
          },
        },
      ],
    }),
  },
  {
    id: 'dashboard-from-rows',
    type: 'dashboard',
    group: 'Dashboard',
    title: 'Made from a table of orders',
    blurb: 'Nobody arranged this page. `recommendDashboard(rows)` read 600 orders and chose the filters, the figures and the charts.',
    asks: ['page'],
    tags: ['automatic', 'csv', 'spreadsheet', 'recommend', 'generate', 'cross-filter', 'linked', 'bi'],
    size: 'large',
    load: loadRecommended,
    spec: () => recommended!,
  },
  {
    id: 'slicer-dropdown',
    type: 'dropdown',
    group: 'Filter',
    title: 'Menu',
    blurb: 'Pick one region or several. On a page, every chart with a region column follows.',
    asks: ['page'],
    tags: ['slicer', 'dropdown', 'select', 'multiselect'],
    height: 120,
    spec: () => ({ type: 'dropdown', data: monthlySales(), field: 'region', title: 'Region', multiple: true }),
  },
  {
    id: 'slicer-list',
    type: 'list',
    group: 'Filter',
    title: 'Checkbox list',
    blurb: 'Tick values, or take all of them at once. Long lists get their own search box.',
    asks: ['page'],
    tags: ['slicer', 'checkboxes', 'multiselect'],
    height: 260,
    spec: () => ({ type: 'list', data: monthlySales(), field: 'region', title: 'Regions' }),
  },
  {
    id: 'slicer-range',
    type: 'range',
    group: 'Filter',
    title: 'Number range',
    blurb: 'Two handles set the lowest and highest value to keep.',
    asks: ['page'],
    tags: ['slicer', 'slider', 'min max'],
    height: 140,
    spec: () => ({ type: 'range', data: monthlySales(), field: 'sales', title: 'Sales range' }),
  },
  {
    id: 'slicer-daterange',
    type: 'dateRange',
    group: 'Filter',
    title: 'Date range',
    blurb: 'Two handles on a timeline, with shortcuts for the last 7, 30 and 90 days.',
    asks: ['page'],
    tags: ['slicer', 'slider', 'calendar', 'period'],
    height: 170,
    spec: () => ({ type: 'dateRange', data: monthlySales(), field: 'month', title: 'Month range' }),
  },
  {
    id: 'slicer-search',
    type: 'search',
    group: 'Filter',
    title: 'Text search',
    blurb: 'Keeps the rows whose product contains what you type.',
    asks: ['page'],
    tags: ['slicer', 'find', 'contains'],
    height: 110,
    spec: () => ({ type: 'search', data: monthlySales(), field: 'product', title: 'Find product', placeholder: 'Search products…' }),
  },
  {
    id: 'dashboard-cockpit',
    type: 'dashboard',
    group: 'Dashboard',
    title: 'One filter, one chart',
    blurb: 'The smallest useful page: a menu and the chart it filters.',
    asks: ['page'],
    tags: ['cross-filter', 'linked'],
    listed: false,
    spec: () => ({
      type: 'dashboard',
      title: 'Regional revenue cockpit',
      subtitle: 'Banded BI layout · filter from the top, click a mark to cross-filter',
      data: monthlySales(),
      layout: {
        cols: 12,
        density: 'compact',
        padding: 4,
        sections: [{ id: 'overview', title: 'Overview', views: ['region', 'by-region'], rowHeight: 64 }],
      },
      views: [
        { id: 'region', spec: { type: 'dropdown', field: 'region', title: 'Region', multiple: true }, w: 12, h: 1 },
        {
          id: 'by-region',
          title: 'Sales by region',
          accent: '#14b8a6',
          spec: {
            type: 'bar',
            data: regionProductTotals(),
            encoding: { x: { field: 'region' }, y: { field: 'sales', title: 'Sales' }, series: { field: 'product' } },
            stack: true,
          },
          w: 12,
          h: 3,
          responsive: [{ maxWidth: 720, w: 12, h: 4 }],
        },
      ],
      interactions: 'auto',
    }),
  },
];
