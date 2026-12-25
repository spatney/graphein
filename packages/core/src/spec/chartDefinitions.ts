import type { ChartType } from './types';

export type ChartFamily = 'cartesian' | 'custom' | 'slicer';
export type ChartEntrance = 'wipe' | 'grow' | 'fade' | 'countUp' | 'sweep' | 'none';
export type InsightFamily = 'series' | 'category' | 'value' | 'distribution' | 'scatter' | 'dynamic' | null;

export interface CategoryInsightDefinition {
  readonly category: string;
  readonly measure: string;
}

export interface ChartDefinition {
  readonly label: string;
  readonly family: ChartFamily;
  /** Public authoring requirements, including slicer fields and required top-level properties. */
  readonly requiredChannels: readonly string[];
  /** Encoding channels validated under `spec.encoding`; slicers/top-level requirements are excluded. */
  readonly encodingChannels: readonly string[];
  /** Further channels under `spec.encoding` that the type reads; it ignores any other. */
  readonly optionalChannels: readonly string[];
  readonly facetable: boolean;
  readonly paintsMarks: boolean;
  readonly entrance: ChartEntrance;
  readonly valueChart: boolean;
  readonly continuousColor: boolean;
  readonly selfDescribing: boolean;
  readonly insightFamily: InsightFamily;
  readonly categoryInsight?: CategoryInsightDefinition;
}

const def = (definition: Omit<ChartDefinition, 'optionalChannels'> & Partial<ChartDefinition>): ChartDefinition => Object.freeze({
  ...definition,
  requiredChannels: Object.freeze([...definition.requiredChannels]),
  encodingChannels: Object.freeze([...definition.encodingChannels]),
  optionalChannels: Object.freeze([...(definition.optionalChannels ?? [])]),
  ...(definition.categoryInsight ? { categoryInsight: Object.freeze({ ...definition.categoryInsight }) } : {}),
});

