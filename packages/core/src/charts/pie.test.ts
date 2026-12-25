// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { render } from '../runtime/render';
import { validateSpec } from '../spec/validate';
import type { ChartSpec, PieSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import { boxesOverlap, LabelLedger } from '../render/labelLedger';
import { resolveTheme } from '../theme';
import { drawPie } from './pie';
import { pieStateOf } from './pieState';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
});
afterAll(() => {
  restoreCanvasStub();
});

type Call = { name: string; args: unknown[] };

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: Call[]; alphaSets: unknown[]; fillStyles: unknown[] } {
  const alphaSets: unknown[] = [];
  const fillStyles: unknown[] = [];
  const stub = createCanvasStub({
    measure: (text) => String(text).length * 6,
    onSet(name, value) {
      if (name === 'globalAlpha') alphaSets.push(value);
      if (name === 'fillStyle') fillStyles.push(value);
    },
  });
  return { ctx: stub.ctx, calls: stub.calls, alphaSets, fillStyles };
}

const rows = [
  { category: 'A', value: 40 },
  { category: 'B', value: 30 },
  { category: 'C', value: 20 },
  { category: 'D', value: 10 },
];

const pieSpec = (over: Partial<PieSpec> = {}): PieSpec => ({
  type: 'pie',
  data: rows,
  encoding: {
    theta: { field: 'value', format: ',.0f', title: 'Sales' },
    color: { field: 'category' },
  },
  dimensions: { width: 640, height: 420 },
  animation: false,
  ...over,
});

function makeSurface(ctx: CanvasRenderingContext2D): Surface {
  return {
    marks: { ctx },
    overlay: document.createElement('div'),
    width: 640,
    height: 420,
  } as unknown as Surface;
}

describe('validateSpec — pie', () => {
  it('accepts a basic pie and rejects missing required channels', () => {
    expect(validateSpec(pieSpec()).errors).toEqual([]);
    const bad = { type: 'pie', data: rows, encoding: { theta: { field: 'value' } } } as unknown as ChartSpec;
    expect(validateSpec(bad).errors.map((e) => e.path)).toContain('encoding.color');
  });
});

