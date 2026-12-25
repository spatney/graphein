// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { validateSpec } from '../spec/validate';
import { lintSpec } from '../spec/lint';
import type { ChartSpec, HistogramSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { buildHistogramModel } from '../runtime/histogram';
import { renderToContext } from '../runtime/headless';
import { matchesValue } from '../interaction/predicate';
import { morphFrameOf } from './morphFrame';
import { drawHistogram } from './histogram';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const rows = (values: number[]) => values.map((v) => ({ v }));

const histSpec = (over: Partial<HistogramSpec> = {}): HistogramSpec => ({
  type: 'histogram',
  data: rows([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]),
  encoding: { x: { field: 'v' } },
  ...over,
});

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

// --- Validation -----------------------------------------------------------

describe('validateSpec — histogram', () => {
  it('accepts a basic histogram', () => {
    expect(validateSpec(histSpec()).errors).toEqual([]);
  });

  it('requires encoding.x', () => {
    const spec = { ...histSpec(), encoding: {} } as unknown as ChartSpec;
    expect(errPaths(spec)).toContain('encoding.x');
  });

  it('rejects a non-positive bin.maxbins', () => {
    expect(errPaths(histSpec({ bin: { maxbins: 0 } }))).toContain('bin.maxbins');
  });

  it('rejects a maxbins no chart could draw', () => {
    expect(errPaths(histSpec({ bin: { maxbins: 5e9 } }))).toEqual(['bin.maxbins']);
    expect(errPaths(histSpec({ bin: { maxbins: 2000 } }))).toEqual([]);
  });

  it('rejects a non-positive bin.step', () => {
    expect(errPaths(histSpec({ bin: { step: -2 } }))).toContain('bin.step');
  });

  it('rejects a reversed bin.extent', () => {
    expect(errPaths(histSpec({ bin: { extent: [10, 0] } }))).toContain('bin.extent');
  });

  it('rejects a non-boolean density', () => {
    const spec = histSpec({ density: 'yes' as never });
    expect(errPaths(spec)).toContain('density');
  });
});

// --- Lint -----------------------------------------------------------------

describe('lintSpec — histogram field type', () => {
  it('warns when the binned field is not quantitative', () => {
    const spec = histSpec({
      data: [{ v: 'a' }, { v: 'b' }, { v: 'a' }],
      encoding: { x: { field: 'v' } },
    });
    expect(lintSpec(spec).some((f) => f.rule === 'histogram-nonnumeric-field')).toBe(true);
  });

  it('does not warn for a numeric field', () => {
    expect(lintSpec(histSpec()).some((f) => f.rule === 'histogram-nonnumeric-field')).toBe(false);
  });
});

// --- Model geometry -------------------------------------------------------

const build = (spec: HistogramSpec, w = 600, h = 400) =>
  buildHistogramModel(spec, resolveTheme('light'), { width: w, height: h });

describe('buildHistogramModel', () => {
  it('tallies observations into evenly sized bins', () => {
    const m = build(histSpec({ bin: { step: 2, nice: false } }));
    expect(m.bins).toHaveLength(5);
    expect(m.bins.map((b) => b.count)).toEqual([2, 2, 2, 2, 2]);
    expect(m.bins[0].start).toBe(0);
    expect(m.bins[0].end).toBe(2);
    expect(m.bins[4].end).toBe(10);
  });

  it('includes the maximum value in the last bin (right-closed edge)', () => {
    const m = build(histSpec({ data: rows([0, 5, 10]), bin: { step: 5, nice: false } }));
    expect(m.bins).toHaveLength(2);
    expect(m.bins[0].count).toBe(1); // just 0
    expect(m.bins[1].count).toBe(2); // 5 and the edge value 10
  });

  it('honors an explicit step over the auto bin count', () => {
    const auto = build(histSpec());
    const stepped = build(histSpec({ bin: { step: 2, nice: false } }));
    expect(stepped.bins).toHaveLength(5);
    expect(stepped.bins.length).not.toBe(auto.bins.length);
  });

  it('normalizes to a density whose area sums to 1', () => {
    const m = build(histSpec({ bin: { step: 2, nice: false }, density: true }));
    const area = m.bins.reduce((s, b) => s + b.value * (b.end - b.start), 0);
    expect(area).toBeCloseTo(1);
  });

  it('draws at most 2,000 bins, whatever the step asks for', () => {
    const m = build(histSpec({ bin: { step: 1e-9 } }));
    expect(m.bins.length).toBeLessThanOrEqual(2000);
    expect(m.bins.reduce((n, bin) => n + bin.count, 0)).toBe(10);
  });

  it('keeps every x tick inside the bins', () => {
    const m = build(histSpec({ data: rows([3, 21, 47]), bin: { extent: [3, 47], nice: false } }));
    expect(m.base.xTicks.length).toBeGreaterThan(1);
    for (const tick of m.base.xTicks) {
      expect(tick.pos).toBeGreaterThanOrEqual(m.plot.x - 1e-6);
      expect(tick.pos).toBeLessThanOrEqual(m.plot.x + m.plot.width + 1e-6);
    }
  });

  it('honors explicit y ticks, the palette, and whole-number counts', () => {
    expect(build(histSpec({ axes: { y: { tickValues: [0, 2, 6] } } })).base.yTicks.map((t) => t.value)).toEqual([0, 2, 6]);
    expect(build(histSpec({ palette: ['#123456'] })).series[0].color).toBe('rgb(18, 52, 86)');
    expect(build(histSpec({ data: rows([1, 5]) })).base.yTicks.map((t) => t.label)).toEqual(['0', '1']);
  });

  it('maps the domain edges to the plot edges with a y=0 baseline', () => {
    const m = build(histSpec({ bin: { step: 2, nice: false } }));
    expect(m.xPixel(0)).toBeCloseTo(m.plot.x);
    expect(m.xPixel(10)).toBeCloseTo(m.plot.x + m.plot.width);
    expect(m.yBaseline).toBeCloseTo(m.plot.y + m.plot.height);
    expect(m.yPixel(2)).toBeLessThan(m.yBaseline); // a non-empty bar rises above 0
  });
});

// --- Series -----------------------------------------------------------------

describe('buildHistogramModel — series', () => {
  const grouped = (over: Partial<HistogramSpec> = {}) => histSpec({
    data: [[0, 'a'], [1, 'a'], [2, 'a'], [3, 'a'], [1, 'b'], [3, 'b']].map(([v, g]) => ({ v, g })),
    encoding: { x: { field: 'v' }, series: { field: 'g' } },
    bin: { step: 2, extent: [0, 4] },
    ...over,
  });
  const spans = (spec: HistogramSpec) => build(spec).series.map((s) => s.base.map((from, i) => [from, s.top[i]]));

  it('overlays series over shared bins by default, and stacks them on request', () => {
    expect(spans(grouped())).toEqual([[[0, 2], [0, 2]], [[0, 1], [0, 1]]]);
    expect(build(grouped()).overlaid).toBe(true);
    expect(spans(grouped({ stack: true }))).toEqual([[[0, 2], [0, 2]], [[2, 3], [2, 3]]]);
    expect(build(grouped({ stack: true })).bins.map((bin) => bin.value)).toEqual([3, 3]);
  });

  it('normalizes overlaid series one by one and a stack as a whole', () => {
    // Bins are 2 wide, so a density of 0.25 in each of two bins is an area of 1.
    expect(spans(grouped({ density: true }))).toEqual([[[0, 0.25], [0, 0.25]], [[0, 0.25], [0, 0.25]]]);
    expect(build(grouped({ density: true, stack: true })).bins.map((bin) => bin.value)).toEqual([0.25, 0.25]);
  });

  it('accumulates counts, or shares ending at 100%', () => {
    expect(spans(grouped({ cumulative: true }))).toEqual([[[0, 2], [0, 4]], [[0, 1], [0, 2]]]);
    const share = build(grouped({ cumulative: true, density: true }));
    expect(share.series.map((s) => s.top)).toEqual([[0.5, 1], [0.5, 1]]);
    expect(share.base.yTicks[share.base.yTicks.length - 1].label).toBe('100%');
  });

  it('keeps a series color when another is filtered away', () => {
    const all = grouped();
    const onlyB = { ...all, data: all.data!.filter((row) => row.g === 'b') };
    const tokens = resolveTheme('light');
    const size = { width: 600, height: 400 };
    const before = buildHistogramModel(all, tokens, size).series[1].color;
    expect(buildHistogramModel(onlyB, tokens, size, { sourceData: all.data }).series[0].color).toBe(before);
  });
});

// --- End-to-end draw smoke ------------------------------------------------

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number } {
  const stub = createCanvasStub({ width: 600, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length
  };
}

describe('drawHistogram — smoke', () => {
  it('renders without throwing and emits an axis title', () => {
    const { ctx, calls } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 600,
      height: 400,
    } as unknown as Surface;

    drawHistogram(surface, histSpec({ bin: { step: 2, nice: false } }), resolveTheme('light'), {
      width: 600,
      height: 400,
    });

    expect(calls()).toBeGreaterThan(0);
    expect(surface.overlay.textContent ?? '').toContain('Count'); // default y-axis title
  });

  const drawn = (spec: HistogramSpec, context?: Parameters<typeof drawHistogram>[4]) => {
    const surface = { marks: { ctx: fakeContext().ctx }, overlay: document.createElement('div'), width: 600, height: 400 } as unknown as Surface;
    const model = drawHistogram(surface, spec, resolveTheme('light'), { width: 600, height: 400 }, context)!;
    return { surface, model };
  };

  it('selects exactly the rows a bin counts, with tooltips off too', () => {
    const spec = histSpec({ bin: { step: 3 }, tooltip: false });
    const { model } = drawn(spec);
    const geometry = build(spec);
    const picks = geometry.bins.map((bin) => model.pick!(geometry.xPixel(bin.mid), geometry.yBaseline - 1)!);
    const counted = picks.map((pick) => spec.data!.filter((row) => matchesValue(row, pick)).length);
    expect(counted).toEqual(geometry.bins.map((bin) => bin.count));
    expect(counted.reduce((a, b) => a + b, 0)).toBe(spec.data!.length);
  });

  it('fills the highlighted share of each bin and dims the rest', () => {
    const spec = histSpec({ data: [[0, 'x'], [1, 'y'], [2, 'y'], [3, 'y']].map(([v, g]) => ({ v, g })), bin: { step: 2, extent: [0, 4] } });
    const { surface } = drawn(spec, { emphasis: { match: (row) => row.g === 'x', dim: 0.2 } });
    const bars = morphFrameOf<{ key: string; alpha: number; rect: { height: number } }[]>(surface, 'histogram')!;
    expect(bars.map((bar) => bar.alpha)).toEqual([0.2, 1, 0.2]);
    expect(bars[1].rect.height).toBeCloseTo(bars[0].rect.height / 2);
  });

  it('discloses widened bins in the report', () => {
    const report = renderToContext({ marks: fakeContext().ctx, width: 600, height: 400 }, histSpec({ bin: { step: 1e-6 } }));
    expect(report.diagnostics).toContainEqual(expect.objectContaining({
      code: 'bins-widened', severity: 'info', details: expect.objectContaining({ requested: 9e6 }),
    }));
    expect(report.ok).toBe(true);
  });

  it('returns interval selections for bins', () => {
    const { ctx } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 640,
      height: 400,
    } as unknown as Surface;
    const model = drawHistogram(surface, histSpec(), resolveTheme('light'), { width: 640, height: 400 })!;
    const pick = model.pick?.(model.region.x + model.region.width / 2, model.region.y + model.region.height / 2);
    expect(pick).toMatchObject({ kind: 'range', field: 'v' });
  });
});
