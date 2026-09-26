// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resolveTheme, type ThemeTokens } from '../theme';
import { buildCartesianModel, seriesColorDomain, type CartesianChartSpec } from './cartesian';
import type { BarSpec, LineSpec, ScatterSpec } from '../spec/types';
import { categorical, parseColor, rgbaToCss } from '../color';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

// Stub canvas so measureText uses the deterministic SSR heuristic.
beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const tokens = (): ThemeTokens => resolveTheme();
const SIZE = { width: 800, height: 500 };

const build = (spec: CartesianChartSpec) => buildCartesianModel(spec, tokens(), SIZE);

const tickValues = (ticks: { value: number | string }[]): number[] =>
  ticks.map((t) => Number(t.value));

describe('cartesian scale options — axes.tickValues (B1)', () => {
  it('uses explicit y tickValues verbatim (within domain)', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: 0 },
        { x: 'b', y: 50 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
      axes: { y: { tickValues: [0, 25, 50] } },
    };
    const model = build(spec);
    expect(tickValues(model.yTicks)).toEqual([0, 25, 50]);
  });

  it('uses explicit numeric x tickValues', () => {
    const spec: ScatterSpec = {
      type: 'scatter',
      data: [
        { x: 0, y: 1 },
        { x: 10, y: 2 },
      ],
      encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } },
      axes: { x: { tickValues: [0, 5, 10] } },
    };
    const model = build(spec);
    expect(tickValues(model.xTicks)).toEqual([0, 5, 10]);
  });

  it('drops explicit tick values that fall outside the domain', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: 10 },
        { x: 'b', y: 40 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { domain: [0, 50] } } },
      axes: { y: { tickValues: [-10, 0, 25, 50, 99] } },
    };
    const model = build(spec);
    expect(tickValues(model.yTicks)).toEqual([0, 25, 50]);
  });
});

describe('cartesian scale options — log scale (B2)', () => {
  it('y log scale: ticks are powers of the base and map logarithmically', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: 1 },
        { x: 'b', y: 10 },
        { x: 'c', y: 100 },
        { x: 'd', y: 1000 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { type: 'log' } } },
    };
    const model = build(spec);
    expect(tickValues(model.yTicks)).toEqual([1, 10, 100, 1000]);

    // Equal multiplicative steps occupy equal pixel distances on a log scale.
    const s = model.y.scale;
    const d1 = s.map(1) - s.map(10);
    const d2 = s.map(10) - s.map(100);
    const d3 = s.map(100) - s.map(1000);
    expect(d1).toBeCloseTo(d2, 6);
    expect(d2).toBeCloseTo(d3, 6);
  });

  it('y log scale: baseline sits at the plot bottom (zero has no log)', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: 1 },
        { x: 'b', y: 1000 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { type: 'log' } } },
    };
    const model = build(spec);
    expect(model.y.baseline).toBeCloseTo(model.plot.y + model.plot.height, 6);
  });

  it('y log scale: sanitizes a non-positive explicit domain to positive data', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: 2 },
        { x: 'b', y: 200 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { type: 'log', domain: [0, 200] } } },
    };
    const model = build(spec);
    // The lower bound is clamped off zero, so every tick is strictly positive.
    expect(model.yTicks.every((t) => Number(t.value) > 0)).toBe(true);
    expect(Number.isFinite(model.y.scale.map(2))).toBe(true);
  });

  it('numeric x log scale: ticks are powers of the base and map logarithmically', () => {
    const spec: ScatterSpec = {
      type: 'scatter',
      data: [
        { x: 1, y: 1 },
        { x: 10, y: 2 },
        { x: 100, y: 3 },
        { x: 1000, y: 4 },
      ],
      encoding: {
        x: { field: 'x', type: 'quantitative', scale: { type: 'log' } },
        y: { field: 'y' },
      },
    };
    const model = build(spec);
    expect(tickValues(model.xTicks)).toEqual([1, 10, 100, 1000]);

    const p1 = model.x.pixel(1)!;
    const p10 = model.x.pixel(10)!;
    const p100 = model.x.pixel(100)!;
    expect(p10 - p1).toBeCloseTo(p100 - p10, 6);
  });
});

describe('cartesian scale options — scale.zero (B3)', () => {
  it('line: zero:true forces the domain to include zero', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: 20 },
        { x: 'b', y: 50 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { zero: true } } },
    };
    const model = build(spec);
    expect(Math.min(...tickValues(model.yTicks))).toBe(0);
  });

  it('line: default does not include zero for a non-zero baseline data range', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: 20 },
        { x: 'b', y: 50 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    };
    const model = build(spec);
    expect(Math.min(...tickValues(model.yTicks))).toBeGreaterThan(0);
  });

  it('bar: zero:false suppresses the default zero baseline', () => {
    const spec: BarSpec = {
      type: 'bar',
      data: [
        { x: 'a', y: 20 },
        { x: 'b', y: 50 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { zero: false } } },
    };
    const model = build(spec);
    expect(Math.min(...tickValues(model.yTicks))).toBeGreaterThan(0);
  });
});

