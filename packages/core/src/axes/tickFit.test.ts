import { describe, expect, it } from 'vitest';
import type { CartesianChartSpec, ChartSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import { fontString } from '../render/text';
import { buildCartesianModel } from '../runtime/cartesian';
import { buildComboModel } from '../runtime/combo';
import { buildHistogramModel } from '../runtime/histogram';
import { buildWaterfallModel } from '../runtime/waterfall';
import { placeXLabels, resolveXLabels, thinGutterTicks } from './tickLabels';

const tokens = resolveTheme('light');
const large = { width: 640, height: 400 };
const small = { width: 260, height: 130 };
const rows = Array.from({ length: 40 }, (_, i) => ({ name: `n${i % 6}`, x: 1200 + ((i * 7919) % 86000), y: 4200 + ((i * 104729) % 1764) }));
const chart = (type: string, over: object = {}): CartesianChartSpec =>
  ({ type, data: rows, encoding: { x: { field: type === 'bar' ? 'name' : 'x' }, y: { field: 'y' } }, ...over }) as CartesianChartSpec;

/** The distinct steps between neighbouring ticks. */
const steps = (ticks: readonly { value: unknown }[]): number[] =>
  [...new Set(ticks.slice(1).map(({ value }, i) => Math.round((Number(value) - Number(ticks[i].value)) * 1e6) / 1e6))];

describe('ticks for the room there is', () => {
  it.each<[string, CartesianChartSpec]>([
    ['scatter', chart('scatter')],
    ['line', chart('line')],
    ['horizontal bar', chart('bar', { data: rows.slice(0, 6), orientation: 'horizontal' })],
    ['panels', chart('scatter', { facet: { field: 'name' } })],
  ])('labels every gridline of a small %s, evenly, over the same range', (_, spec) => {
    const [big, tight] = [large, small].map((size) => buildCartesianModel(spec, tokens, size));
    expect(tight.y.scale.domain).toEqual(big.y.scale.domain);
    expect(tight.yTicks.length).toBeLessThan(big.yTicks.length);
    for (const model of [big, tight]) {
      const { xTicks, yTicks, frame, orientation } = model;
      const { size, family, weight } = tokens.font;
      expect(steps(yTicks)).toHaveLength(1);
      if (orientation === 'horizontal') {
        expect(placeXLabels(yTicks, 0, frame.width, fontString(size.small, family, weight.normal))).toHaveLength(yTicks.length);
        continue;
      }
      expect(thinGutterTicks(yTicks, size.small)).toHaveLength(yTicks.length);
      expect(steps(xTicks)).toHaveLength(1);
      expect(resolveXLabels(model)).toHaveLength(xTicks.length);
    }
  });

  it('keeps every category label that clears its neighbours, long ones included', () => {
    const model = buildCartesianModel(chart('bar', { data: ['Card', 'Direct debit', 'Invoice'].map((name, y) => ({ name, y: y + 1 })) }), tokens, { width: 270, height: 200 });
    expect(resolveXLabels(model).map(({ text }) => text)).toEqual(['Card', 'Direct debit', 'Invoice']);
  });

  it('takes the number of ticks it is given', () => {
    const asked = (axes: object) => buildCartesianModel(chart('line', { axes }), tokens, small).yTicks.map(({ value }) => value);
    expect(asked({ y: { ticks: 12 } }).length).toBeGreaterThan(8);
    expect(asked({ y: { tickValues: [4200, 4300, 4400, 4500, 4600, 4700, 4800] } })).toHaveLength(7);
  });

  it('fits the other value axes too', () => {
    const bars = [{ stage: 'a', v: 42000 }, { stage: 'b', v: -9000 }, { stage: 'c', v: 14500 }];
    const waterfall = { type: 'waterfall', data: bars, encoding: { stage: { field: 'stage' }, value: { field: 'v' } } } as Extract<ChartSpec, { type: 'waterfall' }>;
    const histogram = { type: 'histogram', data: rows, encoding: { x: { field: 'x' } } } as Extract<ChartSpec, { type: 'histogram' }>;
    const combo = {
      type: 'combo', data: bars.map((row) => ({ ...row, share: row.v / 1e5 })), encoding: { x: { field: 'stage' } },
      layers: [{ mark: 'bar', encoding: { y: { field: 'v' } } }, { mark: 'line', axis: 'right', encoding: { y: { field: 'share' } } }],
    } as Extract<ChartSpec, { type: 'combo' }>;
    const tight = [buildWaterfallModel(waterfall, tokens, small).base.yTicks, buildHistogramModel(histogram, tokens, small).base.xTicks,
      buildComboModel(combo, tokens, small).left.ticks, buildComboModel(combo, tokens, small).right!.ticks];
    const roomy = [buildWaterfallModel(waterfall, tokens, large).base.yTicks, buildHistogramModel(histogram, tokens, large).base.xTicks,
      buildComboModel(combo, tokens, large).left.ticks, buildComboModel(combo, tokens, large).right!.ticks];
    tight.forEach((ticks, i) => {
      expect(ticks.length).toBeLessThan(roomy[i].length);
      expect(steps(ticks)).toHaveLength(1);
    });
  });
});
