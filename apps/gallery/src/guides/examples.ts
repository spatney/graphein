/** The live charts in the guides. Each also opens in the editor, as `/charts/guide-<name>`. */
import type { AnySpec } from 'graphein';

interface GuideExample {
  /** The guide it belongs to. */
  guide: string;
  height?: number;
  /** The text around it has the spec already. */
  folded?: boolean;
  /** Drawn by `<StaticChart>`, as an SVG without JavaScript. */
  isStatic?: boolean;
  spec: AnySpec;
}

const REGIONS = ['West', 'East'];

const sales = [
  ['2024-01', 120, 96],
  ['2024-02', 132, 104],
  ['2024-03', 141, 118],
  ['2024-04', 150, 126],
  ['2024-05', 158, 140],
  ['2024-06', 171, 149],
].flatMap(([month, ...values]) => REGIONS.map((region, i) => ({ month: String(month), region, sales: Number(values[i]) })));

const regions = [
  { region: 'West', sales: 872, target: 820 },
  { region: 'East', sales: 733, target: 760 },
  { region: 'Central', sales: 642, target: 610 },
  { region: 'South', sales: 588, target: 640 },
];

const attainment = regions.map(({ region, sales: sold, target }) => ({ region, attainment: Math.round((sold / target) * 1000) / 1000 }));

const latency = Array.from({ length: 96 }, (_, i) => ({
  time: `2024-06-01T${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}:00`,
  latency: Math.round(180 + Math.sin(i / 5) * 24 + (i % 17 === 0 ? 42 : 0) + i * 0.35),
}));

const revenue = [
  { quarter: 'Q1', revenue: 240 },
  { quarter: 'Q2', revenue: 310 },
  { quarter: 'Q3', revenue: 280 },
  { quarter: 'Q4', revenue: 360 },
];

const firstChart: AnySpec = { type: 'bar', data: revenue, encoding: { x: { field: 'quarter' }, y: { field: 'revenue' } }, title: 'Revenue by quarter' };

