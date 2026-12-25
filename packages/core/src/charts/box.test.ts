// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Surface } from '../render/surface';
import { buildCartesianModel } from '../runtime/cartesian';
import { renderToContext } from '../runtime/headless';
import type { BoxSpec } from '../spec/types';
import { validateSpec } from '../spec/validate';
import { resolveTheme } from '../theme';
import { buildBoxInteraction, computeBoxes, computeStats, drawBox } from './box';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number } {
  const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length
  };
}

const baseRows = [1, 2, 3, 4, 100].map((value) => ({ category: 'X', value }));

const boxSpec = (over: Partial<BoxSpec> = {}): BoxSpec => ({
  type: 'box',
  data: baseRows,
  encoding: {
    x: { field: 'category', type: 'nominal' },
    y: { field: 'value', type: 'quantitative' },
  },
  ...over,
});

const build = (spec: BoxSpec, w = 640, h = 400) =>
  buildCartesianModel(spec, resolveTheme('light'), { width: w, height: h });

function renderReport(spec: BoxSpec, width = 240, height = 160) {
  const { ctx } = fakeContext();
  return renderToContext({ marks: ctx, width, height }, spec);
}

describe('box stats and geometry', () => {
  it('validates a basic box spec and computes Tukey quartiles/outliers', () => {
    expect(validateSpec(boxSpec()).errors).toEqual([]);
    const stats = computeStats([1, 2, 3, 4, 100], 'tukey');
    expect(stats).toEqual({
      min: 1,
      q1: 2,
      median: 3,
      q3: 4,
      max: 4,
      outliers: [100],
      count: 5,
    });

    const layout = computeBoxes(build(boxSpec()));
    expect(layout?.geoms[0].stats.q1).toBe(2);
    expect(layout?.geoms[0].stats.outliers).toEqual([100]);
  });

  it('draws without throwing', () => {
    const { ctx, calls } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 640,
      height: 400,
    } as unknown as Surface;
    drawBox(surface, build(boxSpec()));
    expect(calls()).toBeGreaterThan(0);
  });

  it('uses shared label fitting without pretending hostile labels need no adaptation', () => {
    const crowded = Array.from({ length: 44 }, (_, i) => ({
      category: `Enterprise Customer Success Operations — Western Region Division ${i}`,
      value: i % 9,
    }));
    const report = renderReport(boxSpec({ data: crowded, title: 'crowded boxes' }));
    const codes = report.diagnostics.filter((d) => d.severity === 'warning').map((d) => d.code);
    expect(codes, JSON.stringify(report.diagnostics)).not.toContain('label-collision');
    expect(codes).not.toContain('text-occluded');
    expect(codes).toContain('text-clipped');
    expect(codes).toContain('axis-label-overlap');
    expect(report.evidence?.marks.byKind.box?.drawn).toBe(44);
  });

  it('scales to the whiskers when outliers are hidden', () => {
    const top = (outliers?: boolean) => Math.max(...build(boxSpec({ outliers })).y.scale.domain);
    expect(top()).toBeGreaterThanOrEqual(100);
    expect(top(false)).toBeLessThan(10);
    // Leaving them out was asked for, so the report doesn't call them clipped.
    expect(renderReport(boxSpec({ outliers: false }), 640, 400).diagnostics.map((d) => d.code)).not.toContain('marks-clipped');
  });

  it('computes finite quartiles between opposite finite extremes', () => {
    const stats = computeStats([-1e308, 1e308], 'minMax')!;
    expect(stats.q1).toBe(-5e307);
    expect(stats.median).toBe(0);
    expect(stats.q3).toBe(5e307);
  });
});

describe('box interaction', () => {
  it('hit-tests a Tukey outlier point as the owning box', () => {
    const model = build(boxSpec());
    const layout = computeBoxes(model);
    const geom = layout!.geoms[0];
    const interaction = buildBoxInteraction(model);
    const hover = interaction?.hitTest(geom.cx, model.y.pixel(100));
    expect(hover).not.toBeNull();
    expect(hover?.content.title).toBe('X');
    expect(hover?.content.rows.some((row) => row.label === 'Outliers')).toBe(true);
  });

  it('titles a Date category in its own format', () => {
    const model = build(boxSpec({
      data: [1, 2, 3].map((value) => ({ category: new Date(2024, 0, 1), value })),
      encoding: { x: { field: 'category', type: 'nominal', format: '%b %Y' }, y: { field: 'value' } },
    }));
    const [geom] = computeBoxes(model)!.geoms;
    expect(buildBoxInteraction(model)?.hitTest(geom.cx, geom.top)?.content.title).toBe('Jan 2024');
  });

  it('gives a pointer between narrow neighbors to the nearer box', () => {
    const data = Array.from({ length: 120 }, (_, i) => [1, 2, 3].map((value) => ({ category: i, value }))).flat();
    const model = build(boxSpec({ data }));
    const interaction = buildBoxInteraction(model)!;
    for (const geom of computeBoxes(model)!.geoms.slice(0, 5)) {
      expect(interaction.pick!(geom.cx, (geom.top + geom.bottom) / 2)).toMatchObject({ tuples: [[geom.xValue]] });
    }
  });

  it('includes the series field in grouped box picks', () => {
    const rows = [
      ...[1, 2, 3, 4, 100].map((value) => ({ category: 'X', group: 'A', value })),
      ...[10, 11, 12, 13, 14].map((value) => ({ category: 'X', group: 'B', value })),
    ];
    const spec = boxSpec({
      data: rows,
      encoding: {
        x: { field: 'category', type: 'nominal' },
        y: { field: 'value', type: 'quantitative' },
        series: { field: 'group', type: 'nominal' },
      },
    });
    const model = build(spec);
    const geom = computeBoxes(model)!.geoms.find((g) => g.seriesValue === 'A')!;
    const pick = buildBoxInteraction(model)?.pick?.(geom.cx, (geom.top + geom.bottom) / 2);
    expect(pick).toEqual({ kind: 'point', fields: ['category', 'group'], tuples: [['X', 'A']] });
  });
});
