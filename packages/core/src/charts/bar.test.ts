// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Surface } from '../render/surface';
import { buildCartesianModel } from '../runtime/cartesian';
import { renderToContext } from '../runtime/headless';
import { validateSpec } from '../spec/validate';
import type { BarSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import { drawBar, layoutBars } from './bar';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const data = [
  { category: 'A', value: 10, segment: 'North' },
  { category: 'B', value: -4, segment: 'North' },
  { category: 'C', value: 15, segment: 'North' },
  { category: 'A', value: 7, segment: 'South' },
  { category: 'B', value: -8, segment: 'South' },
  { category: 'C', value: 5, segment: 'South' },
  { category: 'D', value: 0, segment: 'South' },
];

function spec(over: Partial<BarSpec> = {}): BarSpec {
  return {
    type: 'bar',
    data,
    encoding: {
      x: { field: 'category' },
      y: { field: 'value' },
      series: { field: 'segment' },
    },
    ...over,
  };
}

function fakeContext(): {
  ctx: CanvasRenderingContext2D;
  calls: () => number;
  methodCalls: (name: string) => number;
  alphas: () => number[];
} {
  const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length,
    methodCalls: stub.methodCalls,
    alphas: stub.alphas
  };
}

function makeSurface() {
  const { ctx, calls, methodCalls, alphas } = fakeContext();
  return {
    surface: {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 640,
      height: 400,
    } as unknown as Surface,
    calls,
    methodCalls,
    alphas,
  };
}

function modelFor(s: BarSpec) {
  return buildCartesianModel(s, resolveTheme('light'), { width: 640, height: 400 });
}

function renderReport(s: BarSpec, width = 240, height = 160) {
  const { ctx } = fakeContext();
  return renderToContext({ marks: ctx, width, height }, s);
}

