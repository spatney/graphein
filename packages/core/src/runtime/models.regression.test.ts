// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { resolveTheme } from '../theme';
import { allCharts } from '../charts';
import { renderToContext } from './headless';
import { stressContext } from './stress.context';
import { buildComboModel } from './combo';
import { buildSlopeModel } from './slope';
import { buildDumbbellModel } from './dumbbell';
import { buildHistogramModel } from './histogram';
import { buildWaterfallModel } from './waterfall';
import { buildCartesianModel, type CartesianChartSpec } from './cartesian';
import { buildRenderReport } from './report';
import { buildFacetModels, drawFacet, facetReport } from './facet';
import type { BarSpec, ComboSpec, DumbbellSpec, HistogramSpec, LineSpec, SlopeSpec, WaterfallSpec } from '../spec/types';

const tokens = resolveTheme();
const size = { width: 640, height: 360 };

describe('chart model regressions', () => {
  it('nices a linear x axis on a fine grid instead of stretching to the next tick', () => {
    const spec: CartesianChartSpec = {
      type: 'scatter',
      data: [
        { x: -25.26, y: 1 },
        { x: 104.44, y: 2 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    };
    const model = buildCartesianModel(spec, tokens, size);
    expect(model.x.continuous?.domain).toEqual([-30, 110]);
    expect(model.xTicks.map((tick) => tick.value)).toEqual([-20, 0, 20, 40, 60, 80, 100]);
    const unniced = buildCartesianModel(
      { ...spec, encoding: { ...spec.encoding, x: { field: 'x', scale: { nice: false } } } } as CartesianChartSpec,
      tokens,
      size,
    );
    expect(unniced.x.continuous?.domain).toEqual([-25.26, 104.44]);
  });

  it('draws Date values on categorical band scales with date labels', () => {
    const spec: BarSpec = {
      type: 'bar',
      data: [
        { day: new Date(2024, 0, 1), value: 10 },
        { day: new Date(2024, 0, 2), value: 20 },
      ],
      encoding: { x: { field: 'day', type: 'ordinal' }, y: { field: 'value' } },
    };
    const probe = stressContext(size.width, size.height);
    const report = renderToContext({ marks: probe.ctx, ...size }, spec);
    expect(report.evidence?.marks.visible).toBe(2);
    expect(report.diagnostics.map((d) => d.code)).not.toContain('no-visible-marks');
    const model = buildCartesianModel(spec, tokens, size);
    expect(model.xTicks.map((tick) => tick.label)).toEqual(['Jan 1', 'Jan 2']);
  });

  it('labels a histogram of tiny densities with distinct values', () => {
    const spec: HistogramSpec = {
      type: 'histogram', density: true, encoding: { x: { field: 'v' } }, data: Array.from({ length: 40 }, (_, i) => ({ v: i * 60 })),
    };
    const labels = buildHistogramModel(spec, tokens, size).base.yTicks.map((tick) => tick.label);
    expect(labels.length).toBeGreaterThan(2);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('honors combo per-axis explicit domains and x domains', () => {
    const spec: ComboSpec = {
      type: 'combo',
      data: [
        { x: 1, revenue: 100, margin: 2 },
        { x: 2, revenue: 101, margin: 3 },
      ],
      encoding: { x: { field: 'x', type: 'quantitative', scale: { domain: [0, 4], nice: false } } },
      layers: [
        { mark: 'line', encoding: { y: { field: 'revenue', scale: { domain: [0, 200], nice: false } } } },
        { mark: 'line', axis: 'right', encoding: { y: { field: 'margin', scale: { domain: [0, 10], nice: false } } } },
      ],
    };
    const model = buildComboModel(spec, tokens, size);
    expect(model.x.continuous?.domain).toEqual([0, 4]);
    expect(model.left.ticks[0].value).toBe(0);
    expect(model.layers[0].model.y.scale.domain).toEqual([0, 200]);
    expect(model.layers[1].model.y.scale.domain).toEqual([0, 10]);
  });

  it('uses explicit palettes for slope and dumbbell groups', () => {
    const slope: SlopeSpec = {
      type: 'slope',
      palette: ['#ff0000', '#00ff00'],
      data: [
        { period: 'Before', segment: 'A', score: 1 },
        { period: 'After', segment: 'A', score: 2 },
        { period: 'Before', segment: 'B', score: 2 },
        { period: 'After', segment: 'B', score: 3 },
      ],
      encoding: { x: { field: 'period' }, y: { field: 'score' }, series: { field: 'segment' } },
    };
    expect(buildSlopeModel(slope, tokens, size).series.map((series) => series.color)).toEqual(['rgb(255, 0, 0)', 'rgb(0, 255, 0)']);

    const dumbbell: DumbbellSpec = {
      type: 'dumbbell',
      palette: ['#ff0000', '#00ff00'],
      data: [
        { category: 'A', group: 'Before', value: 1 },
        { category: 'A', group: 'After', value: 2 },
      ],
      encoding: { category: { field: 'category' }, group: { field: 'group' }, value: { field: 'value' } },
    };
    expect(buildDumbbellModel(dumbbell, tokens, size).groups.map((group) => group.color)).toEqual(['rgb(255, 0, 0)', 'rgb(0, 255, 0)']);
  });

  it('reports numeric-string marks clipped by an explicit domain', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: '1' },
        { x: 'b', y: '10' },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { domain: [0, 5], nice: false } } },
    };
    const model = buildCartesianModel(spec, tokens, size);
    const report = buildRenderReport({ type: 'line', spec, data: spec.data, tokens, size, model });
    expect(report.diagnostics.map((d) => d.code)).toContain('marks-clipped');
  });

  it('keeps per-facet diagnostic detail when codes repeat', () => {
    const spec: BarSpec = {
      type: 'bar',
      data: [
        { f: 'one', x: 'a', y: 10 },
        { f: 'two', x: 'b', y: 20 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { domain: [0, 1], nice: false } } },
      facet: { field: 'f' },
    };
    const layout = buildFacetModels(spec, tokens, size)!;
    const probe = stressContext(size.width, size.height);
    drawFacet({ marks: { ctx: probe.ctx }, width: size.width, height: size.height, headless: true } as never, spec, layout, tokens, allCharts);
    const report = facetReport(spec, layout, tokens, size);
    const clipped = report.diagnostics.find((d) => d.code === 'marks-clipped');
    expect(clipped?.details?.facets).toEqual(['one', 'two']);
    expect(clipped?.details?.count).toBe(2);
  });

  it('addresses duplicate waterfall stages by slot key', () => {
    const spec: WaterfallSpec = {
      type: 'waterfall',
      data: [
        { stage: 'Renewals', change: 10 },
        { stage: 'Renewals', change: -3 },
      ],
      encoding: { stage: { field: 'stage' }, value: { field: 'change' } },
    };
    const model = buildWaterfallModel(spec, tokens, size);
    expect(model.slotKeys).toEqual(['0:Renewals', '1:Renewals']);
    expect(model.base.x.pixel(model.bars[0].key)).not.toBe(model.base.x.pixel(model.bars[1].key));
  });

  it('stacks mixed-sign area domains with separate positive and negative totals', () => {
    const spec: CartesianChartSpec = {
      type: 'area',
      data: [
        { x: 'a', series: 'pos', y: 5 },
        { x: 'a', series: 'neg', y: -3 },
        { x: 'a', series: 'neg2', y: -4 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y' }, series: { field: 'series' } },
      stack: true,
    };
    expect(buildCartesianModel(spec, tokens, size).y.scale.domain).toEqual([-8, 6]);
  });
});
