// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import type { Surface } from '../render/surface';
import { buildCartesianModel } from '../runtime/cartesian';
import { validateSpec } from '../spec/validate';
import type { AreaSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import { drawArea } from './area';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as typeof HTMLCanvasElement.prototype.getContext;
});

const data = [
  { month: '2024-01', value: 10, region: 'North' },
  { month: '2024-02', value: 16, region: 'North' },
  { month: '2024-03', value: '', region: 'North' },
  { month: '2024-04', value: 22, region: 'North' },
  { month: '2024-01', value: 4, region: 'South' },
  { month: '2024-02', value: 7, region: 'South' },
  { month: '2024-03', value: 12, region: 'South' },
  { month: '2024-04', value: 9, region: 'South' },
];

function spec(over: Partial<AreaSpec> = {}): AreaSpec {
  return {
    type: 'area',
    data,
    encoding: {
      x: { field: 'month', type: 'temporal' },
      y: { field: 'value' },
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
  let count = 0;
  const methods = new Map<string, number>();
  const alphaValues: number[] = [];
  const alphaByMethod = new Map<string, number[]>();
  const arcCalls: ArcCall[] = [];
  const grad = { addColorStop() {} };
  const data: Record<PropertyKey, unknown> = {
    canvas: { width: 640, height: 400 },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (t: string) => ({ width: String(t).length * 6 }),
    setLineDash() {},
    globalAlpha: 1,
  };
  const ctx = new Proxy(data, {
    get(t, prop: PropertyKey) {
      if (prop in t) return t[prop];
      return (...args: unknown[]) => {
        const name = String(prop);
        count++;
        methods.set(name, (methods.get(name) ?? 0) + 1);
        if (name === 'stroke' || name === 'fill') {
          alphaByMethod.set(name, [...(alphaByMethod.get(name) ?? []), Number(t.globalAlpha)]);
        }
        if (name === 'arc') {
          arcCalls.push({ x: Number(args[0]), y: Number(args[1]), alpha: Number(t.globalAlpha) });
        }
        return undefined;
      };
    },
    set(t, prop: PropertyKey, value: unknown) {
      if (prop === 'globalAlpha') alphaValues.push(Number(value));
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return {
    ctx,
    calls: () => count,
    methodCalls: (name) => methods.get(name) ?? 0,
    alphas: () => alphaValues,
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

function modelFor(s: AreaSpec) {
  return buildCartesianModel(s, resolveTheme('light'), { width: 640, height: 400 });
}

describe('drawArea', () => {
  it('accepts area specs with insights and trendline fields', () => {
    expect(validateSpec(spec({ insights: true, trendline: { label: true } })).errors).toEqual([]);
  });

  it('renders overlapping single-series areas', () => {
    const { surface, calls, methodCalls } = makeSurface();
    const s = spec({
      data: data.filter((d) => d.region === 'North'),
      encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'value' } },
    });
    drawArea(surface, modelFor(s));
    expect(calls()).toBeGreaterThan(0);
    expect(methodCalls('fill')).toBeGreaterThan(0);
    expect(methodCalls('stroke')).toBeGreaterThan(0);
  });

  it('renders stacked bands for multiple series', () => {
    const { surface, methodCalls } = makeSurface();
    drawArea(surface, modelFor(spec({ stack: true })));
    expect(methodCalls('fill')).toBeGreaterThanOrEqual(2);
  });

  it('stacks positive and negative area values from separate baselines', () => {
    const { surface, arcs } = makeSurface();
    const s = spec({
      data: [
        { month: 'A', value: -5, region: 'Neg' },
        { month: 'A', value: 10, region: 'Pos' },
      ],
      encoding: { x: { field: 'month' }, y: { field: 'value' }, series: { field: 'region' } },
      stack: true,
    });
    const model = modelFor(s);
    const expectedY = model.y.pixel(10);
    model.emphasis = { dim: 0.25, match: (row) => row.region === 'Pos' };

    drawArea(surface, model);

    expect(arcs().some((arc) => arc.alpha === 1 && Math.abs(arc.y - expectedY) < 0.001)).toBe(true);
  });

  it('honors series emphasis alpha', () => {
    const { surface, alphas } = makeSurface();
    const model = modelFor(spec());
    model.emphasis = { dim: 0.2, match: (row) => row.region === 'South' };
    drawArea(surface, model);
    expect(alphas()).toContain(0.2);
  });

  it('dims a partially emphasized single-series area and overlays matching points', () => {
    const { surface, methodAlphas, arcs } = makeSurface();
    const s = spec({
      data: [
        { month: '2024-01', value: 10 },
        { month: '2024-02', value: 18 },
        { month: '2024-03', value: 12 },
      ],
      encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'value' } },
    });
    const model = modelFor(s);
    const selectedX = model.x.pixel('2024-02');
    model.emphasis = { dim: 0.25, match: (row) => row.month === '2024-02' };

    drawArea(surface, model);

    expect(methodAlphas('fill')).toContain(0.25);
    expect(
      arcs().some((arc) => arc.alpha === 1 && Math.abs(arc.x - (selectedX ?? NaN)) < 0.001),
    ).toBe(true);
  });

  it('uses full fill alpha without emphasis and dim fill alpha when no rows match', () => {
    const s = spec({
      data: data.slice(0, 3),
      encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'value' } },
    });
    const noEmphasis = makeSurface();
    drawArea(noEmphasis.surface, modelFor(s));
    expect(noEmphasis.methodAlphas('fill')).toContain(1);

    const none = makeSurface();
    const model = modelFor(s);
    model.emphasis = { dim: 0.25, match: () => false };
    drawArea(none.surface, model);
    expect(none.methodAlphas('fill')).toContain(0.25);
  });

  it('renders stacked areas in sketch mode', () => {
    const { surface, calls } = makeSurface();
    drawArea(surface, modelFor(spec({ stack: true, sketch: true })));
    expect(calls()).toBeGreaterThan(0);
  });

  it('shows isolated observations as markers instead of invisible zero-width areas', () => {
    const { surface, methodCalls } = makeSurface();
    drawArea(
      surface,
      modelFor(
        spec({
          data: [
            { month: 'A', value: 5 },
            { month: 'B', value: null },
            { month: 'C', value: 10 },
          ],
          encoding: { x: { field: 'month' }, y: { field: 'value' } },
        }),
      ),
    );
    expect(methodCalls('arc')).toBe(2);
  });
});
