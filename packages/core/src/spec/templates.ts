import type { ChartSpec, ChartType } from './types';
import { CHART_TYPES } from './types';

/** Agent-facing metadata for one chart family and its starter template. */
export interface ChartTypeInfo {
  /** The chart type string accepted by {@link starterSpec}. */
  type: ChartType;
  /** A one-line description of when to use this chart type. */
  purpose: string;
  /** Required channels, fields, or top-level properties needed for validity. */
  requiredChannels: string[];
  /** A minimal valid starter spec for this chart type. */
  example: ChartSpec;
}

const STARTER_SPECS = {
  line: {
    type: 'line',
    title: 'Monthly users',
    data: [
      { month: '2024-01', users: 42 },
      { month: '2024-02', users: 58 },
      { month: '2024-03', users: 64 },
    ],
    encoding: {
      x: { field: 'month', type: 'temporal' },
      y: { field: 'users' },
    },
  },
  area: {
    type: 'area',
    title: 'Monthly revenue',
    data: [
      { month: '2024-01', revenue: 120 },
      { month: '2024-02', revenue: 150 },
      { month: '2024-03', revenue: 180 },
    ],
    encoding: {
      x: { field: 'month', type: 'temporal' },
      y: { field: 'revenue' },
    },
  },
  bar: {
    type: 'bar',
    title: 'Sales by region',
    data: [
      { region: 'North', sales: 120 },
      { region: 'South', sales: 95 },
      { region: 'West', sales: 140 },
    ],
    encoding: {
      x: { field: 'region' },
      y: { field: 'sales' },
    },
  },
  scatter: {
    type: 'scatter',
    title: 'Price vs. demand',
    data: [
      { price: 10, demand: 80 },
      { price: 15, demand: 65 },
      { price: 20, demand: 48 },
    ],
    encoding: {
      x: { field: 'price' },
      y: { field: 'demand' },
    },
  },
  combo: {
    type: 'combo',
    title: 'Revenue and margin',
    data: [
      { month: 'Jan', revenue: 120, margin: 0.31 },
      { month: 'Feb', revenue: 150, margin: 0.35 },
      { month: 'Mar', revenue: 135, margin: 0.33 },
    ],
    encoding: {
      x: { field: 'month' },
    },
    layers: [
      { mark: 'bar', encoding: { y: { field: 'revenue' } } },
      { mark: 'line', axis: 'right', encoding: { y: { field: 'margin', format: '.0%' } } },
    ],
  },
  histogram: {
    type: 'histogram',
    title: 'Order value distribution',
    data: [
      { value: 12 },
      { value: 18 },
      { value: 25 },
      { value: 32 },
    ],
    encoding: {
      x: { field: 'value' },
    },
  },
  pie: {
    type: 'pie',
    title: 'Share by channel',
    data: [
      { channel: 'Direct', share: 45 },
      { channel: 'Partner', share: 30 },
      { channel: 'Search', share: 25 },
    ],
    encoding: {
      theta: { field: 'share' },
      color: { field: 'channel' },
    },
  },
  heatmap: {
    type: 'heatmap',
    title: 'Activity by day and hour',
    data: [
      { day: 'Mon', hour: 'Morning', activity: 12 },
      { day: 'Mon', hour: 'Evening', activity: 18 },
      { day: 'Tue', hour: 'Morning', activity: 9 },
      { day: 'Tue', hour: 'Evening', activity: 21 },
    ],
    encoding: {
      x: { field: 'day' },
      y: { field: 'hour' },
      color: { field: 'activity' },
    },
  },
  funnel: {
    type: 'funnel',
    title: 'Signup conversion',
    data: [
      { stage: 'Visitors', users: 1000 },
      { stage: 'Trials', users: 420 },
      { stage: 'Customers', users: 180 },
    ],
    encoding: {
      stage: { field: 'stage' },
      value: { field: 'users' },
    },
  },
  kpi: {
    type: 'kpi',
    title: 'Total revenue',
    data: [
      { revenue: 120 },
      { revenue: 150 },
    ],
    value: { field: 'revenue', aggregate: 'sum' },
    label: 'Revenue',
  },
  treemap: {
    type: 'treemap',
    title: 'Portfolio value',
    data: [
      { category: 'Product A', value: 60 },
      { category: 'Product B', value: 40 },
      { category: 'Product C', value: 25 },
    ],
    encoding: {
      category: { field: 'category' },
      value: { field: 'value' },
    },
  },
  gauge: {
    type: 'gauge',
    title: 'Quota attainment',
    data: [
      { attainment: 72 },
      { attainment: 81 },
    ],
    value: { field: 'attainment', aggregate: 'mean' },
    max: 100,
    label: 'Attainment',
  },
  bullet: {
    type: 'bullet',
    title: 'Revenue vs. target',
    data: [
      { revenue: 72 },
      { revenue: 81 },
    ],
    value: { field: 'revenue', aggregate: 'mean' },
    target: 90,
    max: 100,
    label: 'Revenue',
  },
  calendarHeatmap: {
    type: 'calendarHeatmap',
    title: 'Daily activity',
    data: [
      { date: '2024-01-01', value: 3 },
      { date: '2024-01-02', value: 7 },
      { date: '2024-01-03', value: 4 },
    ],
    encoding: {
      date: { field: 'date', type: 'temporal' },
      color: { field: 'value' },
    },
  },
  waterfall: {
    type: 'waterfall',
    title: 'Profit bridge',
    data: [
      { stage: 'Start', change: 100 },
      { stage: 'Growth', change: 35 },
      { stage: 'Costs', change: -20 },
    ],
    encoding: {
      stage: { field: 'stage' },
      value: { field: 'change' },
    },
  },
  slope: {
    type: 'slope',
    title: 'Before and after',
    data: [
      { period: 'Before', score: 42, segment: 'A' },
      { period: 'After', score: 58, segment: 'A' },
      { period: 'Before', score: 35, segment: 'B' },
      { period: 'After', score: 46, segment: 'B' },
    ],
    encoding: {
      x: { field: 'period' },
      y: { field: 'score' },
      series: { field: 'segment' },
    },
  },
  dumbbell: {
    type: 'dumbbell',
    title: 'Before and after by category',
    data: [
      { category: 'A', value: 42, group: 'Before' },
      { category: 'A', value: 58, group: 'After' },
      { category: 'B', value: 35, group: 'Before' },
      { category: 'B', value: 46, group: 'After' },
    ],
    encoding: {
      category: { field: 'category' },
      value: { field: 'value' },
      group: { field: 'group' },
    },
  },
  table: {
    type: 'table',
    title: 'Regional sales',
    data: [
      { region: 'North', sales: 120 },
      { region: 'South', sales: 95 },
    ],
  },
  matrix: {
    type: 'matrix',
    title: 'Sales matrix',
    data: [
      { region: 'North', segment: 'Consumer', sales: 120 },
      { region: 'South', segment: 'Business', sales: 95 },
    ],
    rows: ['region'],
    columns: ['segment'],
    values: [{ field: 'sales', op: 'sum' }],
  },
  box: {
    type: 'box',
    title: 'Latency by tier',
    data: [
      { tier: 'Free', latency: 120 },
      { tier: 'Free', latency: 180 },
      { tier: 'Pro', latency: 90 },
      { tier: 'Pro', latency: 110 },
    ],
    encoding: {
      x: { field: 'tier' },
      y: { field: 'latency' },
    },
  },
  sankey: {
    type: 'sankey',
    title: 'Traffic flow',
    data: [
      { source: 'Visits', target: 'Signup', value: 100 },
      { source: 'Signup', target: 'Trial', value: 60 },
      { source: 'Trial', target: 'Paid', value: 25 },
    ],
    encoding: {
      source: { field: 'source' },
      target: { field: 'target' },
      value: { field: 'value' },
    },
  },
  choropleth: {
    type: 'choropleth',
    title: 'Regional index',
    geo: {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { id: 'A' },
          geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] },
        },
        {
          type: 'Feature',
          properties: { id: 'B' },
          geometry: { type: 'Polygon', coordinates: [[[1, 0], [2, 0], [2, 1], [1, 1], [1, 0]]] },
        },
      ],
    },
    data: [
      { region: 'A', value: 42 },
      { region: 'B', value: 88 },
    ],
    encoding: {
      key: { field: 'region' },
      color: { field: 'value' },
    },
    featureId: 'id',
    projection: 'identity',
  },
  dropdown: {
    type: 'dropdown',
    title: 'Region filter',
    data: [
      { region: 'North' },
      { region: 'South' },
    ],
    field: 'region',
  },
  search: {
    type: 'search',
    title: 'Customer search',
    data: [
      { customer: 'Acme' },
      { customer: 'Globex' },
    ],
    field: 'customer',
  },
  list: {
    type: 'list',
    title: 'Category filter',
    data: [
      { category: 'Hardware' },
      { category: 'Software' },
    ],
    field: 'category',
  },
  range: {
    type: 'range',
    title: 'Price range',
    data: [
      { price: 10 },
      { price: 25 },
    ],
    field: 'price',
  },
  dateRange: {
    type: 'dateRange',
    title: 'Date range',
    data: [
      { date: '2024-01-01' },
      { date: '2024-01-31' },
    ],
    field: 'date',
  },
} satisfies Record<ChartType, ChartSpec>;