describe('cartesian scale options — scale.clamp (B4)', () => {
  it('clamps out-of-domain y values into range', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: 0 },
        { x: 'b', y: 50 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { domain: [0, 50], clamp: true } } },
    };
    const model = build(spec);
    // 100 is past the top of the domain; clamped, it lands on the same pixel as 50.
    expect(model.y.scale.map(100)).toBeCloseTo(model.y.scale.map(50), 6);
  });

  it('without clamp, an out-of-domain y value extrapolates past the plot', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'a', y: 0 },
        { x: 'b', y: 50 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y', scale: { domain: [0, 50] } } },
    };
    const model = build(spec);
    // y range is inverted (bottom→top), so a larger value yields a smaller pixel.
    expect(model.y.scale.map(100)).toBeLessThan(model.y.scale.map(50));
  });
});

describe('cartesian scale options — categorical domain (B5)', () => {
  it('honors an explicit categorical x domain order and subset', () => {
    const spec: BarSpec = {
      type: 'bar',
      data: [
        { x: 'A', y: 1 },
        { x: 'B', y: 2 },
        { x: 'C', y: 3 },
      ],
      encoding: { x: { field: 'x', scale: { domain: ['C', 'A'] } }, y: { field: 'y' } },
    };
    const model = build(spec);
    expect(model.x.categories).toEqual(['C', 'A']);
    // The first category sits left of the second.
    expect(model.x.pixel('C')!).toBeLessThan(model.x.pixel('A')!);
  });
});

describe('cartesian scale options — numeric x tick domain filter (B6)', () => {
  it('filters generated numeric x ticks to the explicit domain', () => {
    const spec: ScatterSpec = {
      type: 'scatter',
      data: [
        { x: 0, y: 1 },
        { x: 100, y: 2 },
      ],
      encoding: {
        x: { field: 'x', type: 'quantitative', scale: { domain: [5, 45] } },
        y: { field: 'y' },
      },
    };
    const model = build(spec);
    const xs = tickValues(model.xTicks);
    expect(xs.length).toBeGreaterThan(0);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(5);
    expect(Math.max(...xs)).toBeLessThanOrEqual(45);
  });
});

describe('cartesian palette assignment', () => {
  const css = (hex: string): string => rgbaToCss(parseColor(hex)!);
  const seriesSpec = (palette?: string | string[]): LineSpec => ({
    type: 'line',
    data: [
      { x: 'Jan', y: 1, series: 'A' },
      { x: 'Jan', y: 2, series: 'B' },
      { x: 'Jan', y: 3, series: 'C' },
    ],
    encoding: { x: { field: 'x' }, y: { field: 'y' }, series: { field: 'series' } },
    ...(palette === undefined ? {} : { palette }),
  });

  it('uses a named colorblind palette in series order', () => {
    const model = build(seriesSpec('colorblind'));
    expect(model.series.map((s) => s.color)).toEqual(
      categorical('colorblind').slice(0, 3).map(css),
    );
  });

  it('uses an explicit palette array verbatim and cycles it', () => {
    const model = build(seriesSpec(['#111111', '#222222']));
    expect(model.series.map((s) => s.color)).toEqual(['#111111', '#222222', '#111111'].map(css));
  });

  it('uses the graphein default when palette is absent', () => {
    const model = build(seriesSpec());
    expect(model.series.map((s) => s.color)).toEqual(categorical('graphein').slice(0, 3).map(css));
  });

  it('preserves category colors through filtering and reordered updates', () => {
    const spec = seriesSpec();
    const initial = build(spec);
    const filtered = buildCartesianModel({ ...spec, data: spec.data!.slice(1) }, tokens(), {
      ...SIZE,
      colorDomain: seriesColorDomain(spec),
    });
    expect(filtered.series[0].color).toBe(initial.series[1].color);
    const reordered = buildCartesianModel({ ...spec, data: [...spec.data!].reverse() }, tokens(), {
      ...SIZE,
      colorDomain: initial.colorDomain,
    });
    for (const series of reordered.series) {
      expect(series.color).toBe(
        initial.series.find((candidate) => candidate.key === series.key)?.color,
      );
    }
  });

  it('gives an explicit series color domain priority over retained keys', () => {
    const spec = seriesSpec();
    spec.encoding.series = { field: 'series', scale: { domain: ['C', 'B', 'A'] } };
    const model = buildCartesianModel(spec, tokens(), { ...SIZE, colorDomain: ['A', 'B', 'C'] });
    expect(model.series[0].color).toBe(css(categorical()[2]));
    expect(model.series[2].color).toBe(css(categorical()[0]));
  });

  it('retains the unfiltered tail of a partial explicit color domain', () => {
    const spec = seriesSpec();
    spec.encoding.series = { field: 'series', scale: { domain: ['A'] } };
    const initial = build(spec);
    const filtered = buildCartesianModel({ ...spec, data: spec.data!.slice(2) }, tokens(), {
      ...SIZE,
      colorDomain: initial.colorDomain,
    });
    expect(filtered.colorDomain).toEqual(['A', 'B', 'C']);
    expect(filtered.series[0].color).toBe(initial.series[2].color);
  });
});

