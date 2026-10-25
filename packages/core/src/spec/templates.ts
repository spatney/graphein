import type { ChartSpec, ChartType } from './types';
import { CHART_TYPES } from './types';
import { chartDefinition } from './chartDefinitions';
import type { FieldType } from '../types';

export interface FieldRoleInfo {
  /** Spec path, including [] for repeated definitions. */
  path: string;
  role: 'position' | 'measure' | 'category' | 'series' | 'size' | 'time' | 'target' | 'geography' | 'filter' | 'text';
  types: FieldType[];
  required: boolean;
}

export interface DataRequirement {
  code: string;
  fields: string[];
  description: string;
}

export interface CardinalityGuidance {
  fields: string[];
  minimum?: number;
  maximum?: number;
  recommendedMaximum?: number;
  unique?: boolean;
  description: string;
}

export interface AggregationCapability {
  mode: 'rows' | 'aggregate' | 'bin' | 'distribution' | 'value' | 'pivot' | 'lookup' | 'filter-domain' | 'running-total';
  by: string[];
  defaultOp?: string;
  /** Spec path controlling the operation, only when the renderer consumes it. */
  operationPath?: string;
  caveats: string[];
}

export interface ChartCapabilities {
  fieldRoles: FieldRoleInfo[];
  requirements: DataRequirement[];
  cardinality: CardinalityGuidance[];
  aggregation: AggregationCapability;
  features: string[];
}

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
  /** Additive machine-readable authoring guidance, populated by listChartTypes. */
  capabilities?: ChartCapabilities;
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
  radar: {
    type: 'radar',
    title: 'Product comparison',
    data: [
      { attribute: 'Speed', score: 8, product: 'Alpha' },
      { attribute: 'Speed', score: 6, product: 'Beta' },
      { attribute: 'Battery', score: 6, product: 'Alpha' },
      { attribute: 'Battery', score: 9, product: 'Beta' },
      { attribute: 'Camera', score: 9, product: 'Alpha' },
      { attribute: 'Camera', score: 7, product: 'Beta' },
      { attribute: 'Price', score: 5, product: 'Alpha' },
      { attribute: 'Price', score: 8, product: 'Beta' },
      { attribute: 'Design', score: 7, product: 'Alpha' },
      { attribute: 'Design', score: 6, product: 'Beta' },
    ],
    encoding: {
      category: { field: 'attribute' },
      value: { field: 'score' },
      series: { field: 'product' },
    },
  },
  gantt: {
    type: 'gantt',
    title: 'Launch plan',
    data: [
      { task: 'Research', start: '2024-01-02', end: '2024-01-19', team: 'Product' },
      { task: 'Design', start: '2024-01-15', end: '2024-02-09', team: 'Design' },
      { task: 'Build', start: '2024-02-01', end: '2024-03-15', team: 'Engineering' },
      { task: 'Launch', start: '2024-03-20', end: '2024-03-20', team: 'Product' },
    ],
    encoding: {
      task: { field: 'task' },
      start: { field: 'start', type: 'temporal' },
      end: { field: 'end', type: 'temporal' },
      group: { field: 'team' },
    },
  },
  sunburst: {
    type: 'sunburst',
    title: 'Revenue by region',
    data: [
      { region: 'Americas', country: 'United States', revenue: 120 },
      { region: 'Americas', country: 'Brazil', revenue: 40 },
      { region: 'Europe', country: 'Germany', revenue: 70 },
      { region: 'Europe', country: 'France', revenue: 50 },
      { region: 'Asia', country: 'Japan', revenue: 60 },
    ],
    levels: ['region', 'country'],
    encoding: {
      value: { field: 'revenue' },
    },
  },
  candlestick: {
    type: 'candlestick',
    title: 'Daily price',
    data: [
      { date: '2024-01-02', open: 100, high: 106, low: 98, close: 104 },
      { date: '2024-01-03', open: 104, high: 108, low: 101, close: 102 },
      { date: '2024-01-04', open: 102, high: 103, low: 95, close: 96 },
      { date: '2024-01-05', open: 96, high: 101, low: 94, close: 100 },
    ],
    encoding: {
      x: { field: 'date', type: 'temporal' },
      open: { field: 'open' },
      high: { field: 'high' },
      low: { field: 'low' },
      close: { field: 'close' },
    },
  },
  bubbleMap: {
    type: 'bubbleMap',
    title: 'Customers by city',
    data: [
      { city: 'Seattle', lon: -122.33, lat: 47.61, customers: 120 },
      { city: 'Chicago', lon: -87.63, lat: 41.88, customers: 260 },
      { city: 'New York', lon: -74.01, lat: 40.71, customers: 410 },
      { city: 'Austin', lon: -97.74, lat: 30.27, customers: 180 },
    ],
    encoding: {
      longitude: { field: 'lon' },
      latitude: { field: 'lat' },
      size: { field: 'customers' },
      label: { field: 'city' },
    },
  },
  radialBar: {
    type: 'radialBar',
    title: 'Goal progress',
    data: [
      { goal: 'Revenue', pct: 82 },
      { goal: 'Pipeline', pct: 64 },
      { goal: 'Retention', pct: 91 },
      { goal: 'NPS', pct: 47 },
    ],
    encoding: {
      category: { field: 'goal' },
      value: { field: 'pct' },
    },
    max: 100,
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

const ALL_FIELD_TYPES: FieldType[] = ['quantitative', 'temporal', 'nominal', 'ordinal'];
const CATEGORY_TYPES: FieldType[] = ['nominal', 'ordinal'];
const role = (path: string, name: FieldRoleInfo['role'], types = ALL_FIELD_TYPES, required = true): FieldRoleInfo =>
  ({ path, role: name, types, required });
const measure = (path: string, required = true) => role(path, 'measure', ['quantitative'], required);
const category = (path: string, required = true) => role(path, 'category', CATEGORY_TYPES, required);
const requirement = (code: string, fields: string[], description: string): DataRequirement => ({ code, fields, description });
const guidance = (fields: string[], description: string, extra: Omit<CardinalityGuidance, 'fields' | 'description'> = {}): CardinalityGuidance =>
  ({ fields, description, ...extra });
const rows = (caveat = 'Rows are plotted as-is. FieldDef.aggregate does not group them; use an explicit aggregate transform when appropriate.'): AggregationCapability =>
  ({ mode: 'rows', by: [], caveats: [caveat] });
const aggregate = (by: string[], caveat: string, operationPath?: string): AggregationCapability =>
  ({ mode: 'aggregate', by, defaultOp: 'sum', ...(operationPath ? { operationPath } : {}), caveats: [caveat] });
const valueAggregation: AggregationCapability = {
  mode: 'value', by: [], defaultOp: 'sum', operationPath: 'value.aggregate',
  caveats: ['A literal is used directly. A field reference aggregates the rows, defaulting to sum; value, target, and comparison references choose their operations independently.'],
};
const finiteMeasure = (field: string) => requirement('finite-measure', [field], 'Use finite numeric values; supported numeric strings, booleans, and Date epochs retain their existing coercion.');
const cartesianRoles = () => [
  role('encoding.x', 'position'), measure('encoding.y'),
  role('encoding.series', 'series', ALL_FIELD_TYPES, false),
];
const orderedKeys = () => guidance(
  ['encoding.x', 'encoding.series'], 'Prefer one observation at each position within a series. Repeated keys need an explicit decision.', { unique: true },
);
const seriesGuidance = () => guidance(['encoding.series'], 'Legibility depends on the target size; no series are grouped automatically.', { recommendedMaximum: 12 });
const metadata = (
  purpose: string, requiredChannels: string[], fieldRoles: FieldRoleInfo[], aggregation: AggregationCapability,
  requirements: DataRequirement[], cardinality: CardinalityGuidance[], features: string[],
) => ({
  purpose, requiredChannels,
  capabilities: { fieldRoles, aggregation, requirements, cardinality, features: ['transform', ...features] },
});
const slicer = (purpose: string, type: FieldType | undefined, features: string[]) => metadata(
  purpose, ['field'], [role('field', 'filter', type ? [type] : ALL_FIELD_TYPES)],
  {
    mode: 'filter-domain', by: ['field'], defaultOp: type === 'quantitative' || type === 'temporal' ? 'extent' : 'distinct',
    caveats: ['Builds an option/range domain and publishes a selection; does not aggregate measures. Browser interaction and static headless snapshots differ.'],
  },
  [requirement('field-values', ['field'], type === 'temporal' ? 'Use supported dates; local calendar strings retain local-date semantics.'
    : type === 'quantitative' ? 'Use finite numeric values for the range.' : 'Use field values suitable for display and selection.')],
  [guidance(['field'], type ? 'A constant field has no nonzero selectable interval.' : 'For many distinct options prefer search or dropdown over a long checkbox list.')],
  ['selection-param', 'browser-interaction', 'static-snapshot', ...features],
);

// One exhaustive metadata record, driven by the same CHART_TYPES/starter contract.
const CHART_METADATA = {
  line: metadata('Trend over time', ['x', 'y'], cartesianRoles(), rows(),
    [finiteMeasure('encoding.y')],
    [orderedKeys(), seriesGuidance()],
    ['series', 'area-fill', 'facet', 'trendline', 'insights', 'data-labels']),
  area: metadata('Part-to-whole or filled trend over time', ['x', 'y'],
    [...cartesianRoles(), measure('encoding.y2', false)], rows(),
    [finiteMeasure('encoding.y'), requirement('stack-semantics', ['stack'], 'Choose stacking explicitly; gaps do not establish zero observations.')],
    [orderedKeys(), seriesGuidance()],
    ['series', 'stack', 'range-band', 'facet', 'trendline', 'insights']),
  bar: metadata('Compare categories', ['x', 'y'], cartesianRoles(), rows(),
    [finiteMeasure('encoding.y'), requirement('zero-baseline', ['encoding.y.scale'], 'Bar length needs a zero baseline unless the caller explicitly chooses a truncated scale.')],
    [orderedKeys(), guidance(['encoding.x'], 'More categories need more space or an explicit alternative; no top-N filtering is automatic.', { recommendedMaximum: 30 }), seriesGuidance()],
    ['series', 'stack', 'horizontal', 'facet', 'insights', 'data-labels']),
  scatter: metadata('Correlation or distribution across two measures', ['x', 'y'],
    [role('encoding.x', 'position'), measure('encoding.y'), role('encoding.size', 'size', ['quantitative'], false), role('encoding.color', 'category', ALL_FIELD_TYPES, false)],
    rows('Observations remain separate; overlapping points may be draw-side reduced at high density, not aggregated into new data.'),
    [finiteMeasure('encoding.y'), requirement('nonnegative-size', ['encoding.size'], 'When supplied, size needs nonnegative finite values.')],
    [guidance(['encoding.x', 'encoding.y'], 'Dense point clouds may overlap; inspect render evidence rather than assuming every point is distinguishable.')],
    ['bubble-size', 'continuous-color', 'series', 'facet', 'trendline', 'density-reduction']),
  combo: metadata('Two measures or mark types on a shared axis', ['x', 'layers[].mark', 'layers[].encoding.y'],
    [role('encoding.x', 'position'), measure('layers[].encoding.y')], rows(),
    [finiteMeasure('layers[].encoding.y'), requirement('explicit-units', ['layers[].axis'], 'A right axis is an explicit choice; different units are never inferred.')],
    [guidance(['layers'], 'Use a small number of distinct, clearly labeled measures.', { minimum: 1, recommendedMaximum: 3 })],
    ['layered-marks', 'shared-x', 'dual-axis']),
  histogram: metadata('Distribution of one quantitative measure', ['x'], [measure('encoding.x')],
    { mode: 'bin', by: ['encoding.x'], defaultOp: 'count', caveats: ['Bins finite observations and counts them; density changes normalization. FieldDef.aggregate is not a bin operation.'] },
    [finiteMeasure('encoding.x')],
    [guidance(['encoding.x'], 'Constant or singleton inputs have limited distribution evidence.', { minimum: 1 })],
    ['automatic-bins', 'bin-controls', 'density']),
  pie: metadata('Composition of a total', ['theta', 'color'],
    [measure('encoding.theta'), category('encoding.color')],
    aggregate(['encoding.color'], 'Repeated categories aggregate theta (sum by default). Nonpositive slice results cannot express a signed composition.', 'encoding.theta.aggregate'),
    [requirement('nonnegative-composition', ['encoding.theta'], 'A meaningful part-to-whole view needs nonnegative shares and a positive total; do not silently discard negative shares.')],
    [guidance(['encoding.color'], 'Prefer bars or an explicit alternative for many slices; small shares may need callouts.', { recommendedMaximum: 7 })],
    ['donut', 'callout-labels', 'percent-labels']),
  heatmap: metadata('Density across two categories', ['x', 'y', 'color'],
    [category('encoding.x'), category('encoding.y'), measure('encoding.color')],
    { mode: 'lookup', by: ['encoding.x', 'encoding.y'], defaultOp: 'last', caveats: ['Repeated cells overpaint in input order; the last finite value is visible. No cell aggregation or gap filling is implied.'] },
    [finiteMeasure('encoding.color')],
    [guidance(['encoding.x', 'encoding.y'], 'Prefer unique cells. Absent combinations remain absent; cell-label legibility depends on both axis counts and size.', { unique: true })],
    ['cell-labels', 'continuous-color']),
  funnel: metadata('Conversion through stages', ['stage', 'value'],
    [category('encoding.stage'), measure('encoding.value')],
    aggregate(['encoding.stage'], 'Sums values per stage in first-seen order; FieldDef.aggregate does not change this operation.'),
    [requirement('ordered-stages', ['encoding.stage', 'encoding.value'], 'Choose meaningful stage order and nonnegative counts; decreasing values support conversion interpretation.')],
    [guidance(['encoding.stage'], 'Keep stages few enough to compare and label.', { recommendedMaximum: 12 })],
    ['conversion-percent', 'stage-order']),
  kpi: metadata('Single headline value or compact scorecard', ['value'],
    [measure('value'), role('delta', 'measure', ['quantitative'], false)], valueAggregation,
    [requirement('literal-or-aggregate', ['value'], 'Supply a finite literal or explicitly choose a field aggregation; summing rates/identifiers is not justified by their numeric type.')],
    [guidance(['value'], 'A headline resolves to one value, even when source data has many rows.')],
    ['literal-value', 'delta', 'sparkline', 'comparisons', 'unit']),
  treemap: metadata('Hierarchical or categorical part-to-whole', ['category', 'value'],
    [category('encoding.category'), measure('encoding.value'), category('encoding.group', false), role('encoding.color', 'category', ALL_FIELD_TYPES, false)],
    aggregate(['encoding.group', 'encoding.category'], 'Sums positive finite values within each group/category; nonpositive rows do not produce area and FieldDef.aggregate is not consumed.'),
    [requirement('positive-area', ['encoding.value'], 'Area requires positive finite weights. Signed composition needs an explicit alternative.')],
    [guidance(['encoding.category'], 'Many or highly skewed weights create small unlabeled tiles; inspect label omissions.')],
    ['group-hierarchy', 'tile-labels', 'continuous-color']),
  gauge: metadata('Single value against a scale', ['value', 'max'],
    [measure('value'), role('max', 'target', ['quantitative']), role('target', 'target', ['quantitative'], false)], valueAggregation,
    [requirement('bounded-scale', ['min', 'max'], 'Choose a finite maximum greater than the minimum; a target alone does not establish a maximum.')],
    [guidance(['value'], 'One resolved value per gauge; use multiple views for independent KPIs.')],
    ['literal-value', 'target', 'compare', 'bands', 'legend']),
  bullet: metadata('Compact KPI versus a target', ['value'],
    [measure('value'), role('target', 'target', ['quantitative'], false)], valueAggregation,
    [requirement('comparable-target', ['value', 'target', 'ranges'], 'Targets and qualitative ranges must use the same caller-defined units as the value.')],
    [guidance(['value'], 'One resolved KPI per bullet graph.')],
    ['literal-value', 'target', 'qualitative-ranges']),
  calendarHeatmap: metadata('Daily values over a year', ['date', 'color'],
    [role('encoding.date', 'time', ['temporal']), measure('encoding.color')],
    aggregate(['encoding.date'], 'Sums finite values within each local calendar day. Missing days are not zero and daily aggregation must be meaningful.'),
    [requirement('valid-calendar-date', ['encoding.date'], 'Use valid dates; explicit offsets and local bare calendar dates keep their existing parsing semantics.'), finiteMeasure('encoding.color')],
    [guidance(['encoding.date'], 'Dense daily data over roughly a year fits the calendar idiom; long spans need more space.')],
    ['local-calendar', 'continuous-color']),
  waterfall: metadata('Running total or bridge of signed deltas', ['stage', 'value'],
    [category('encoding.stage'), measure('encoding.value')],
    { mode: 'running-total', by: [], defaultOp: 'sum', caveats: ['Each row is an ordered signed step. Repeated stage labels are not grouped; totals/subtotals are explicit configuration.'] },
    [finiteMeasure('encoding.value'), requirement('ordered-deltas', ['encoding.stage'], 'The row order and whether values are deltas are caller decisions, not consequences of numeric signs.')],
    [guidance(['encoding.stage'], 'A short bridge is easier to label and audit.', { recommendedMaximum: 20 })],
    ['signed-deltas', 'total', 'subtotals']),
  slope: metadata('Before/after change across series', ['x', 'y', 'series'],
    [role('encoding.x', 'position'), measure('encoding.y'), role('encoding.series', 'series')],
    { mode: 'lookup', by: ['encoding.series', 'encoding.x'], defaultOp: 'first', caveats: ['Uses the first usable value at each series/position; repeated keys are not summed. Missing endpoints are not invented.'] },
    [finiteMeasure('encoding.y'), requirement('comparable-endpoints', ['encoding.x', 'encoding.series'], 'Before/after interpretation requires comparable positions for each series.')],
    [guidance(['encoding.x'], 'Two positions support before/after comparison; additional positions are supported but change the interpretation.', { minimum: 2, recommendedMaximum: 2 }), orderedKeys(), seriesGuidance()],
    ['endpoint-labels', 'color-by-change']),
  dumbbell: metadata('Gap between two groups by category', ['category', 'value', 'group'],
    [category('encoding.category'), measure('encoding.value'), role('encoding.group', 'series')],
    rows('Retains finite dots per category/group without aggregating duplicates. More than two groups are supported, but do not imply a single before/after pair.'),
    [finiteMeasure('encoding.value'), requirement('comparable-groups', ['encoding.group'], 'Choose comparable group meanings; missing pairs remain missing.')],
    [guidance(['encoding.group'], 'Two groups make one gap easiest to interpret.', { minimum: 2, recommendedMaximum: 2 }), guidance(['encoding.category', 'encoding.group'], 'Prefer one value per comparison endpoint.', { unique: true })],
    ['gap-sort', 'multiple-groups', 'dot-labels']),
  table: metadata('Tabular detail', [], [role('columns[].field', 'text', ALL_FIELD_TYPES, false)],
    rows('Displays individual rows. Optional totals aggregate columns separately; they do not replace the detail rows.'),
    [requirement('column-discovery', ['columns'], 'Declare columns for intentional ordering and explicit heterogeneous/nested field visibility.')],
    [guidance(['columns'], 'Browser tables support scrolling; static headless output can only display rows/columns that fit.')],
    ['sorting', 'scrolling', 'totals', 'groups', 'conditional-format', 'sparklines', 'frozen-columns', 'row-selection', 'static-snapshot']),
  matrix: metadata('Pivot or cross-tab summary', ['rows', 'values'],
    [category('rows[]'), category('columns[]', false), measure('values[].field')],
    { mode: 'pivot', by: ['rows[]', 'columns[]'], defaultOp: 'sum', operationPath: 'values[].op', caveats: ['Aggregates records at each pivot cell with an explicit operation (sum by default). showAs computes percentages from leaf-cell denominators.'] },
    [requirement('aggregation-choice', ['values[].op'], 'Choose the aggregation and denominator deliberately; numeric type alone does not justify summation.')],
    [guidance(['rows[]', 'columns[]'], 'Cell count grows with the product of distinct keys; sparse cells do not establish zero observations.')],
    ['pivot', 'totals', 'show-as-percent', 'conditional-format', 'expand-collapse', 'row-sort', 'cross-filter', 'scrolling', 'static-snapshot']),
  box: metadata('Spread and distribution by group', ['x', 'y'],
    [category('encoding.x'), measure('encoding.y'), role('encoding.series', 'series', ALL_FIELD_TYPES, false)],
    { mode: 'distribution', by: ['encoding.x', 'encoding.series'], defaultOp: 'quartiles', caveats: ['Summarizes finite raw observations as quartiles/whiskers/outliers; do not pass precomputed means as though they were a distribution.'] },
    [finiteMeasure('encoding.y')],
    [guidance(['encoding.x', 'encoding.series'], 'Multiple observations per group are needed to convey a meaningful spread; singleton/constant groups are degenerate.')],
    ['quartiles', 'whiskers', 'outliers', 'series']),
  sankey: metadata('Flows between nodes', ['source', 'target', 'value'],
    [role('encoding.source', 'category'), role('encoding.target', 'category'), measure('encoding.value')],
    rows('Each positive finite row is a link; repeated links remain separate. Node magnitude is derived from incident flows.'),
    [requirement('acyclic-positive-flow', ['encoding.source', 'encoding.target', 'encoding.value'], 'Use nonempty distinct endpoints and positive weights. Self-links and feedback/cyclic links cannot all be represented.')],
    [guidance(['encoding.source', 'encoding.target'], 'Many nodes or links need more space; omitted labels and feedback links require review.')],
    ['flow-width', 'node-labels']),
  choropleth: metadata('Values over map regions', ['geo', 'key', 'color', 'featureId'],
    [role('encoding.key', 'geography'), measure('encoding.color')],
    { mode: 'lookup', by: ['encoding.key'], defaultOp: 'last', caveats: ['The last finite value for each nonempty join key is used. Unmatched data/geometry is not a zero observation; repeated keys are not summed.'] },
    [requirement('geojson-join', ['geo', 'featureId', 'encoding.key'], 'Supply geometry and an explicit matching feature property; neither geometry nor geographic meaning is inferred from names.'), finiteMeasure('encoding.color')],
    [guidance(['encoding.key'], 'Prefer one measure per feature key and review join coverage.', { unique: true })],
    ['geojson', 'projection', 'continuous-color']),
  radar: metadata('Compare several measures across series', ['category', 'value'],
    [category('encoding.category'), measure('encoding.value'), role('encoding.series', 'series', ALL_FIELD_TYPES, false)],
    { mode: 'lookup', by: ['encoding.series', 'encoding.category'], defaultOp: 'first', caveats: ['Uses the first finite value at each series/spoke; repeated keys are not summed and missing spokes are not invented.'] },
    [finiteMeasure('encoding.value'), requirement('comparable-scale', ['encoding.value', 'max'], 'Every spoke shares one radial scale, so measures need comparable units (scores, percentages, normalized values).')],
    [guidance(['encoding.category'], 'Three to about ten spokes read well; fewer than three cannot enclose an area.', { minimum: 3, recommendedMaximum: 10 }), guidance(['encoding.series'], 'A few overlapping polygons stay distinguishable.', { recommendedMaximum: 5 })],
    ['series', 'polygon-grid', 'circle-grid', 'fill', 'points']),
  gantt: metadata('Schedule of tasks over time', ['task', 'start', 'end'],
    [category('encoding.task'), role('encoding.start', 'time', ['temporal', 'quantitative']), role('encoding.end', 'time', ['temporal', 'quantitative']),
      role('encoding.group', 'series', CATEGORY_TYPES, false), role('encoding.progress', 'measure', ['quantitative'], false)],
    rows('Each row is one bar (or a milestone when end equals start); repeated tasks share a lane and are not merged.'),
    [requirement('ordered-interval', ['encoding.start', 'encoding.end'], 'Each row needs a valid start and an end at or after it; reversed or missing bounds are not reordered or invented.'),
      requirement('progress-fraction', ['encoding.progress'], 'When supplied, progress is a fraction from 0 to 1.')],
    [guidance(['encoding.task'], 'Each lane needs vertical room for its label; long plans need more height.', { recommendedMaximum: 30 })],
    ['milestones', 'progress', 'group-color', 'lane-sort', 'annotations']),
  sunburst: metadata('Hierarchical part-to-whole in rings', ['levels', 'value'],
    [category('levels[]'), measure('encoding.value')],
    aggregate(['levels[]'], 'Sums positive finite values at every level of the hierarchy; nonpositive rows add no angle and FieldDef.aggregate is not consumed.'),
    [requirement('positive-weights', ['encoding.value'], 'Arc angles need positive finite weights. Signed composition needs an explicit alternative.'),
      requirement('consistent-hierarchy', ['levels[]'], 'Each row carries every level field; missing parents are not inferred.')],
    [guidance(['levels[]'], 'Two to four rings stay legible; outer rings get thin with many leaves.', { minimum: 1, recommendedMaximum: 4 })],
    ['hierarchy', 'center-total', 'arc-labels']),
  candlestick: metadata('Open/high/low/close price action over time', ['x', 'open', 'high', 'low', 'close'],
    [role('encoding.x', 'time', ['temporal', 'ordinal', 'nominal']), measure('encoding.open'), measure('encoding.high'), measure('encoding.low'), measure('encoding.close')],
    rows('Each row is one period; repeated periods draw separate candles and are not merged.'),
    [requirement('ohlc-range', ['encoding.open', 'encoding.high', 'encoding.low', 'encoding.close'], 'Use finite prices where low ≤ open, close ≤ high; inconsistent ranges are drawn to their extremes rather than corrected.')],
    [guidance(['encoding.x'], 'Candles narrow as periods increase; very long series read better as a line.', { recommendedMaximum: 250 })],
    ['ohlc-style', 'up-down-colors', 'annotations']),
  bubbleMap: metadata('Sized points over geography', ['longitude', 'latitude'],
    [role('encoding.longitude', 'geography', ['quantitative']), role('encoding.latitude', 'geography', ['quantitative']),
      role('encoding.size', 'size', ['quantitative'], false), role('encoding.color', 'category', ALL_FIELD_TYPES, false), role('encoding.label', 'text', ALL_FIELD_TYPES, false)],
    rows('Each row is one bubble at its coordinates; nearby rows overlap rather than being clustered or summed. Rows with unusable coordinates or sizes, or (over a basemap) off the map, are omitted and counted.'),
    [requirement('valid-coordinates', ['encoding.longitude', 'encoding.latitude'], 'Longitude must be in −180…180 and latitude in −90…90 degrees; names are never geocoded.'),
      requirement('nonnegative-size', ['encoding.size'], 'When supplied, size needs nonnegative finite values: non-finite sizes are omitted, and a negative size keeps only its location (a hollow ring, not an area).')],
    [guidance(['encoding.longitude', 'encoding.latitude'], 'Dense points overlap; inspect render evidence rather than assuming every bubble is distinguishable.')],
    ['geojson-basemap', 'projection', 'bubble-size', 'size-legend', 'continuous-color', 'categorical-color', 'bubble-labels']),
  radialBar: metadata('Category values as arcs around a center', ['category', 'value'],
    [category('encoding.category'), measure('encoding.value')],
    aggregate(['encoding.category'], 'Sums finite nonnegative values per category in first-seen order; negative and non-numeric rows are omitted and counted. FieldDef.aggregate does not change this operation.'),
    [requirement('nonnegative-values', ['encoding.value'], 'Arc length and wedge area need nonnegative values; choose max explicitly for percentages.')],
    [guidance(['encoding.category'], 'A handful of rings or wedges stays legible.', { recommendedMaximum: 12 })],
    ['radial-layout', 'polar-layout', 'tracks', 'max']),
  dropdown: slicer('Single- or multi-select field filter', undefined, ['single-select', 'multiple-select']),
  search: slicer('Text search filter for a field', undefined, ['text-search']),
  list: slicer('Checkbox list filter for a field', undefined, ['multiple-select']),
  range: slicer('Numeric range filter for a field', 'quantitative', ['numeric-range']),
  dateRange: slicer('Temporal range filter for a field', 'temporal', ['date-range', 'presets']),
} satisfies Record<ChartType, Omit<ChartTypeInfo, 'type' | 'example'> & { capabilities: ChartCapabilities }>;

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
 * List every registered chart/slicer type, machine-readable data requirements
 * and capabilities, and a ready-to-render starter. Guidance never transforms data.
 */
export function listChartTypes(): (ChartTypeInfo & { capabilities: ChartCapabilities })[] {
  return CHART_TYPES.map((type) => ({
    type,
    purpose: CHART_METADATA[type].purpose,
    requiredChannels: [...chartDefinition(type).requiredChannels],
    example: starterSpec(type),
    capabilities: JSON.parse(JSON.stringify(CHART_METADATA[type].capabilities)) as ChartCapabilities,
  }));
}