export const examples: Record<string, GuideExample> = {
  'first-chart': { guide: 'get-started', height: 280, folded: true, spec: firstChart },
  'react-dashboard': {
    guide: 'get-started',
    spec: {
      type: 'dashboard',
      data: sales,
      layout: { density: 'compact', rowHeight: 64 },
      views: [
        { id: 'region', w: 4, h: 2, spec: { type: 'list', field: 'region', title: 'Region' } },
        { id: 'total', w: 8, h: 2, spec: { type: 'kpi', label: 'Sales ($k)', value: { field: 'sales', aggregate: 'sum' } } },
        { id: 'trend', w: 12, h: 3, spec: { type: 'line', encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'sales' }, series: { field: 'region' } } } },
      ],
      interactions: 'auto',
    },
  },
  'static-chart': { guide: 'get-started', height: 280, folded: true, isStatic: true, spec: firstChart },
  'tidy-sales': {
    guide: 'core-concepts',
    spec: {
      type: 'line',
      data: sales,
      encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'sales', title: 'Sales ($k)' }, series: { field: 'region' } },
      points: true,
      title: 'Monthly sales by region',
    },
  },
  'filter-and-aggregate': {
    guide: 'data-transforms',
    spec: {
      type: 'bar',
      data: sales,
      transform: [
        { filter: { field: 'sales', gt: 100 } },
        { aggregate: [{ op: 'sum', field: 'sales', as: 'sales' }], groupby: ['region'] },
        { calculate: "sales >= 800 ? 'Above plan' : 'Below plan'", as: 'status' },
      ],
      encoding: { x: { field: 'region' }, y: { field: 'sales', title: 'Sales ($k)' }, series: { field: 'status' } },
      stack: true,
      title: 'Sales in months above $100k',
    },
  },
  'fold-columns': {
    guide: 'data-transforms',
    spec: {
      type: 'line',
      data: [
        { month: '2024-01', West: 120, East: 96, Central: 88 },
        { month: '2024-02', West: 132, East: 104, Central: 93 },
        { month: '2024-03', West: 141, East: 118, Central: 101 },
        { month: '2024-04', West: 150, East: 126, Central: 108 },
        { month: '2024-05', West: 158, East: 140, Central: 116 },
        { month: '2024-06', West: 171, East: 149, Central: 127 },
      ],
      transform: [{ fold: ['West', 'East', 'Central'], as: ['region', 'sales'] }],
      encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'sales' }, series: { field: 'region' } },
      title: 'Sales from a wide table',
    },
  },
  'percent-axis': {
    guide: 'formatting',
    spec: {
      type: 'bar',
      data: attainment.map((row) => ({ ...row, result: row.attainment >= 1 ? 'On target' : 'Below target' })),
      encoding: {
        x: { field: 'region', title: '' },
        y: { field: 'attainment', title: 'Share of target', format: '.0%' },
        series: { field: 'result' },
      },
      stack: true,
      legend: { position: 'bottom' },
      palette: { 'On target': '#0d9488', 'Below target': '#f97316' },
      title: { text: 'Sales against target', subtitle: 'First half of 2024' },
    },
  },
  'ranked-labels': {
    guide: 'labels-ranges',
    spec: {
      type: 'bar',
      data: regions.map(({ region, sales: sold }) => ({ region, sales: sold })),
      encoding: { x: { field: 'region', title: '' }, y: { field: 'sales', title: 'Sales ($k)' } },
      sort: 'descending',
      labels: { format: '$,.0f' },
      title: 'Sales by region, ranked',
    },
  },
  'forecast-interval': {
    guide: 'labels-ranges',
    spec: {
      type: 'line',
      data: [
        { month: '2024-07', sales: 176 },
        { month: '2024-08', sales: 183 },
        { month: '2024-09', sales: 179 },
        { month: '2024-10', sales: 191 },
        { month: '2024-11', sales: 197, low: 190, high: 205 },
        { month: '2024-12', sales: 204, low: 192, high: 217 },
        { month: '2025-01', sales: 210, low: 194, high: 228 },
      ],
      encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'sales', title: 'Sales ($k)' }, yMin: { field: 'low' }, yMax: { field: 'high' } },
      labels: { points: 'last' },
      title: 'Sales with a forecast',
    },
  },
  'annotated-latency': {
    guide: 'annotations',
    spec: {
      type: 'line',
      data: latency.slice(0, 32),
      encoding: { x: { field: 'time', type: 'temporal' }, y: { field: 'latency', title: 'Latency (ms)' } },
      annotations: [
        { type: 'line', value: 220, label: 'Limit', color: '#ef4444' },
        { type: 'band', from: 160, to: 200, label: 'Healthy', color: '#14b8a6' },
        { type: 'point', x: '2024-06-01T04:15:00', y: 218, label: 'Release', color: '#f97316' },
      ],
      title: 'Latency around a release',
    },
  },
  'fitted-trend': {
    guide: 'annotations',
    spec: {
      type: 'scatter',
      data: [
        [38, 120], [31, 96], [41, 132], [34, 104], [45, 141], [36, 118], [48, 150], [39, 126], [51, 158], [43, 140], [55, 171], [47, 149],
      ].map(([orders, sold]) => ({ orders, sales: sold })),
      encoding: { x: { field: 'orders', title: 'Orders' }, y: { field: 'sales', title: 'Sales ($k)' } },
      trendline: { method: 'linear', confidence: true, forecast: 4, label: true },
      title: 'Orders and sales',
    },
  },
  'four-panels': {
    guide: 'faceting',
    height: 400,
    spec: {
      type: 'line',
      data: ['West', 'East', 'Central', 'South'].flatMap((region, r) =>
        ['2024-01', '2024-02', '2024-03', '2024-04', '2024-05', '2024-06'].map((month, m) => ({ month, region, sales: 80 + r * 18 + m * (8 + r) - (m === 3 && r === 3 ? 18 : 0) })),
      ),
      encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'sales' } },
      facet: { field: 'region', columns: 2 },
      points: true,
      title: 'Monthly sales',
    },
  },
  'linked-views': {
    guide: 'interactivity',
    spec: {
      type: 'dashboard',
      data: sales,
      layout: { density: 'compact', rowHeight: 64 },
      views: [
        { id: 'region', w: 4, h: 2, spec: { type: 'list', field: 'region', title: 'Region' } },
        { id: 'total', w: 8, h: 2, spec: { type: 'kpi', label: 'Sales ($k)', value: { field: 'sales', aggregate: 'sum' }, filter: [{ param: 'region' }] } },
        {
          id: 'trend',
          w: 12,
          h: 3,
          spec: {
            type: 'line',
            encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'sales' }, series: { field: 'region' } },
            filter: [{ param: 'region' }],
          },
        },
      ],
    },
  },
  brush: {
    guide: 'exploration',
    spec: {
      type: 'dashboard',
      data: Array.from({ length: 180 }, (_, i) => ({
        day: new Date(Date.UTC(2024, 0, 1 + i * 2)).toISOString().slice(0, 10),
        orders: Math.round(220 + i * 0.7 + Math.sin(i / 9) * 34 + Math.sin(i * 1.8) * 16),
      })),
      layout: { density: 'compact', rowHeight: 62 },
      views: [
        { id: 'total', w: 4, h: 3, spec: { type: 'kpi', label: 'Orders in the period', value: { field: 'orders', aggregate: 'sum' }, format: ',d', filter: [{ param: 'period' }] } },
        {
          id: 'detail',
          w: 8,
          h: 3,
          spec: { type: 'line', encoding: { x: { field: 'day', type: 'temporal' }, y: { field: 'orders', title: 'Orders' } }, zoom: { param: 'period', fitY: true } },
        },
        {
          id: 'overview',
          w: 12,
          h: 2,
          spec: {
            type: 'area',
            encoding: { x: { field: 'day', type: 'temporal' }, y: { field: 'orders' } },
            params: [{ name: 'period', select: { type: 'interval' }, value: { kind: 'range', field: 'day', min: '2024-04-01', max: '2024-06-30' } }],
            axes: { y: { show: false } },
          },
        },
      ],
    },
  },
  'sales-page': {
    guide: 'dashboards',
    spec: {
      type: 'dashboard',
      title: 'Sales, first half of 2024',
      data: sales,
      layout: {
        density: 'compact',
        rowHeight: 64,
        sections: [
          { title: 'Filters', views: ['region', 'month'] },
          { title: 'Sales', views: ['total', 'trend', 'table'] },
        ],
      },
      views: [
        { id: 'region', w: 4, h: 2, spec: { type: 'list', field: 'region', title: 'Region' } },
        { id: 'month', w: 8, h: 2, spec: { type: 'dateRange', field: 'month', title: 'Months', format: '%b %Y' } },
        { id: 'total', w: 4, h: 4, spec: { type: 'kpi', label: 'Sales ($k)', value: { field: 'sales', aggregate: 'sum' } } },
        { id: 'trend', title: 'By month', w: 8, h: 4, spec: { type: 'line', encoding: { x: { field: 'month', type: 'temporal', title: '' }, y: { field: 'sales', title: '' }, series: { field: 'region' } } } },
        {
          id: 'table',
          w: 12,
          h: 4,
          spec: {
            type: 'table',
            density: 'compact',
            columns: [
              { field: 'month', type: 'temporal', format: '%b %Y' },
              { field: 'region' },
              { field: 'sales', type: 'quantitative', conditionalFormat: { type: 'bar' } },
            ],
          },
        },
      ],
      interactions: 'auto',
    },
  },
  'agent-draft': {
    guide: 'agent-loop',
    spec: {
      type: 'bar',
      data: regions.map(({ region, sales: sold }) => ({ region, sales: sold })),
      encoding: { x: { field: 'region' }, y: { field: 'sales', title: 'Sales ($k)' } },
      insights: true,
      title: 'Sales by region',
    },
  },
  'sketched-donut': {
    guide: 'themes-sketch',
    height: 360,
    spec: {
      type: 'pie',
      data: [
        { stage: 'Qualified', accounts: 48 },
        { stage: 'Demo', accounts: 31 },
        { stage: 'Proposal', accounts: 18 },
        { stage: 'Closed', accounts: 9 },
      ],
      encoding: { theta: { field: 'accounts' }, color: { field: 'stage' } },
      donut: 0.55,
      palette: ['#14b8a6', '#2563eb', '#9333ea', '#f97316'],
      sketch: { roughness: 1.4, seed: 7 },
      title: 'Accounts by stage',
    },
  },
  'dense-line': {
    guide: 'performance',
    spec: {
      type: 'line',
      data: latency,
      encoding: { x: { field: 'time', type: 'temporal' }, y: { field: 'latency', title: 'Latency (ms)' } },
      annotations: [{ type: 'line', value: 240, label: 'Look into it' }],
      animation: false,
      title: 'Latency over a day',
    },
  },
  'alt-text': {
    guide: 'accessibility',
    spec: {
      type: 'bar',
      data: attainment,
      encoding: { x: { field: 'region', title: '' }, y: { field: 'attainment', title: 'Share of target', format: '.0%' } },
      annotations: [{ type: 'line', value: 1, label: 'Target' }],
      description: 'Sales against target in four regions. West and Central are above target. East and South are below it.',
      title: 'Sales against target',
    },
  },
};
