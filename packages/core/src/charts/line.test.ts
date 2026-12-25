// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Surface } from '../render/surface';
import { buildCartesianModel, type CartesianChartSpec } from '../runtime/cartesian';
import { validateSpec } from '../spec/validate';
import type { CurveType, LineSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import { drawLine, layoutLine } from './line';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const rows = [
  { month: '2024-01', value: 10, region: 'North' },
  { month: '2024-02', value: 18, region: 'North' },
  { month: '2024-03', value: null, region: 'North' },
  { month: '2024-04', value: 24, region: 'North' },
  { month: '2024-01', value: 6, region: 'South' },
  { month: '2024-02', value: 12, region: 'South' },
  { month: '2024-03', value: 16, region: 'South' },
  { month: '2024-04', value: 14, region: 'South' },
];

function spec(over: Partial<LineSpec> = {}): LineSpec {
  return {
    type: 'line',
    data: rows,
    encoding: {
      x: { field: 'month', type: 'temporal' },
      y: { field: 'value', title: 'Revenue' },
      series: { field: 'region' },
    },
    ...over,
  };
}

type ArcCall = { x: number; y: number; alpha: number };

function fakeContext(): {
  ctx: CanvasRenderingContext2D;
  calls: () => number;
  methodCalls: (name: string) => number;
  alphas: () => number[];
  methodAlphas: (name: string) => number[];
  arcs: () => ArcCall[];
} {
  const alphaByMethod = new Map<string, number[]>();
  const arcCalls: ArcCall[] = [];
  const stub = createCanvasStub({
    width: 640,
    height: 400,
    measure: (text) => String(text).length * 6,
    onCall(name, args, state) {
      if (name === 'stroke' || name === 'fill') {
        alphaByMethod.set(name, [...(alphaByMethod.get(name) ?? []), Number(state.globalAlpha)]);
      }
      if (name === 'arc') {
        arcCalls.push({ x: Number(args[0]), y: Number(args[1]), alpha: Number(state.globalAlpha) });
      }
    },
  });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length,
    methodCalls: stub.methodCalls,
    alphas: stub.alphas,
    methodAlphas: (name) => alphaByMethod.get(name) ?? [],
    arcs: () => arcCalls,
  };
}

function makeSurface() {
  const { ctx, calls, methodCalls, alphas, methodAlphas, arcs } = fakeContext();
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
    methodAlphas,
    arcs,
  };
}

function modelFor(s: LineSpec) {
  return buildCartesianModel(s, resolveTheme('light'), { width: 640, height: 400 });
}