export const CHART_DEFINITIONS = Object.freeze({
  line: def({ label: 'Line chart', family: 'cartesian', requiredChannels: ['x', 'y'], encodingChannels: ['x', 'y'], optionalChannels: ['series', 'color', 'label', 'yMin', 'yMax'], facetable: true, paintsMarks: true, entrance: 'wipe', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'series' }),
  area: def({ label: 'Area chart', family: 'cartesian', requiredChannels: ['x', 'y'], encodingChannels: ['x', 'y'], optionalChannels: ['series', 'color', 'label', 'yMin', 'yMax', 'y2'], facetable: true, paintsMarks: true, entrance: 'wipe', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'series' }),
  bar: def({ label: 'Bar chart', family: 'cartesian', requiredChannels: ['x', 'y'], encodingChannels: ['x', 'y'], optionalChannels: ['series', 'color', 'label', 'yMin', 'yMax', 'y2'], facetable: true, paintsMarks: true, entrance: 'grow', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'dynamic' }),
  scatter: def({ label: 'Scatter plot', family: 'cartesian', requiredChannels: ['x', 'y'], encodingChannels: ['x', 'y'], optionalChannels: ['color', 'series', 'size', 'label', 'yMin', 'yMax'], facetable: true, paintsMarks: true, entrance: 'grow', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'scatter' }),
  combo: def({ label: 'Combo chart', family: 'custom', requiredChannels: ['x', 'layers[].mark', 'layers[].encoding.y'], encodingChannels: ['x'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  histogram: def({ label: 'Histogram', family: 'custom', requiredChannels: ['x'], encodingChannels: ['x'], optionalChannels: ['series'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'distribution' }),
  pie: def({ label: 'Pie chart', family: 'custom', requiredChannels: ['theta', 'color'], encodingChannels: ['theta', 'color'], facetable: false, paintsMarks: true, entrance: 'sweep', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'category', categoryInsight: { category: 'color', measure: 'theta' } }),
  heatmap: def({ label: 'Heatmap', family: 'custom', requiredChannels: ['x', 'y', 'color'], encodingChannels: ['x', 'y', 'color'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: true, selfDescribing: false, insightFamily: null }),
  funnel: def({ label: 'Funnel chart', family: 'custom', requiredChannels: ['stage', 'value'], encodingChannels: ['stage', 'value'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'category', categoryInsight: { category: 'stage', measure: 'value' } }),
  kpi: def({ label: 'KPI card', family: 'custom', requiredChannels: ['value'], encodingChannels: [], facetable: false, paintsMarks: false, entrance: 'countUp', valueChart: true, continuousColor: false, selfDescribing: true, insightFamily: 'value' }),
  treemap: def({ label: 'Treemap', family: 'custom', requiredChannels: ['category', 'value'], encodingChannels: ['category', 'value'], optionalChannels: ['group', 'color'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'category', categoryInsight: { category: 'category', measure: 'value' } }),
  gauge: def({ label: 'Gauge', family: 'custom', requiredChannels: ['value', 'max'], encodingChannels: [], facetable: false, paintsMarks: false, entrance: 'sweep', valueChart: true, continuousColor: false, selfDescribing: false, insightFamily: 'value' }),
  bullet: def({ label: 'Bullet graph', family: 'custom', requiredChannels: ['value'], encodingChannels: [], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: true, continuousColor: false, selfDescribing: false, insightFamily: 'value' }),
  calendarHeatmap: def({ label: 'Calendar heatmap', family: 'custom', requiredChannels: ['date', 'color'], encodingChannels: ['date', 'color'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: true, selfDescribing: false, insightFamily: null }),
  waterfall: def({ label: 'Waterfall chart', family: 'custom', requiredChannels: ['stage', 'value'], encodingChannels: ['stage', 'value'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'series' }),
  slope: def({ label: 'Slope chart', family: 'custom', requiredChannels: ['x', 'y', 'series'], encodingChannels: ['x', 'y', 'series'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'series' }),
  dumbbell: def({ label: 'Dumbbell plot', family: 'custom', requiredChannels: ['category', 'value', 'group'], encodingChannels: ['category', 'value', 'group'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  table: def({ label: 'Data table', family: 'custom', requiredChannels: [], encodingChannels: [], facetable: false, paintsMarks: false, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: true, insightFamily: null }),
  matrix: def({ label: 'Pivot matrix', family: 'custom', requiredChannels: ['rows', 'values'], encodingChannels: [], facetable: false, paintsMarks: false, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: true, insightFamily: null }),
  box: def({ label: 'Box plot', family: 'cartesian', requiredChannels: ['x', 'y'], encodingChannels: ['x', 'y'], optionalChannels: ['series', 'color'], facetable: true, paintsMarks: true, entrance: 'wipe', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  violin: def({ label: 'Violin plot', family: 'cartesian', requiredChannels: ['x', 'y'], encodingChannels: ['x', 'y'], optionalChannels: ['series', 'color'], facetable: true, paintsMarks: true, entrance: 'wipe', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  sankey: def({ label: 'Sankey diagram', family: 'custom', requiredChannels: ['source', 'target', 'value'], encodingChannels: ['source', 'target', 'value'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  network: def({ label: 'Network diagram', family: 'custom', requiredChannels: ['source', 'target'], encodingChannels: ['source', 'target'], optionalChannels: ['value', 'group'], facetable: false, paintsMarks: true, entrance: 'grow', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  choropleth: def({ label: 'Choropleth map', family: 'custom', requiredChannels: ['geo', 'key', 'color', 'featureId'], encodingChannels: ['key', 'color'], facetable: false, paintsMarks: true, entrance: 'fade', valueChart: false, continuousColor: true, selfDescribing: false, insightFamily: null }),
  radar: def({ label: 'Radar chart', family: 'custom', requiredChannels: ['category', 'value'], encodingChannels: ['category', 'value'], optionalChannels: ['series'], facetable: false, paintsMarks: true, entrance: 'grow', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  gantt: def({ label: 'Gantt chart', family: 'custom', requiredChannels: ['task', 'start', 'end'], encodingChannels: ['task', 'start', 'end'], optionalChannels: ['group', 'progress'], facetable: false, paintsMarks: true, entrance: 'grow', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  sunburst: def({ label: 'Sunburst chart', family: 'custom', requiredChannels: ['levels', 'value'], encodingChannels: ['value'], facetable: false, paintsMarks: true, entrance: 'sweep', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  candlestick: def({ label: 'Candlestick chart', family: 'custom', requiredChannels: ['x', 'open', 'high', 'low', 'close'], encodingChannels: ['x', 'open', 'high', 'low', 'close'], optionalChannels: ['volume'], facetable: false, paintsMarks: true, entrance: 'grow', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: null }),
  bubbleMap: def({ label: 'Bubble map', family: 'custom', requiredChannels: ['longitude', 'latitude'], encodingChannels: ['longitude', 'latitude'], optionalChannels: ['size', 'color', 'label'], facetable: false, paintsMarks: true, entrance: 'grow', valueChart: false, continuousColor: true, selfDescribing: false, insightFamily: null }),
  radialBar: def({ label: 'Radial bar chart', family: 'custom', requiredChannels: ['category', 'value'], encodingChannels: ['category', 'value'], facetable: false, paintsMarks: true, entrance: 'sweep', valueChart: false, continuousColor: false, selfDescribing: false, insightFamily: 'category', categoryInsight: { category: 'category', measure: 'value' } }),
  dropdown: def({ label: 'Dropdown filter', family: 'slicer', requiredChannels: ['field'], encodingChannels: [], facetable: false, paintsMarks: false, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: true, insightFamily: null }),
  search: def({ label: 'Search filter', family: 'slicer', requiredChannels: ['field'], encodingChannels: [], facetable: false, paintsMarks: false, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: true, insightFamily: null }),
  list: def({ label: 'List filter', family: 'slicer', requiredChannels: ['field'], encodingChannels: [], facetable: false, paintsMarks: false, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: true, insightFamily: null }),
  range: def({ label: 'Range filter', family: 'slicer', requiredChannels: ['field'], encodingChannels: [], facetable: false, paintsMarks: false, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: true, insightFamily: null }),
  dateRange: def({ label: 'Date range filter', family: 'slicer', requiredChannels: ['field'], encodingChannels: [], facetable: false, paintsMarks: false, entrance: 'fade', valueChart: false, continuousColor: false, selfDescribing: true, insightFamily: null }),
} satisfies { readonly [K in ChartType]: ChartDefinition });

export function chartDefinition(type: ChartType): ChartDefinition {
  return CHART_DEFINITIONS[type];
}

export function chartTypesWhere(predicate: (definition: ChartDefinition, type: ChartType) => boolean): ReadonlySet<ChartType> {
  const out = new Set<ChartType>();
  for (const type of Object.keys(CHART_DEFINITIONS) as ChartType[]) {
    if (predicate(CHART_DEFINITIONS[type], type)) out.add(type);
  }
  return out;
}

export function chartTypeLabel(type: ChartType): string {
  return chartDefinition(type).label;
}