const CHART_TYPE_PURPOSES = {
  line: 'Trend over time',
  area: 'Part-to-whole or filled trend over time',
  bar: 'Compare categories',
  scatter: 'Correlation or distribution across two measures',
  combo: 'Two measures or mark types on a shared axis',
  histogram: 'Distribution of one quantitative measure',
  pie: 'Composition of a total',
  heatmap: 'Density across two categories',
  funnel: 'Conversion through stages',
  kpi: 'Single headline value or compact scorecard',
  treemap: 'Hierarchical or categorical part-to-whole',
  gauge: 'Single value against a scale',
  bullet: 'Compact KPI versus a target',
  calendarHeatmap: 'Daily values over a year',
  waterfall: 'Running total or bridge of signed deltas',
  slope: 'Before/after change across series',
  dumbbell: 'Gap between two groups by category',
  table: 'Tabular detail',
  matrix: 'Pivot or cross-tab summary',
  box: 'Spread and distribution by group',
  sankey: 'Flows between nodes',
  choropleth: 'Values over map regions',
  dropdown: 'Single- or multi-select field filter',
  search: 'Text search filter for a field',
  list: 'Checkbox list filter for a field',
  range: 'Numeric range filter for a field',
  dateRange: 'Temporal range filter for a field',
} satisfies Record<ChartType, string>;