describe('drawLine', () => {
  it('accepts a rich line spec with trendline and insights options', () => {
    expect(
      validateSpec(spec({ trendline: true, insights: true }) as CartesianChartSpec).errors,
    ).toEqual([]);
  });

  it('renders a multi-series line with gaps', () => {
    const { surface, calls, methodCalls } = makeSurface();
    drawLine(surface, modelFor(spec()));
    expect(calls()).toBeGreaterThan(0);
    expect(methodCalls('stroke')).toBeGreaterThanOrEqual(2);
  });

  it.each<CurveType>(['linear', 'monotone', 'step', 'stepBefore', 'stepAfter', 'catmullRom'])(
    'renders %s curves',
    (curve) => {
      const { surface, calls } = makeSurface();
      drawLine(surface, modelFor(spec({ curve })));
      expect(calls()).toBeGreaterThan(0);
    },
  );

  it('renders area fill and point markers', () => {
    const { surface, methodCalls } = makeSurface();
    drawLine(surface, modelFor(spec({ area: true, points: true })));
    expect(methodCalls('fill')).toBeGreaterThan(0);
    expect(methodCalls('arc')).toBeGreaterThan(0);
  });

  it('renders a single-point series as a point marker even without points:true', () => {
    const { surface, methodCalls } = makeSurface();
    drawLine(
      surface,
      modelFor({
        ...spec({ data: [{ month: '2024-01', value: 5 }] }),
        encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'value' } },
      }),
    );
    expect(methodCalls('arc')).toBeGreaterThan(0);
  });

  it.each([undefined, { seed: 7 }])(
    'shows isolated valid observations without drawing invented connections (%s)',
    (sketch) => {
      const { surface, methodCalls } = makeSurface();
      drawLine(
        surface,
        modelFor(
          spec({
            data: [
              { month: 'A', value: -1 },
              { month: 'B', value: 10 },
              { month: 'C', value: -2 },
            ],
            encoding: { x: { field: 'month' }, y: { field: 'value', scale: { type: 'log' } } },
            sketch,
          }),
        ),
      );
      expect(methodCalls(sketch ? 'quadraticCurveTo' : 'arc')).toBeGreaterThan(0);
      expect(methodCalls('fill')).toBe(1);
    },
  );

  it('honors explicitly disabled markers for isolated observations', () => {
    const { surface, methodCalls } = makeSurface();
    drawLine(
      surface,
      modelFor(
        spec({
          data: [
            { month: 'A', value: 5 },
            { month: 'B', value: null },
            { month: 'C', value: 10 },
          ],
          points: false,
          encoding: { x: { field: 'month' }, y: { field: 'value' } },
        }),
      ),
    );
    expect(methodCalls('arc')).toBe(0);
  });

  it('honors series emphasis by dimming non-matching series', () => {
    const { surface, alphas } = makeSurface();
    const model = modelFor(spec());
    model.emphasis = { dim: 0.25, match: (row) => row.region === 'North' };
    drawLine(surface, model);
    expect(alphas()).toContain(0.25);
  });

  it('dims a partially emphasized single-series stroke and overlays matching points', () => {
    const { surface, methodAlphas, arcs } = makeSurface();
    const s = spec({
      data: [
        { month: '2024-01', value: 10 },
        { month: '2024-02', value: 18 },
        { month: '2024-03', value: 12 },
      ],
      encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'value' } },
      points: false,
    });
    const model = modelFor(s);
    const selectedX = model.x.pixel('2024-02');
    model.emphasis = { dim: 0.25, match: (row) => row.month === '2024-02' };

    drawLine(surface, model);

    expect(methodAlphas('stroke')).toContain(0.25);
    expect(
      arcs().some((arc) => arc.alpha === 1 && Math.abs(arc.x - (selectedX ?? NaN)) < 0.001),
    ).toBe(true);
  });

  it('keeps a selected stretch of the line at full strength instead of dotting it', () => {
    const { surface, methodAlphas, arcs } = makeSurface();
    const months = ['2024-01', '2024-02', '2024-03', '2024-04', '2024-05', '2024-06'];
    const model = modelFor(
      spec({
        data: months.map((month, i) => ({ month, value: 10 + i })),
        encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'value' } },
        points: false,
      }),
    );
    model.emphasis = { dim: 0.25, match: (row) => row.month !== '2024-05' && String(row.month) >= '2024-02' };
    const [series] = layoutLine(model).series;
    const x = (month: string) => model.x.pixel(month)!;
    expect(series.spans).toEqual([[x('2024-02'), x('2024-04')]]);
    expect(series.matchPoints.map((p) => p.x)).toEqual([x('2024-06')]);

    drawLine(surface, model);

    expect(methodAlphas('stroke').filter((alpha) => alpha < 1)).toEqual([0.25]);
    expect(methodAlphas('stroke')).toContain(1);
    expect(arcs()).toHaveLength(1);
  });

  it('uses full alpha without emphasis and dim alpha when no rows match', () => {
    const noEmphasis = makeSurface();
    drawLine(
      noEmphasis.surface,
      modelFor(
        spec({
          data: rows.slice(0, 3),
          encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'value' } },
        }),
      ),
    );
    expect(noEmphasis.methodAlphas('stroke')).toContain(1);

    const none = makeSurface();
    const model = modelFor(
      spec({
        data: rows.slice(0, 3),
        encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'value' } },
      }),
    );
    model.emphasis = { dim: 0.25, match: () => false };
    drawLine(none.surface, model);
    expect(none.methodAlphas('stroke')).toContain(0.25);
  });

  it('uses the sketch rendering branch for filled lines and markers', () => {
    const { surface, calls } = makeSurface();
    drawLine(surface, modelFor(spec({ area: true, points: true, sketch: { seed: 7 } })));
    expect(calls()).toBeGreaterThan(0);
  });
});