interface BBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** A canvas stub that records the bounding box of each filled path. */
function capturingSurface(): { surface: Surface; rects: () => BBox[] } {
  const paths: { x: number; y: number }[][] = [];
  let cur: { x: number; y: number }[] = [];
  const rec = (x: number, y: number): void => {
    cur.push({ x, y });
  };
  const grad = { addColorStop() {} };
  const data: Record<PropertyKey, unknown> = {
    canvas: { width: 640, height: 400 },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (t: string) => ({ width: String(t).length * 6 }),
    setLineDash() {},
    globalAlpha: 1,
    beginPath: () => {
      cur = [];
    },
    moveTo: rec,
    lineTo: rec,
    quadraticCurveTo: (_cx: number, _cy: number, x: number, y: number) => rec(x, y),
    fill: () => {
      if (cur.length) paths.push(cur.slice());
    },
  };
  const ctx = new Proxy(data, {
    get(t, prop: PropertyKey) {
      if (prop in t) return t[prop];
      return () => undefined;
    },
    set(t, prop: PropertyKey, value: unknown) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  const surface = {
    marks: { ctx },
    overlay: document.createElement('div'),
    width: 640,
    height: 400,
  } as unknown as Surface;
  const rects = (): BBox[] =>
    paths.map((pts) => {
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    });
  return { surface, rects };
}

const singleData = [
  { category: 'A', value: 10 },
  { category: 'C', value: 15 },
];
function singleSpec(over: Partial<BarSpec> = {}): BarSpec {
  return {
    type: 'bar',
    data: singleData,
    encoding: { x: { field: 'category' }, y: { field: 'value' } },
    ...over,
  };
}

describe('drawBar', () => {
  it('accepts grouped, stacked, horizontal, and insight options', () => {
    expect(
      validateSpec(spec({ group: true, insights: true, orientation: 'horizontal' })).errors,
    ).toEqual([]);
    expect(validateSpec(spec({ stack: true })).errors).toEqual([]);
  });

  it('renders grouped positive and negative bars', () => {
    const { surface, methodCalls } = makeSurface();
    drawBar(surface, modelFor(spec({ cornerRadius: 3 })));
    expect(methodCalls('fill')).toBeGreaterThanOrEqual(6);
  });

  it('renders stacked bars with positive and negative stacks', () => {
    const { surface, methodCalls } = makeSurface();
    drawBar(surface, modelFor(spec({ stack: true })));
    expect(methodCalls('fill')).toBeGreaterThanOrEqual(6);
  });

  it('honors row-level emphasis alpha', () => {
    const { surface, alphas } = makeSurface();
    const model = modelFor(spec());
    model.emphasis = { dim: 0.4, match: (row) => row.segment === 'South' };
    drawBar(surface, model);
    expect(alphas()).toContain(0.4);
  });

  it('renders grouped bars in sketch mode', () => {
    const { surface, calls } = makeSurface();
    drawBar(surface, modelFor(spec({ sketch: true })));
    expect(calls()).toBeGreaterThan(0);
  });

  it('dims non-selected bars at draw time in sketch mode', () => {
    // Records globalAlpha at each fill/stroke — the value the RoughPen actually
    // draws with — so we verify the pen honors (not clobbers) the emphasis dim.
    // The set-recording `alphas()` helper can't: the chart sets 0.4 either way.
    const drawAlphas: number[] = [];
    const grad = { addColorStop() {} };
    const data: Record<PropertyKey, unknown> = {
      canvas: { width: 640, height: 400 },
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      measureText: (t: string) => ({ width: String(t).length * 6 }),
      setLineDash() {},
      globalAlpha: 1,
      fill() {
        drawAlphas.push(Number(data.globalAlpha));
      },
      stroke() {
        drawAlphas.push(Number(data.globalAlpha));
      },
    };
    const ctx = new Proxy(data, {
      get: (t, prop: PropertyKey) => (prop in t ? t[prop] : () => undefined),
      set: (t, prop: PropertyKey, value: unknown) => {
        t[prop] = value;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 640,
      height: 400,
    } as unknown as Surface;

    const model = modelFor(spec({ sketch: true }));
    model.emphasis = { dim: 0.4, match: (row) => row.segment === 'South' };
    drawBar(surface, model);

    // South stays full strength (≥ 0.85); North is dimmed to the emphasis floor.
    expect(drawAlphas.some((a) => a >= 0.8)).toBe(true);
    expect(drawAlphas.some((a) => a > 0 && a < 0.5)).toBe(true);
  });

  it('returns without drawing when the x scale is not a band scale', () => {
    const { surface, calls } = makeSurface();
    const model = modelFor(spec()) as ReturnType<typeof modelFor>;
    model.x.kind = 'linear';
    drawBar(surface, model);
    expect(calls()).toBe(0);
  });

  it('keeps vertical bars on the classic axes', () => {
    const model = modelFor(spec());
    expect(model.orientation).toBe('vertical');
    expect(model.project(100, 200)).toEqual({ x: 100, y: 200 });
  });

  it('lays horizontal bars out along swapped axes', () => {
    const model = modelFor(spec({ orientation: 'horizontal' }));
    const { x, y, width, height } = model.plot;
    expect(model.orientation).toBe('horizontal');
    // project swaps the (category, value) pixel pair.
    expect(model.project(100, 200)).toEqual({ x: 200, y: 100 });
    // Value axis runs horizontally: larger value → larger screen-x, within plot.
    expect(model.y.pixel(15)).toBeGreaterThan(model.y.pixel(-8));
    expect(model.y.pixel(15)).toBeLessThanOrEqual(x + width + 1);
    expect(model.y.pixel(-8)).toBeGreaterThanOrEqual(x - 1);
    // Baseline (value 0) is a horizontal pixel inside the plot width.
    expect(model.y.baseline).toBeGreaterThanOrEqual(x - 1);
    expect(model.y.baseline).toBeLessThanOrEqual(x + width + 1);
    // Category axis runs vertically: band centers sit within the plot height.
    const cat = model.x.pixel('A');
    expect(cat).not.toBeNull();
    expect(cat as number).toBeGreaterThanOrEqual(y);
    expect(cat as number).toBeLessThanOrEqual(y + height);
  });

  it('renders horizontal grouped and stacked bars', () => {
    const grouped = makeSurface();
    drawBar(grouped.surface, modelFor(spec({ orientation: 'horizontal', cornerRadius: 3 })));
    expect(grouped.methodCalls('fill')).toBeGreaterThanOrEqual(6);
    const stacked = makeSurface();
    drawBar(stacked.surface, modelFor(spec({ orientation: 'horizontal', stack: true })));
    expect(stacked.methodCalls('fill')).toBeGreaterThanOrEqual(6);
  });

  it('grows horizontal bars along x from a shared left baseline', () => {
    const { surface, rects } = capturingSurface();
    drawBar(surface, modelFor(singleSpec({ orientation: 'horizontal' })));
    const r = rects();
    expect(r.length).toBe(2);
    // The value-15 bar is wider (greater x-extent) than the value-10 bar.
    const widths = r.map((b) => b.x1 - b.x0).sort((a, b) => a - b);
    expect(widths[1]).toBeGreaterThan(widths[0]);
    // Both bars start at the same left baseline.
    expect(Math.abs(r[0].x0 - r[1].x0)).toBeLessThan(1.5);
  });

  it('grows vertical bars along y from a shared bottom baseline', () => {
    const { surface, rects } = capturingSurface();
    drawBar(surface, modelFor(singleSpec()));
    const r = rects();
    expect(r.length).toBe(2);
    // The value-15 bar is taller (greater y-extent) than the value-10 bar.
    const heights = r.map((b) => b.y1 - b.y0).sort((a, b) => a - b);
    expect(heights[1]).toBeGreaterThan(heights[0]);
    // Both bars share the same bottom baseline.
    expect(Math.abs(r[0].y1 - r[1].y1)).toBeLessThan(1.5);
  });

  it('grows bars out of the value baseline as entranceProgress climbs', () => {
    const full = capturingSurface();
    drawBar(full.surface, modelFor(singleSpec()));
    const fullRects = full.rects();

    const half = capturingSurface();
    const halfModel = modelFor(singleSpec());
    halfModel.entranceProgress = 0.5;
    drawBar(half.surface, halfModel);
    const halfRects = half.rects();

    expect(halfRects.length).toBe(fullRects.length);
    for (let i = 0; i < fullRects.length; i++) {
      const fullH = fullRects[i].y1 - fullRects[i].y0;
      const halfH = halfRects[i].y1 - halfRects[i].y0;
      // Half progress → roughly half height, anchored at the same bottom baseline.
      expect(halfH).toBeCloseTo(fullH / 2, 0);
      expect(halfRects[i].y1).toBeCloseTo(fullRects[i].y1, 0);
    }
  });

  it('draws no bar marks at entranceProgress 0', () => {
    const { surface, methodCalls } = makeSurface();
    const model = modelFor(singleSpec());
    model.entranceProgress = 0;
    drawBar(surface, model);
    expect(methodCalls('fill')).toBe(0);
  });

  it('grows categories as a staggered wave and lands exactly on the static layout', () => {
    const wave = { type: 'bar' as const, data: ['A', 'B', 'C', 'D'].map((category, i) => ({ category, value: 10 + i })), encoding: { x: { field: 'category' }, y: { field: 'value' } } };
    const heights = (progress?: number) => {
      const model = modelFor(wave);
      if (progress != null) {
        model.entranceProgress = progress;
        model.entranceStagger = 0.4;
      }
      return new Map(layoutBars(model)!.marks.map((mark) => [mark.category, Math.abs(mark.end - mark.base)]));
    };
    const full = heights();
    const mid = heights(0.4);
    const share = (category: string) => (mid.get(category) ?? 0) / full.get(category)!;
    // Earlier categories are further along than later ones; the last hasn't started.
    expect(share('A')).toBeGreaterThan(share('B'));
    expect(share('B')).toBeGreaterThan(share('C'));
    expect(mid.has('D')).toBe(false);
    expect(heights(1)).toEqual(full);
  });

  it('exposes keyed marks with stack identity for morphs', () => {
    const geometry = layoutBars(modelFor(spec({ stack: true })))!;
    const north = geometry.marks.find((mark) => mark.key === 'North\u0001A')!;
    const south = geometry.marks.find((mark) => mark.key === 'South\u0001A')!;
    expect(north.stack).toBe('pos:A');
    expect(south.level).toBe((north.level ?? 0) + 1);
    // Only the outermost segment of a stack is rounded.
    expect(north.rounded).toBe(false);
    expect(south.rounded).toBe(true);
  });

  it('fits hostile category labels and reports the lost detail without hiding marks', () => {
    const crowded = Array.from({ length: 44 }, (_, i) => ({
      category: `Enterprise Customer Success Operations — Western Region Division ${i}`,
      value: i + 1,
    }));
    const report = renderReport({
      type: 'bar',
      data: crowded,
      encoding: { x: { field: 'category' }, y: { field: 'value' } },
      title: 'crowded bars',
    });
    const codes = report.diagnostics.filter((d) => d.severity === 'warning').map((d) => d.code);
    expect(codes).not.toContain('label-collision');
    expect(codes).not.toContain('text-occluded');
    expect(codes).toContain('text-clipped');
    expect(codes).toContain('axis-label-overlap');
    expect(report.evidence?.marks.drawn).toBe(44);
  });

  it('leaves the shared axis model and explicit rotation unchanged while drawing marks', () => {
    const model = modelFor(spec({ axes: { x: { labelAngle: 45 } } }));
    const ticks = model.xTicks.slice();
    drawBar(makeSurface().surface, model);
    expect(model.frame.xLabelAngle).toBe(45);
    expect(model.xTicks).toEqual(ticks);
  });

  it('keeps ordinary category identification at tile sizes', () => {
    const report = renderReport({
      type: 'bar',
      data: ['North', 'South', 'West', 'East', 'Central', 'International'].map((region, i) => ({
        region,
        sales: [120, 95, 140, 160, 83, 112][i],
      })),
      encoding: { x: { field: 'region' }, y: { field: 'sales' } },
    });
    expect(report.evidence?.marks.drawn).toBe(6);
    expect(
      report.diagnostics.filter((item) => item.code === 'labels-suppressed' && item.axis === 'x'),
    ).toEqual([]);
    expect(report.diagnostics.some((item) => item.code === 'axis-label-overlap')).toBe(false);
  });
});
