// @vitest-environment jsdom
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { buildCartesianModel } from '../runtime/cartesian';
import { resolveTheme } from '../theme';
import { finishInteraction, buildCartesianInteraction, tooltipEnabled } from './cartesian';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import type { Surface } from '../render/surface';
import { drawArea } from '../charts/area';
import { barMarkRect, drawBar } from '../charts/bar';
import { drawLine } from '../charts/line';
import { drawScatter } from '../charts/scatter';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number; methodCalls: (name: string) => number } {
  const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length,
    methodCalls: stub.methodCalls
  };
}

const tokens = resolveTheme('light');
const HIT_RADIUS = 26;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('cartesian interaction hit-testing', () => {
  it('respects tooltip disabled settings', () => {
    expect(tooltipEnabled({ type: 'line', tooltip: false } as never)).toBe(false);
    expect(tooltipEnabled({ type: 'line', tooltip: { show: false } } as never)).toBe(false);
    expect(tooltipEnabled({ type: 'line' } as never)).toBe(true);
  });

  it('uses shared-x index hover for lines and picks the nearest x value', () => {
    const model = buildCartesianModel(
      {
        type: 'line',
        data: [
          { month: 'Jan', value: 10, region: 'North' },
          { month: 'Feb', value: 20, region: 'North' },
          { month: 'Jan', value: 6, region: 'South' },
          { month: 'Feb', value: 14, region: 'South' },
        ],
        encoding: { x: { field: 'month' }, y: { field: 'value' }, series: { field: 'region' } },
      },
      tokens,
      { width: 640, height: 400 },
    );
    const interaction = buildCartesianInteraction(model);
    expect(interaction).not.toBeNull();
    const febX = model.x.pixel('Feb')!;
    const hover = interaction!.hitTest(febX + 3, model.y.pixel(18));
    // Multi-series hovers are identified by the x stop and the focused (nearest) series.
    expect(hover?.key).toBe('Feb\u0001North');
    expect(hover?.content.title).toBe('Feb');
    expect(hover?.content.rows.map((r) => r.label)).toEqual(['North', 'South']);
    expect(hover?.content.rows.some((r) => r.strong)).toBe(true);
    expect(interaction!.pick?.(febX, model.y.pixel(18))).toEqual({
      kind: 'point',
      fields: ['month', 'region'],
      tuples: [['Feb', 'North']],
    });

    const { ctx, calls, methodCalls } = fakeContext();
    hover?.draw?.(ctx);
    expect(calls()).toBeGreaterThan(0);
    expect(methodCalls('arc')).toBeGreaterThan(0);
  });

  it('uses a category band highlight for bar charts', () => {
    const model = buildCartesianModel(
      {
        type: 'bar',
        data: [
          { category: 'A', value: 3 },
          { category: 'B', value: 7 },
        ],
        encoding: { x: { field: 'category' }, y: { field: 'value' } },
      },
      tokens,
      { width: 640, height: 400 },
    );
    const interaction = buildCartesianInteraction(model)!;
    const hover = interaction.hitTest(model.x.pixel('A')!, model.y.pixel(3));
    expect(hover?.content.rows[0].label).toBe('value');
    const { ctx, methodCalls } = fakeContext();
    hover?.draw?.(ctx);
    expect(methodCalls('fillRect')).toBe(1);
  });

  it('uses the vertical category axis for horizontal bar hover', () => {
    const model = buildCartesianModel(
      {
        type: 'bar',
        orientation: 'horizontal',
        data: [
          { category: 'A', value: 3 },
          { category: 'B', value: 7 },
          { category: 'C', value: 5 },
        ],
        encoding: { x: { field: 'category' }, y: { field: 'value' } },
      },
      tokens,
      { width: 640, height: 400 },
    );
    const interaction = buildCartesianInteraction(model)!;
    const pointerX = model.x.pixel('A')!;
    const categoryY = model.x.pixel('B')!;
    const hover = interaction.hitTest(pointerX, categoryY);

    expect(hover?.key).toBe('B');
    expect(hover?.content.title).toBe('B');
    expect(hover?.anchorX).toBe(pointerX);
    expect(hover?.anchorY).toBeCloseTo(categoryY);
    expect(interaction.pick?.(pointerX, categoryY)).toEqual({ kind: 'point', fields: ['category'], tuples: [['B']] });
  });

  it('hits nothing outside the plot, and tooltip:false hides hover but keeps clicks', () => {
    const model = buildCartesianModel(
      {
        type: 'line',
        tooltip: false,
        data: [{ x: 1, y: 2 }],
        encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } },
      },
      tokens,
      { width: 640, height: 400 },
    );
    const full = buildCartesianInteraction(model)!;
    const at: [number, number] = [model.x.pixel(1)!, model.y.pixel(2)];
    expect(full.hitTest(...at)).not.toBeNull();
    expect(full.hitTest(model.plot.x - 20, model.plot.y - 20)).toBeNull();

    const silenced = finishInteraction(model.spec, full)!;
    expect(silenced.hitTest(...at)).toBeNull();
    expect(silenced.pick!(...at)).toEqual({ kind: 'point', fields: ['x'], tuples: [[1]] });
  });

  it('uses nearest-point hover for scatter and includes size payloads', () => {
    const model = buildCartesianModel(
      {
        type: 'scatter',
        data: [
          { x: 1, y: 2, size: 5, group: 'A' },
          { x: 4, y: 8, size: 20, group: 'B' },
        ],
        encoding: {
          x: { field: 'x', type: 'quantitative', title: 'X' },
          y: { field: 'y', title: 'Y' },
          size: { field: 'size', title: 'Bubble' },
          color: { field: 'group' },
        },
      },
      tokens,
      { width: 640, height: 400 },
    );
    const interaction = buildCartesianInteraction(model)!;
    const px = model.x.pixel(4)!;
    const py = model.y.pixel(8);
    const hover = interaction.hitTest(px + 1, py + 1);
    expect(hover?.content.title).toBe('B');
    expect(hover?.content.rows.map((r) => r.label)).toEqual(['X', 'Y', 'Bubble']);
    expect(interaction.pick?.(px, py)).toEqual({ kind: 'point', fields: ['group'], tuples: [['B']] });
    expect(interaction.hitTest(model.plot.x - 40, model.plot.y - 40)).toBeNull();

    const { ctx, methodCalls } = fakeContext();
    hover?.draw?.(ctx);
    expect(methodCalls('arc')).toBe(2);
  });

  it('matches brute-force nearest scatter hit-testing over random points and queries', () => {
    const rand = rng(12345);
    const data = Array.from({ length: 1200 }, (_, i) => ({
      x: rand() * 1000,
      y: rand() * 1000,
      id: i,
    }));
    const model = buildCartesianModel(
      {
        type: 'scatter',
        data,
        encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } },
      },
      tokens,
      { width: 800, height: 500 },
    );
    const interaction = buildCartesianInteraction(model)!;
    const points = model.series.flatMap((s) =>
      s.rows.map((row) => ({
        px: model.x.pixel(row.x)!,
        py: model.y.pixel(row.y),
      })),
    );
    const brute = (px: number, py: number): number => {
      if (
        px < model.plot.x - HIT_RADIUS ||
        px > model.plot.x + model.plot.width + HIT_RADIUS ||
        py < model.plot.y - HIT_RADIUS ||
        py > model.plot.y + model.plot.height + HIT_RADIUS
      ) {
        return -1;
      }
      let best = -1;
      let bestSq = HIT_RADIUS * HIT_RADIUS;
      for (let i = 0; i < points.length; i++) {
        const dx = points[i].px - px;
        const dy = points[i].py - py;
        const sq = dx * dx + dy * dy;
        if (sq <= bestSq) {
          bestSq = sq;
          best = i;
        }
      }
      return best;
    };

    for (let i = 0; i < 400; i++) {
      const px = model.plot.x - HIT_RADIUS + rand() * (model.plot.width + HIT_RADIUS * 2);
      const py = model.plot.y - HIT_RADIUS + rand() * (model.plot.height + HIT_RADIUS * 2);
      const expected = brute(px, py);
      const hover = interaction.hitTest(px, py);
      expect(hover?.key ?? '-1').toBe(String(expected));
    }
    expect(interaction.hitTest(model.plot.x - HIT_RADIUS - 1, model.plot.y + model.plot.height / 2)).toBeNull();
  });

  it('picks x/y tuples for single-series scatter charts', () => {
    const model = buildCartesianModel(
      {
        type: 'scatter',
        data: [{ x: 2, y: 5 }],
        encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } },
      },
      tokens,
      { width: 640, height: 400 },
    );
    const interaction = buildCartesianInteraction(model)!;
    expect(interaction.pick?.(model.x.pixel(2)!, model.y.pixel(5))).toEqual({ kind: 'point', fields: ['x', 'y'], tuples: [[2, 5]] });
  });

  it('returns no model when there are no hit-testable rows', () => {
    const model = buildCartesianModel(
      {
        type: 'scatter',
        data: [{ x: Number.NaN, y: 1 }],
        encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } },
      },
      tokens,
      { width: 640, height: 400 },
    );
    expect(buildCartesianInteraction(model)).toBeNull();
  });
});