describe('drawPie', () => {
  it('lifts the hovered slice out of a receded ring', () => {
    const { ctx } = fakeContext();
    const interaction = drawPie(makeSurface(ctx), pieSpec(), resolveTheme('light'), { width: 640, height: 420 })!;
    const hover = interaction.hitTest(320, 70)!;
    const lifted = createCanvasStub();
    hover.paint!(lifted.ctx, { focus: 1, glide: 1 });
    // A veil over the pie, the slice's seat erased, then the slice redrawn pulled out.
    expect(lifted.methodCalls('fillRect')).toBe(1);
    expect(lifted.methodCalls('fill')).toBe(2);
    const resting = createCanvasStub();
    hover.paint!(resting.ctx, { focus: 0, glide: 1 });
    expect(resting.methodCalls('fill')).toBe(0);
  });

  it('keeps the classic enlarged wedge on hand-drawn pies', () => {
    const { ctx } = fakeContext();
    const interaction = drawPie(makeSurface(ctx), pieSpec({ sketch: true }), resolveTheme('light'), { width: 640, height: 420 })!;
    const sketchHover = createCanvasStub();
    interaction.hitTest(320, 70)!.paint!(sketchHover.ctx, { focus: 1, glide: 1 });
    expect(sketchHover.methodCalls('fillRect')).toBe(0);
    expect(sketchHover.methodCalls('fill')).toBe(1);
  });

  it('re-balances slices from the previous ones while morphing, and remembers what it drew', () => {
    const surface = makeSurface(fakeContext().ctx);
    drawPie(surface, pieSpec(), resolveTheme('light'), { width: 640, height: 420 });
    const before = pieStateOf(surface)!;
    expect(before.map((slice) => slice.key)).toEqual(['A', 'B', 'C', 'D']);

    const next = pieSpec({ data: [{ category: 'A', value: 10 }, { category: 'B', value: 10 }, { category: 'E', value: 80 }] });
    const mid = fakeContext();
    drawPie(makeSurface(mid.ctx), next, resolveTheme('light'), { width: 640, height: 420 }, { sliceFrom: before, morphProgress: 0.5 });
    // Leaving C and D still close while entering E opens: five wedges mid-morph.
    expect(mid.calls.filter((c) => c.name === 'fill')).toHaveLength(5);

    const done = fakeContext();
    drawPie(makeSurface(done.ctx), next, resolveTheme('light'), { width: 640, height: 420 }, { sliceFrom: before, morphProgress: 1 });
    expect(done.calls.filter((c) => c.name === 'fill')).toHaveLength(3);
  });
  it('draws one positive slice per category, aggregates repeated rows, and exposes hit testing', () => {
    const { ctx, calls } = fakeContext();
    const surface = makeSurface(ctx);
    const interaction = drawPie(
      surface,
      pieSpec({ data: [...rows, { category: 'A', value: 5 }, { category: 'Z', value: 0 }, { category: 'N', value: -3 }] }),
      resolveTheme('light'),
      { width: 640, height: 420 },
    );

    expect(calls.filter((c) => c.name === 'fill')).toHaveLength(4);
    expect(surface.overlay.textContent).toContain('A');
    expect(surface.overlay.textContent).toContain('B');
    expect(surface.overlay.textContent).not.toContain('Z');
    const hover = interaction?.hitTest(320, 70);
    expect(hover?.content.title).toBe('A');
    expect(hover?.content.rows[0]?.value).toBe('45');
    expect(interaction?.pick?.(320, 70)).toEqual({ kind: 'point', fields: ['category'], tuples: [['A']] });
  });

  it('counts text values instead of dropping them as non-numbers', () => {
    const orders = [{ region: 'North', id: 'a-1' }, { region: 'North', id: 'a-2' }, { region: 'South', id: 'b-1' }, { region: 'South', id: null }];
    const surface = makeSurface(fakeContext().ctx);
    drawPie(surface, pieSpec({
      data: orders,
      encoding: { theta: { field: 'id', aggregate: 'count' }, color: { field: 'region' } },
    }), resolveTheme('light'), { width: 640, height: 420 });
    expect(pieStateOf(surface)!.map((slice) => [slice.key, slice.value])).toEqual([['North', 2], ['South', 1]]);
  });

  it('orders slices by value on request without moving their colors', () => {
    const drawn = (sort?: PieSpec['sort']) => {
      const surface = makeSurface(fakeContext().ctx);
      drawPie(surface, pieSpec({ sort, data: [{ category: 'A', value: 20 }, { category: 'B', value: 50 }, { category: 'C', value: 30 }] }),
        resolveTheme('light'), { width: 640, height: 420 });
      return pieStateOf(surface)!;
    };
    const keys = (sort?: PieSpec['sort']) => drawn(sort).map((slice) => slice.key).join('');
    expect([keys(), keys('data'), keys('ascending'), keys('descending')]).toEqual(['ABC', 'ABC', 'ACB', 'BCA']);
    const colorOfB = (sort?: PieSpec['sort']) => drawn(sort).find((slice) => slice.key === 'B')!.color;
    expect(colorOfB('descending')).toBe(colorOfB());
  });

  it('sweeps wedges in as sweepProgress climbs 0→1', () => {
    const zero = fakeContext();
    drawPie(makeSurface(zero.ctx), pieSpec(), resolveTheme('light'), { width: 640, height: 420 }, { sweepProgress: 0 });
    expect(zero.calls.filter((c) => c.name === 'fill')).toHaveLength(0);

    const full = fakeContext();
    drawPie(makeSurface(full.ctx), pieSpec(), resolveTheme('light'), { width: 640, height: 420 }, { sweepProgress: 1 });
    // Full progress is pixel-identical to a static draw: one fill per slice.
    expect(full.calls.filter((c) => c.name === 'fill')).toHaveLength(4);
    const statik = fakeContext();
    drawPie(makeSurface(statik.ctx), pieSpec(), resolveTheme('light'), { width: 640, height: 420 });
    expect(full.calls).toEqual(statik.calls);
  });

  it('separates slices with real gaps and rounded corners instead of separator strokes', () => {
    for (const donut of [false, 0.6] as const) {
      const { ctx, calls } = fakeContext();
      drawPie(makeSurface(ctx), pieSpec({ donut, labels: false, legend: false }), resolveTheme('light'), { width: 640, height: 420 });

      expect(calls.filter((c) => c.name === 'stroke')).toHaveLength(0);
      const arcs = calls.filter((c) => c.name === 'arc').map((c) => c.args as number[]);
      const key = (a: number[]) => `${a[0]},${a[1]}`;
      const counts = new Map<string, number>();
      for (const a of arcs) counts.set(key(a), (counts.get(key(a)) ?? 0) + 1);
      const centre = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const [cx, cy] = centre.split(',').map(Number);
      const corners = arcs.filter((a) => key(a) !== centre);
      // Two rounded corners per wedge for a pie, four for a donut.
      expect(corners).toHaveLength(donut ? 16 : 8);
      for (const corner of corners) expect(corner[2]).toBeLessThanOrEqual(donut ? 4 : 3);
      // Each wedge starts just past its nominal edge: the gap leaves the background visible.
      const moves = calls.filter((c) => c.name === 'moveTo').map((c) => c.args as number[]);
      expect(moves.every((m) => Math.hypot(m[0] - cx, m[1] - cy) > 0)).toBe(true);
    }
  });

  it('draws a lone slice as a full ring with no gap or corners', () => {
    const { ctx, calls } = fakeContext();
    drawPie(makeSurface(ctx), pieSpec({ data: [{ category: 'Only', value: 5 }], donut: 0.5, labels: false }), resolveTheme('light'), { width: 640, height: 420 });

    const arcs = calls.filter((c) => c.name === 'arc').map((c) => c.args as number[]);
    // Each ring is two half-turns (Skia drops a single 2π arc), outer then inner.
    expect(arcs).toHaveLength(4);
    for (const a of arcs) {
      expect(a[0]).toBe(arcs[0][0]);
      expect(a[1]).toBe(arcs[0][1]);
    }
    expect(arcs[0][2]).toBe(arcs[1][2]);
    expect(arcs[2][2]).toBe(arcs[3][2]);
    expect(arcs[2][2]).toBeLessThan(arcs[0][2]);
    for (const ring of [arcs.slice(0, 2), arcs.slice(2)]) {
      expect(ring.reduce((sum, a) => sum + Math.abs(a[4] - a[3]), 0)).toBeCloseTo(Math.PI * 2, 9);
    }
  });

  it('renders a donut center total and respects explicit labels=false', () => {    const { ctx } = fakeContext();
    const surface = makeSurface(ctx);

    drawPie(surface, pieSpec({ donut: 0.5, labels: false }), resolveTheme('light'), { width: 640, height: 420 });

    const text = surface.overlay.textContent ?? '';
    expect(text).toContain('Sales');
    expect(text).toContain('100');
    expect(text).not.toContain('40%');
  });

  it('creates outside callout labels for many small slices with muted connectors', () => {
    const many = Array.from({ length: 16 }, (_, i) => ({ category: `Slice ${i + 1}`, value: i === 0 ? 50 : 1 }));
    const { ctx, calls } = fakeContext();
    const surface = makeSurface(ctx);

    drawPie(
      surface,
      pieSpec({
        data: many,
        labels: { placement: 'auto', content: 'category-percent', minShare: 0, connector: 'muted' },
        legend: false,
      }),
      resolveTheme('light'),
      { width: 640, height: 420 },
    );

    expect(surface.overlay.textContent).toContain('Slice 16');
    expect(calls.filter((c) => c.name === 'lineTo').length).toBeGreaterThan(0);
  });

  it('applies dimming from emphasis and handles a single-slice pie', () => {
    const { ctx, alphaSets } = fakeContext();
    const surface = makeSurface(ctx);

    const interaction = drawPie(
      surface,
      pieSpec({ data: [{ category: 'Only', value: 5 }], labels: { placement: 'inside', content: 'category-value' } }),
      resolveTheme('light'),
      { width: 640, height: 420 },
      { emphasis: { dim: 0.2, match: (row) => row.category === 'Other' } },
    );

    expect(alphaSets).toContain(0.2);
    expect(surface.overlay.textContent).toContain('Only');
    expect(interaction?.hitTest(320, 70)?.content.rows[1]?.value).toBe('100.0%');
  });

  it('shows a no-data message when all values are zero, negative, or invalid', () => {
    const { ctx } = fakeContext();
    const surface = makeSurface(ctx);

    drawPie(
      surface,
      pieSpec({ data: [{ category: 'A', value: 0 }, { category: 'B', value: -5 }, { category: 'C', value: 'n/a' }] }),
      resolveTheme('light'),
      { width: 640, height: 420 },
    );

    expect(surface.overlay.textContent).toContain('No positive values');
  });

  it('keeps many outside callouts budgeted inside the canvas without collisions', () => {
    const { ctx } = fakeContext();
    const labels = new LabelLedger();
    const surface = {
      ...makeSurface(ctx),
      labels,
      width: 240,
      height: 160,
    } as unknown as Surface;

    drawPie(
      surface,
      pieSpec({
        data: Array.from({ length: 28 }, (_, i) => ({ category: i % 7 === 0 ? `S${i}` : `Long slice label ${i}`, value: 1 })),
        labels: { placement: 'outside', minShare: 0, content: 'category-percent' },
        legend: false,
      }),
      resolveTheme('light'),
      { width: 240, height: 160 },
    );

    const records = labels.byRole('data-label');
    expect(records.length).toBeGreaterThan(0);
    expect(records.length).toBeLessThan(28);
    for (const record of records) {
      expect(record.box.x).toBeGreaterThanOrEqual(-1e-6);
      expect(record.box.x + record.box.width).toBeLessThanOrEqual(240 + 1e-6);
      expect(record.box.y).toBeGreaterThanOrEqual(-1e-6);
      expect(record.box.y + record.box.height).toBeLessThanOrEqual(160 + 1e-6);
    }
    for (let i = 1; i < records.length; i += 1) {
      for (let j = 0; j < i; j += 1) {
        expect(boxesOverlap(records[i].box, records[j].box, 1)).toBe(false);
      }
    }
  });
});

describe('render — pie end to end', () => {
  it('mounts, reports, updates, and destroys a pie chart', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const inst = render(container, pieSpec({ title: 'Share', labels: { placement: 'outside', content: 'category-value' } }));

    expect(container.textContent).toContain('Share');
    expect(container.textContent).toContain('A');
    expect(inst.report().ok).toBe(true);

    inst.update(pieSpec({ data: [{ category: 'New', value: 1 }], legend: false }));
    expect(container.textContent).toContain('New');
    inst.destroy();
    expect(container.querySelector('.graphein-root')).toBeNull();
  });
});
