import { describe, expect, it } from 'vitest';
import { customRenderers, cartesianRenderers, CARTESIAN_TYPES } from '../charts';
import { FACETABLE_TYPES } from '../runtime/facet';
import { chartTypeLabel } from '../a11y/describe';
import { CHART_TYPES, type ChartType } from './types';
import { CHART_DEFINITIONS, chartDefinition, chartTypesWhere } from './chartDefinitions';

const oldCanvasMarkTypes: readonly ChartType[] = [
  'line', 'area', 'bar', 'scatter', 'box', 'pie', 'heatmap', 'sankey', 'network', 'choropleth',
  'combo', 'histogram', 'funnel', 'treemap', 'waterfall', 'calendarHeatmap', 'slope',
  'dumbbell', 'bullet', 'radar', 'gantt', 'sunburst', 'candlestick', 'bubbleMap', 'radialBar', 'violin',
];
const oldCountUpTypes: readonly ChartType[] = ['kpi'];
const oldSweepTypes: readonly ChartType[] = ['pie', 'gauge', 'sunburst', 'radialBar'];
const oldValueChartTypes: readonly ChartType[] = ['kpi', 'gauge', 'bullet'];
const oldContinuousColorTypes: readonly ChartType[] = ['heatmap', 'choropleth', 'calendarHeatmap', 'bubbleMap'];
const oldSeriesInsightTypes: readonly ChartType[] = ['line', 'area', 'slope', 'waterfall'];
const oldCategoryInsightTypes: readonly ChartType[] = ['pie', 'funnel', 'treemap', 'radialBar'];
const oldFacetableTypes: readonly ChartType[] = ['line', 'area', 'bar', 'scatter', 'box', 'violin'];
const oldCartesianTypes: readonly ChartType[] = ['line', 'area', 'bar', 'scatter', 'box', 'violin'];
const oldRequiredEncodingChannels = {
  line: ['x', 'y'], area: ['x', 'y'], bar: ['x', 'y'], scatter: ['x', 'y'], combo: ['x'], histogram: ['x'],
  pie: ['theta', 'color'], heatmap: ['x', 'y', 'color'], funnel: ['stage', 'value'], box: ['x', 'y'], violin: ['x', 'y'],
  sankey: ['source', 'target', 'value'], network: ['source', 'target'], choropleth: ['key', 'color'], treemap: ['category', 'value'],
  calendarHeatmap: ['date', 'color'], waterfall: ['stage', 'value'], slope: ['x', 'y', 'series'],
  dumbbell: ['category', 'value', 'group'], gauge: [], bullet: [], kpi: [], table: [], matrix: [],
  radar: ['category', 'value'], gantt: ['task', 'start', 'end'], sunburst: ['value'],
  candlestick: ['x', 'open', 'high', 'low', 'close'], bubbleMap: ['longitude', 'latitude'], radialBar: ['category', 'value'],
  dropdown: [], search: [], list: [], range: [], dateRange: [],
} satisfies Record<ChartType, readonly string[]>;

function sorted(types: Iterable<ChartType>): ChartType[] {
  return [...types].sort();
}

describe('chart definitions registry', () => {
  it('defines every chart type exactly once', () => {
    expect(Object.keys(CHART_DEFINITIONS).sort()).toEqual([...CHART_TYPES].sort());
    for (const type of CHART_TYPES) expect(chartDefinition(type)).toBe(CHART_DEFINITIONS[type]);
  });

  it('preserves the previously hand-maintained chart type sets', () => {
    expect(sorted(chartTypesWhere((definition) => definition.paintsMarks))).toEqual(sorted(oldCanvasMarkTypes));
    expect(sorted(chartTypesWhere((definition) => definition.entrance === 'countUp'))).toEqual(sorted(oldCountUpTypes));
    expect(sorted(chartTypesWhere((definition) => definition.entrance === 'sweep'))).toEqual(sorted(oldSweepTypes));
    expect(sorted(chartTypesWhere((definition) => definition.valueChart))).toEqual(sorted(oldValueChartTypes));
    expect(sorted(chartTypesWhere((definition) => definition.continuousColor))).toEqual(sorted(oldContinuousColorTypes));
    expect(sorted(chartTypesWhere((definition) => definition.insightFamily === 'series'))).toEqual(sorted(oldSeriesInsightTypes));
    expect(sorted(chartTypesWhere((definition) => definition.insightFamily === 'category'))).toEqual(sorted(oldCategoryInsightTypes));
    expect(sorted(chartTypesWhere((definition) => definition.facetable))).toEqual(sorted(oldFacetableTypes));
    expect(sorted(CARTESIAN_TYPES)).toEqual(sorted(oldCartesianTypes));
    for (const type of CHART_TYPES) {
      expect(chartDefinition(type).encodingChannels).toEqual(oldRequiredEncodingChannels[type]);
    }
  });

  it('keeps facetable types derived from the registry', () => {
    expect(sorted(FACETABLE_TYPES)).toEqual(sorted(chartTypesWhere((definition) => definition.facetable)));
  });

  it('has a renderer for every chart type', () => {
    for (const type of CHART_TYPES) {
      const renderer = CARTESIAN_TYPES.has(type) ? cartesianRenderers[type] : customRenderers[type];
      expect(renderer, type).toBeTypeOf('function');
    }
  });

  it('has a specific non-generic accessible label for every chart type', () => {
    for (const type of CHART_TYPES) {
      expect(chartDefinition(type).label, type).not.toBe('Chart');
      expect(chartTypeLabel(type), type).toBe(chartDefinition(type).label);
    }
    expect(chartTypeLabel('not-a-type')).toBe('Chart');
  });
});