describe('selecting the series under the pointer', () => {
  const rows = ['Q1', 'Q2', 'Q3'].flatMap((quarter, q) =>
    ['A', 'B', 'C', 'D'].map((product, p) => ({ quarter, product, sales: [40, 12, 30, 18][(p + q) % 4] })),
  );
  const encoding = { x: { field: 'quarter' }, y: { field: 'sales' }, series: { field: 'product' } };
  const picked = (model: ReturnType<typeof buildCartesianModel>, x: number, y: number) => {
    const value = buildCartesianInteraction(model)!.pick!(x, y);
    return value?.kind === 'point' ? value.tuples[0] : null;
  };

  it.each([
    ['stacked columns', { type: 'bar', stack: true }],
    ['grouped columns', { type: 'bar' }],
    ['stacked horizontal bars', { type: 'bar', stack: true, orientation: 'horizontal' }],
    ['grouped horizontal bars', { type: 'bar', orientation: 'horizontal' }],
  ] as const)('resolves every segment of %s', (_name, options) => {
    const model = buildCartesianModel({ ...options, data: rows, encoding }, tokens, { width: 640, height: 400 });
    drawBar({ marks: { ctx: fakeContext().ctx } } as unknown as Surface, model);
    if (model.geometry?.kind !== 'bar') throw new Error('expected bars');
    for (const mark of model.geometry.marks) {
      const rect = barMarkRect(model.geometry, mark)!;
      const center = [rect.x + rect.width / 2, rect.y + rect.height / 2] as const;
      expect(picked(model, ...center)).toEqual([mark.category, mark.seriesKey]);
      const strong = buildCartesianInteraction(model)!.hitTest(...center)!.content.rows.filter((row) => row.strong);
      expect(strong.map((row) => row.label)).toEqual([mark.seriesKey]);
    }
  });

  it('resolves every band of a stacked area', () => {
    const model = buildCartesianModel({ type: 'area', stack: true, data: rows, encoding }, tokens, { width: 640, height: 400 });
    drawArea({ marks: { ctx: fakeContext().ctx } } as unknown as Surface, model);
    if (model.geometry?.kind !== 'area') throw new Error('expected bands');
    for (const band of model.geometry.bands) {
      band.points.forEach((p, i) => expect(picked(model, p.x, (p.y0 + p.y1) / 2)).toEqual([['Q1', 'Q2', 'Q3'][i], band.series.key]));
    }
  });
});
describe('hover focus and glide', () => {
  const drawn = (spec: Parameters<typeof buildCartesianModel>[0]) => {
    const model = buildCartesianModel(spec, tokens, { width: 640, height: 400 });
    const { ctx } = fakeContext();
    const renderer = { bar: drawBar, line: drawLine, scatter: drawScatter }[spec.type as 'bar' | 'line' | 'scatter'];
    renderer({ marks: { ctx } } as unknown as Surface, model);
    return model;
  };

  it('recedes the plot behind a veil and repaints only the hovered bar group', () => {
    const model = drawn({
      type: 'bar',
      data: [
        { category: 'A', value: 3 },
        { category: 'B', value: 7 },
        { category: 'C', value: 5 },
      ],
      encoding: { x: { field: 'category' }, y: { field: 'value' } },
    });
    const hover = buildCartesianInteraction(model)!.hitTest(model.x.pixel('B')!, model.y.pixel(2))!;
    const stub = createCanvasStub({ width: 640, height: 400 });
    hover.paint!(stub.ctx, { focus: 1, glide: 1 });
    // One veil over the plot, then exactly one focused bar repainted on top.
    expect(stub.methodCalls('fillRect')).toBe(1);
    expect(stub.methodCalls('fill')).toBe(1);
    const veil = stub.calls.find((call) => call.name === 'fillRect')!;
    expect(veil.args).toEqual([model.plot.x, model.plot.y, model.plot.width, model.plot.height]);
  });

  it('keeps the classic band highlight when focus is opted out', () => {
    const model = drawn({
      type: 'bar',
      data: [
        { category: 'A', value: 3 },
        { category: 'B', value: 7 },
      ],
      encoding: { x: { field: 'category' }, y: { field: 'value' } },
      tooltip: { focus: false },
    });
    const hover = buildCartesianInteraction(model)!.hitTest(model.x.pixel('B')!, model.y.pixel(2))!;
    const stub = createCanvasStub({ width: 640, height: 400 });
    hover.paint!(stub.ctx, { focus: 1, glide: 1 });
    // No veil and no repainted bar — just the translucent category band.
    expect(stub.methodCalls('fill')).toBe(0);
    expect(stub.methodCalls('fillRect')).toBe(1);
  });

  it('keeps the classic highlight for hand-drawn (sketch) charts', () => {
    const model = drawn({
      type: 'bar',
      data: [
        { category: 'A', value: 3 },
        { category: 'B', value: 7 },
      ],
      encoding: { x: { field: 'category' }, y: { field: 'value' } },
      sketch: true,
    });
    const hover = buildCartesianInteraction(model)!.hitTest(model.x.pixel('B')!, model.y.pixel(2))!;
    const stub = createCanvasStub({ width: 640, height: 400 });
    hover.paint!(stub.ctx, { focus: 1, glide: 1 });
    // Rough marks can't be repainted stroke-for-stroke, so no veil/repaint.
    expect(stub.methodCalls('fill')).toBe(0);
    expect(stub.methodCalls('fillRect')).toBe(1);
  });

  it('focuses the series nearest the pointer on multi-series lines', () => {
    const model = drawn({
      type: 'line',
      data: [
        { month: 'Jan', value: 10, region: 'North' },
        { month: 'Feb', value: 20, region: 'North' },
        { month: 'Jan', value: 2, region: 'South' },
        { month: 'Feb', value: 4, region: 'South' },
      ],
      encoding: { x: { field: 'month' }, y: { field: 'value' }, series: { field: 'region' } },
    });
    const interaction = buildCartesianInteraction(model)!;
    const nearSouth = interaction.hitTest(model.x.pixel('Feb')!, model.y.pixel(4))!;
    const nearNorth = interaction.hitTest(model.x.pixel('Feb')!, model.y.pixel(20))!;
    expect(nearSouth.key).toBe('Feb\u0001South');
    expect(nearNorth.key).toBe('Feb\u0001North');
    const stub = createCanvasStub({ width: 640, height: 400 });
    nearSouth.paint!(stub.ctx, { focus: 1, glide: 1 });
    expect(stub.methodCalls('fillRect')).toBe(1);
    // The focused series' line is restroked above the veil (plus the crosshair).
    expect(stub.methodCalls('stroke')).toBeGreaterThanOrEqual(2);
  });

  it('glides the crosshair from the previous hover', () => {
    const model = drawn({
      type: 'line',
      data: [
        { x: 0, y: 1 },
        { x: 10, y: 2 },
      ],
      encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } },
    });
    const interaction = buildCartesianInteraction(model)!;
    const start = interaction.hitTest(model.x.pixel(0)!, model.y.pixel(1))!;
    const end = interaction.hitTest(model.x.pixel(10)!, model.y.pixel(2))!;
    start.paint!(createCanvasStub().ctx, { focus: 1, glide: 1 });
    const stub = createCanvasStub();
    end.paint!(stub.ctx, { focus: 1, glide: 0.5, from: start });
    const crosshairX = (stub.calls.find((call) => call.name === 'moveTo')!.args[0] as number) - 0.5;
    const midway = (model.x.pixel(0)! + model.x.pixel(10)!) / 2;
    expect(Math.abs(crosshairX - midway)).toBeLessThanOrEqual(1);
  });

  it('focuses the hovered point series on multi-series scatters only', () => {
    const multi = drawn({
      type: 'scatter',
      data: [
        { x: 1, y: 1, g: 'a' },
        { x: 5, y: 5, g: 'b' },
      ],
      encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' }, color: { field: 'g' } },
    });
    const multiHover = buildCartesianInteraction(multi)!.hitTest(multi.x.pixel(1)!, multi.y.pixel(1))!;
    const withFocus = createCanvasStub();
    multiHover.paint!(withFocus.ctx, { focus: 1, glide: 1 });
    expect(withFocus.methodCalls('fillRect')).toBe(1);

    const single = drawn({
      type: 'scatter',
      data: [{ x: 1, y: 1 }, { x: 5, y: 5 }],
      encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } },
    });
    const singleHover = buildCartesianInteraction(single)!.hitTest(single.x.pixel(1)!, single.y.pixel(1))!;
    const plain = createCanvasStub();
    singleHover.paint!(plain.ctx, { focus: 1, glide: 1 });
    expect(plain.methodCalls('fillRect')).toBe(0);
  });
});
