// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Surface } from '../render/surface';
import { buildCartesianModel } from '../runtime/cartesian';
import { buildRenderReport } from '../runtime/report';
import { validateSpec } from '../spec/validate';
import type { ScatterSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import { drawScatter, layoutScatter } from './scatter';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const data = Array.from({ length: 24 }, (_, i) => ({
  x: i + 1,
  y: i % 5 === 0 ? i * 1.4 : i * 2 + 3,
  size: i % 3 === 0 ? 50 : i + 5,
  group: i % 2 === 0 ? 'A' : 'B',
}));

function spec(over: Partial<ScatterSpec> = {}): ScatterSpec {
  return {
    type: 'scatter',
    data,
    encoding: {
      x: { field: 'x', type: 'quantitative' },
      y: { field: 'y' },
      size: { field: 'size' },
      color: { field: 'group' },
    },
    ...over,
  };
}

function fakeContext(): {
  ctx: CanvasRenderingContext2D;
  calls: () => number;
  methodCalls: (name: string) => number;
  alphas: () => number[];
  arcs: () => Array<{ x: number; y: number; r: number }>;
  fills: () => unknown[];
} {
  const arcs: Array<{ x: number; y: number; r: number }> = [];
  const fills: unknown[] = [];
  const stub = createCanvasStub({
    width: 640,
    height: 400,
    measure: (text) => String(text).length * 6,
    onCall(name, args, state) {
      if (name === 'arc') arcs.push({ x: Number(args[0]), y: Number(args[1]), r: Number(args[2]) });
      if (name === 'fill') fills.push(state.fillStyle);
      // Dense clouds draw their (tiny) dots as squares.
      if (name === 'fillRect') {
        const r = Number(args[2]) / 2;
        arcs.push({ x: Number(args[0]) + r, y: Number(args[1]) + r, r });
        fills.push(state.fillStyle);
      }
    },
  });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length,
    methodCalls: stub.methodCalls,
    alphas: stub.alphas,
    arcs: () => arcs,
    fills: () => fills,
  };
}

function makeSurface() {
  const { ctx, calls, methodCalls, alphas, arcs, fills } = fakeContext();
  return {
    surface: { marks: { ctx }, overlay: document.createElement('div'), width: 640, height: 400 } as unknown as Surface,
    calls,
    methodCalls,
    alphas,
    arcs,
    fills,
  };
}

function modelFor(s: ScatterSpec, size = { width: 640, height: 400 }) {
  return buildCartesianModel(s, resolveTheme('light'), size);
}

function denseData(count = 6000) {
  return Array.from({ length: count }, (_, i) => ({
    x: i % 100,
    y: Math.floor(i / 100) % 60,
    group: i % 2 === 0 ? 'A' : 'B',
    size: (i % 10) + 1,
  }));
}