describe('cartesian annotation scale insets', () => {
  const annotationSpec = (annotated = false): LineSpec => ({
    type: 'line',
    data: [
      { x: 'Jan', y: 0 },
      { x: 'Feb', y: 40 },
      { x: 'Mar', y: 100 },
    ],
    encoding: { x: { field: 'x' }, y: { field: 'y' } },
    ...(annotated
      ? { annotations: [{ type: 'point' as const, x: 'Mar', y: 100, label: 'Peak' }] }
      : {}),
  });

  it('keeps the value range flush to the plot when no annotations are present', () => {
    const model = build(annotationSpec());

    expect(model.y.scale.map(100)).toBeCloseTo(model.plot.y, 6);
    expect(model.y.scale.map(0)).toBeCloseTo(model.plot.y + model.plot.height, 6);
  });

  it('insets the value range so point callouts at the max have top room', () => {
    const plain = build(annotationSpec());
    const annotated = build(annotationSpec(true));

    expect(annotated.plot).toEqual(plain.plot);
    expect(annotated.y.scale.map(100)).toBeGreaterThan(plain.y.scale.map(100));
    expect(annotated.y.scale.map(100)).toBeGreaterThan(annotated.plot.y);
    expect(annotated.y.scale.map(0)).toBeCloseTo(plain.y.scale.map(0), 6);
  });
});

describe('cartesian difficult numeric and temporal data', () => {
  it.each([1e-9, 5, -5, 1e9])('centers an implicit constant line domain at %s', (value) => {
    const model = build({
      type: 'line',
      data: [
        { x: 'A', y: value },
        { x: 'B', y: value },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    });
    const domain = model.y.scale.domain;
    expect(domain[0]).toBeLessThan(value);
    expect(domain[domain.length - 1]).toBeGreaterThan(value);
    expect(model.y.pixel(value)).toBeGreaterThan(model.plot.y);
    expect(model.y.pixel(value)).toBeLessThan(model.plot.y + model.plot.height);
  });

  it('does not collapse distinct tiny default tick labels to zero', () => {
    const model = build({
      type: 'line',
      data: [
        { x: 'A', y: 1e-8 },
        { x: 'B', y: 5e-8 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    });
    expect(new Set(model.yTicks.map((tick) => tick.label)).size).toBe(model.yTicks.length);
    expect(model.yTicks.every((tick) => tick.label !== '0')).toBe(true);
  });

  it('keeps nearby billion-scale ticks distinct while honoring explicit formats', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [
        { x: 'A', y: 1e9 },
        { x: 'B', y: 1e9 + 5 },
      ],
      encoding: { x: { field: 'x' }, y: { field: 'y' } },
    };
    const model = build(spec);
    expect(new Set(model.yTicks.map((tick) => tick.label)).size).toBe(model.yTicks.length);
    const formatted = build({
      ...spec,
      encoding: { ...spec.encoding, y: { field: 'y', format: 's' } },
    });
    expect(formatted.yTicks.every((tick) => tick.label === '1B')).toBe(true);
  });

  it('honors an explicit temporal domain and centers a singleton date', () => {
    const spec: LineSpec = {
      type: 'line',
      data: [{ x: '2024-02-01', y: 10 }],
      encoding: { x: { field: 'x', type: 'temporal' }, y: { field: 'y' } },
    };
    const single = build(spec);
    expect(single.x.pixel('2024-02-01')).toBeCloseTo(single.plot.x + single.plot.width / 2);
    const explicit = build({
      ...spec,
      encoding: {
        ...spec.encoding,
        x: { ...spec.encoding.x, scale: { domain: ['2024-01-01', '2024-03-01'] } },
      },
    });
    expect(explicit.x.continuous?.domain).toEqual([
      new Date(2024, 0, 1).getTime(),
      new Date(2024, 2, 1).getTime(),
    ]);
    const clamped = build({
      ...spec,
      encoding: {
        ...spec.encoding,
        x: { ...spec.encoding.x, scale: { domain: ['2024-01-01', '2024-03-01'], clamp: true } },
      },
    });
    expect(clamped.x.pixel('2023-12-01')).toBe(clamped.x.pixel('2024-01-01'));
    expect(clamped.x.pixel('2024-04-01')).toBe(clamped.x.pixel('2024-03-01'));
  });

  it('builds large temporal and log datasets without spread-argument limits', () => {
    const data = Array.from({ length: 150_000 }, (_, i) => ({
      x: new Date(2024, 0, 1).getTime() + i * 60_000,
      y: i + 1,
    }));
    const model = build({
      type: 'line',
      data,
      encoding: {
        x: { field: 'x', type: 'temporal' },
        y: { field: 'y', scale: { type: 'log', domain: [0, 150_000] } },
      },
    });
    expect(model.x.continuous?.domain).toEqual([data[0].x, data[data.length - 1].x]);
    expect(model.y.scale.domain[0]).toBe(1);
    expect(model.xTicks.every((tick) => Number.isFinite(tick.pos))).toBe(true);
  });
});