const REQUIRED_TEMPLATE_CHANNELS = {
  line: ['x', 'y'],
  area: ['x', 'y'],
  bar: ['x', 'y'],
  scatter: ['x', 'y'],
  combo: ['x', 'layers[].mark', 'layers[].encoding.y'],
  histogram: ['x'],
  pie: ['theta', 'color'],
  heatmap: ['x', 'y', 'color'],
  funnel: ['stage', 'value'],
  kpi: ['value'],
  treemap: ['category', 'value'],
  gauge: ['value', 'max'],
  bullet: ['value'],
  calendarHeatmap: ['date', 'color'],
  waterfall: ['stage', 'value'],
  slope: ['x', 'y', 'series'],
  dumbbell: ['category', 'value', 'group'],
  table: [],
  matrix: ['rows', 'values'],
  box: ['x', 'y'],
  sankey: ['source', 'target', 'value'],
  choropleth: ['geo', 'key', 'color', 'featureId'],
  dropdown: ['field'],
  search: ['field'],
  list: ['field'],
  range: ['field'],
  dateRange: ['field'],
} satisfies Record<ChartType, readonly string[]>;

function cloneSpec(spec: ChartSpec): ChartSpec {
  return JSON.parse(JSON.stringify(spec)) as ChartSpec;
}

/**
 * Return a minimal valid starter spec for a chart type, including placeholder
 * inline data whose fields match the spec's encodings and field references.
 */
export function starterSpec(type: ChartType): ChartSpec {
  return cloneSpec(STARTER_SPECS[type]);
}

/**
 * List every chart type with its purpose, required channels/properties, and a
 * ready-to-render starter spec.
 */
export function listChartTypes(): ChartTypeInfo[] {
  return CHART_TYPES.map((type) => ({
    type,
    purpose: CHART_TYPE_PURPOSES[type],
    requiredChannels: [...REQUIRED_TEMPLATE_CHANNELS[type]],
    example: starterSpec(type),
  }));
}