describe('drawScatter', () => {
  it('pops points in as a left-to-right wave during a staggered entrance', () => {
    const model = modelFor(spec());
    const full = layoutScatter(model).points;
    model.entranceProgress = 0.35;
    model.entranceStagger = 0.4;
    const mid = layoutScatter(model).points;
    const scale = mid.map((p, i) => p.r / full[i].r);
    const leftmost = mid.reduce((best, p, i) => (p.x < mid[best].x ? i : best), 0);
    const rightmost = mid.reduce((best, p, i) => (p.x > mid[best].x ? i : best), 0);
    expect(scale[leftmost]).toBeGreaterThan(scale[rightmost]);
    expect(scale[rightmost]).toBe(0);
    model.entranceProgress = 1;
    expect(layoutScatter(model).points.map((p) => p.r)).toEqual(full.map((p) => p.r));
  });

  it('accepts size, color and trendline channels', () => {
    expect(validateSpec(spec({ trendline: true })).errors).toEqual([]);
  });

  it('renders many sized and colored points', () => {
    const { surface, methodCalls } = makeSurface();
    drawScatter(surface, modelFor(spec()));
    expect(methodCalls('arc')).toBe(data.length);
    expect(methodCalls('fill')).toBe(data.length);
  });

  it('keeps every bubble fully inside the plot rect (extremes are not clipped)', () => {
    // Big bubbles sit at all four data corners; the scale range must reserve room
    // for the radius so a mark at a domain extreme renders in full, not clipped.
    const edgy = [
      { x: 0, y: 0, size: 100, group: 'A' },
      { x: 100, y: 100, size: 100, group: 'B' },
      { x: 0, y: 100, size: 100, group: 'A' },
      { x: 100, y: 0, size: 100, group: 'B' },
      { x: 50, y: 50, size: 1, group: 'A' },
    ];
    const model = modelFor(spec({ data: edgy }));
    const { surface, arcs } = makeSurface();
    drawScatter(surface, model);
    const { plot } = model;
    const EPS = 0.5;
    const drawn = arcs();
    expect(drawn.length).toBe(edgy.length);
    for (const p of drawn) {
      expect(p.x - p.r).toBeGreaterThanOrEqual(plot.x - EPS);
      expect(p.x + p.r).toBeLessThanOrEqual(plot.x + plot.width + EPS);
      expect(p.y - p.r).toBeGreaterThanOrEqual(plot.y - EPS);
      expect(p.y + p.r).toBeLessThanOrEqual(plot.y + plot.height + EPS);
    }
    // A corner bubble must actually approach an edge (proves points still reach the
    // extremes — the inset didn't just shrink the plot arbitrarily).
    const maxR = Math.max(...drawn.map((p) => p.r));
    expect(Math.min(...drawn.map((p) => p.x - p.r))).toBeLessThan(plot.x + maxR + 2);
  });

  it('skips invalid point positions but keeps valid rows', () => {
    const { surface, methodCalls } = makeSurface();
    drawScatter(surface, modelFor(spec({ data: [...data, { x: Number.NaN, y: 9, size: 10, group: 'A' }, { x: 25, y: '', size: 3, group: 'B' }] })));
    expect(methodCalls('arc')).toBe(data.length);
  });

  it('uses a midpoint radius when size values have no extent', () => {
    const { surface, methodCalls } = makeSurface();
    drawScatter(surface, modelFor(spec({ data: data.slice(0, 3).map((d) => ({ ...d, size: 5 })) })));
    expect(methodCalls('arc')).toBe(3);
  });

  it('honors row-level emphasis alpha', () => {
    const { surface, alphas } = makeSurface();
    const model = modelFor(spec());
    model.emphasis = { dim: 0.3, match: (row) => row.group === 'A' };
    drawScatter(surface, model);
    expect(alphas()).toContain(0.21);
    expect(alphas()).toContain(0.3);
  });

  it('renders points in sketch mode', () => {
    const { surface, calls } = makeSurface();
    drawScatter(surface, modelFor(spec({ sketch: { seed: 12 } })));
    expect(calls()).toBeGreaterThan(0);
  });

  it('quantizes dense unsized scatters while preserving extents and distinct colors', () => {
    const dense = denseData(12000);
    const s = spec({
      data: dense,
      encoding: {
        x: { field: 'x', type: 'quantitative' },
        y: { field: 'y' },
        color: { field: 'group' },
      },
    });
    const model = modelFor(s, { width: 220, height: 180 });
    const { surface, arcs, fills } = makeSurface();
    drawScatter(surface, model);

    expect(model.markStats?.original).toBe(dense.length);
    expect(model.markStats?.drawn).toBeLessThan(dense.length);
    const xs = dense.map((d) => model.x.pixel(d.x)!);
    const ys = dense.map((d) => model.y.pixel(d.y));
    const drawn = arcs();
    expect(drawn).toHaveLength(model.markStats!.drawn);
    expect(Math.min(...drawn.map((p) => p.x))).toBeCloseTo(Math.min(...xs), 6);
    expect(Math.max(...drawn.map((p) => p.x))).toBeCloseTo(Math.max(...xs), 6);
    expect(Math.min(...drawn.map((p) => p.y))).toBeCloseTo(Math.min(...ys), 6);
    expect(Math.max(...drawn.map((p) => p.y))).toBeCloseTo(Math.max(...ys), 6);
    expect(new Set(fills()).size).toBe(2);

    const report = buildRenderReport({ type: 'scatter', spec: s, data: dense, tokens: resolveTheme('light'), size: { width: 220, height: 180 }, model });
    const diagnostic = report.diagnostics.find((d) => d.code === 'scatter-quantized');
    expect(report.markCount).toBe(dense.length);
    expect(diagnostic?.severity).toBe('info');
    expect(diagnostic?.details).toEqual(model.markStats);
  });

  it('does not quantize inputs below the density threshold', () => {
    const rows = denseData(1200);
    const s = spec({
      data: rows,
      encoding: {
        x: { field: 'x', type: 'quantitative' },
        y: { field: 'y' },
        color: { field: 'group' },
      },
    });
    const model = modelFor(s, { width: 220, height: 180 });
    const { surface, arcs } = makeSurface();
    drawScatter(surface, model);
    expect(model.markStats).toEqual({ drawn: rows.length, original: rows.length });
    expect(arcs()).toHaveLength(rows.length);
  });

  it('shrinks and thins points as a cloud fills the plot, keeping sparse ones full size', () => {
    const cloud = (count: number) => {
      const encoding = { x: { field: 'x', type: 'quantitative' as const }, y: { field: 'y' } };
      return layoutScatter(modelFor(spec({ data: denseData(count), encoding })));
    };
    const sparse = cloud(500);
    const dense = cloud(20000);
    expect(sparse.points[0].r).toBe(3.75);
    expect(dense.points[0].r).toBeLessThan(sparse.points[0].r);
    expect(dense.fillOpacity).toBeLessThan(sparse.fillOpacity);
    expect([sparse.ringed, dense.ringed]).toEqual([true, false]);
    // A lone outlier in a dense cloud must stay visible.
    expect(dense.fillOpacity).toBeGreaterThanOrEqual(0.5);
  });

  it('does not quantize scatters with a size channel', () => {
    const rows = denseData();
    const model = modelFor(spec({ data: rows }), { width: 220, height: 180 });
    const { surface, methodCalls } = makeSurface();
    drawScatter(surface, model);
    expect(model.markStats).toEqual({ drawn: rows.length, original: rows.length });
    expect(methodCalls('arc')).toBe(rows.length);
  });
});
