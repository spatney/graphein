// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resolveTheme, type ThemeTokens } from '../theme';
import { buildCartesianModel, seriesColorDomain, type CartesianChartSpec } from './cartesian';
import type { BarSpec, LineSpec, ScatterSpec } from '../spec/types';
import { categorical, parseColor, rgbaToCss } from '../color';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { resolveXLabels } from '../axes/tickLabels';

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

describe('temporal and year axes', () => {
  const daily = (start: string, days: number) => {
    const [y, m, d] = start.split('-').map(Number);
    return Array.from({ length: days }, (_, i) => ({ d: new Date(y, m - 1, d + i), v: i }));
  };
  const line = (data: LineSpec['data'], over: Partial<LineSpec> = {}): LineSpec => ({
    type: 'line',
    data,
    encoding: { x: { field: 'd', type: 'temporal' }, y: { field: 'v' } },
    ...over,
  });

  it.each([
    ['2024-03-10', 16],
    ['2023-04-27', 342],
    ['2024-01-03', 3],
    ['2024-01-31', 60],
    ['2020-02-29', 1500],
  ])('never labels a date outside the data (%s + %i days)', (start, days) => {
    const data = daily(start, days);
    const model = build(line(data));
    const times = tickValues(model.xTicks);
    expect(times.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...times)).toBeGreaterThanOrEqual(data[0].d.getTime());
    expect(Math.max(...times)).toBeLessThanOrEqual(data[days - 1].d.getTime());
  });

  it('writes ticks in the axis format, else in the channel\'s without idle decimals', () => {
    const labels = (axis?: string): string[] => build({
      type: 'line', data: [{ x: 1, y: 0 }, { x: 2, y: 4000 }],
      encoding: { x: { field: 'x' }, y: { field: 'y', format: '$,.2f' } }, ...(axis ? { axes: { y: { format: axis } } } : {}),
    }).yTicks.map(({ label }) => label);
    expect(labels()).toContain('$4,000');
    expect(labels('.1s')).toContain('4k');
  });

  it('honors axes.x.format and tickValues on a temporal axis', () => {
    const picks = [new Date(2024, 2, 12).getTime(), new Date(2024, 2, 20).getTime(), new Date(2024, 5, 1).getTime()];
    const model = build(line(daily('2024-03-10', 16), { axes: { x: { format: '%m/%d', tickValues: picks } } }));
    expect(model.xTicks.map((t) => t.label)).toEqual(['03/12', '03/20']);
  });

  it('labels numeric years as whole, ungrouped numbers', () => {
    const model = build(line([2019, 2020, 2021, 2022].map((d) => ({ d, v: d })), {
      encoding: { x: { field: 'd' }, y: { field: 'v' } },
    }));
    expect(model.xTicks.map((t) => t.label)).toEqual(['2019', '2020', '2021', '2022']);
  });

  it('drops ticks an explicit format cannot tell apart instead of repeating labels', () => {
    const model = build(line([{ d: 1, v: 0 }, { d: 2, v: 3 }], {
      encoding: { x: { field: 'd' }, y: { field: 'v', format: ',.0f' } },
    }));
    expect(model.yTicks.map((t) => t.label)).toEqual(['0', '1', '2', '3']);
    expect(tickValues(model.yTicks)).toEqual([0, 1, 2, 3]);
  });

  it('reverses either axis with scale.reverse', () => {
    const model = build(line([{ d: 1, v: 0 }, { d: 9, v: 10 }], {
      encoding: { x: { field: 'd', scale: { reverse: true } }, y: { field: 'v', scale: { reverse: true } } },
    }));
    expect(model.x.pixel(1)!).toBeGreaterThan(model.x.pixel(9)!);
    expect(model.y.pixel(0)).toBeLessThan(model.y.pixel(10));
    expect(resolveXLabels(model).map((label) => label.text)).toEqual([...model.xTicks].reverse().map((tick) => tick.label));
  });

  it('reads a descending domain as a reversed axis', () => {
    const model = build(line([{ d: 1, v: 1 }, { d: 9, v: 3 }], {
      encoding: { x: { field: 'd' }, y: { field: 'v', scale: { domain: [4, 0] } } },
    }));
    expect(model.y.pixel(0)).toBeCloseTo(model.plot.y);
    expect(model.y.pixel(4)).toBeCloseTo(model.plot.y + model.plot.height);
    expect(tickValues(model.yTicks)).toEqual(expect.arrayContaining([0, 2, 4]));
  });

  it.each([
    [{ type: 'sqrt' }, [0, 25, 100], 0.5],
    [{ type: 'pow', exponent: 2 }, [0, 50, 100], 0.25],
    [{ type: 'symlog', constant: 1 }, [-99, 0, 99], 0.5],
  ] as const)('spaces values along a %o axis', (scale, [lo, mid, hi], share) => {
    const model = build(line([{ d: 1, v: lo }, { d: 2, v: mid }, { d: 3, v: hi }], {
      encoding: { x: { field: 'd' }, y: { field: 'v', scale: { ...scale, domain: [lo, hi] } } },
    }));
    expect((model.y.pixel(lo) - model.y.pixel(mid)) / model.plot.height).toBeCloseTo(share, 5);
  });

  it('puts ticks at requested dates and labels only the requested categories', () => {
    const dated = build(line(daily('2024-03-10', 16), { axes: { x: { format: '%m/%d', tickValues: ['2024-03-12', '2024-03-20', '2024-06-01'] } } }));
    expect(dated.xTicks.map((t) => t.label)).toEqual(['03/12', '03/20']);
    const bars = build({
      type: 'bar', data: ['a', 'b', 'c'].map((k, i) => ({ k, v: i + 1 })), encoding: { x: { field: 'k' }, y: { field: 'v' } }, axes: { x: { tickValues: ['c', 'a', 'z'] } },
    });
    expect(bars.xTicks.map((t) => t.label)).toEqual(['a', 'c']);
    expect(bars.x.categories).toEqual(['a', 'b', 'c']);
  });
});
