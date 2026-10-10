// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { parseColor } from '../color';
import { validateSpec } from '../spec/validate';
import type { ChartSpec, SankeySpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Rect } from '../types';
import type { Surface } from '../render/surface';
import { boxesOverlap, LabelLedger } from '../render/labelLedger';
import { renderToContext } from '../runtime/headless';
import { buildSankeyLayout, drawSankey } from './sankey';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const sankeySpec = (data: Record<string, unknown>[], over: Partial<SankeySpec> = {}): SankeySpec => ({
  type: 'sankey',
  data,
  encoding: {
    source: { field: 'source' },
    target: { field: 'target' },
    value: { field: 'value' },
  },
  ...over,
});

const area: Rect = { x: 10, y: 20, width: 300, height: 120 };
const palette = resolveTheme('light').color.palette;
const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

function expectFiniteInBounds(spec: SankeySpec, rect = area) {
  const graph = buildSankeyLayout(spec, palette, rect);
  expect(graph.nodes.length).toBeGreaterThan(0);
  for (const node of graph.nodes) {
    for (const v of [node.x0, node.x1, node.y0, node.y1]) expect(Number.isFinite(v)).toBe(true);
    expect(node.x0).toBeGreaterThanOrEqual(rect.x - 1e-6);
    expect(node.x1).toBeLessThanOrEqual(rect.x + rect.width + 1e-6);
    expect(node.y0).toBeGreaterThanOrEqual(rect.y - 1e-6);
    expect(node.y1).toBeLessThanOrEqual(rect.y + rect.height + 1e-6);
    expect(node.y1).toBeGreaterThanOrEqual(node.y0);
  }
  for (const link of graph.links) {
    expect(link.source.layer).toBeLessThan(link.target.layer);
    expect(link.source.x1).toBeLessThanOrEqual(link.target.x0 + 1e-6);
  }
  return graph;
}

describe('validateSpec — sankey', () => {
  it('accepts a basic sankey', () => {
    expect(validateSpec(sankeySpec([{ source: 'A', target: 'B', value: 1 }])).errors).toEqual([]);
  });

  it('requires source, target, and value channels', () => {
    const spec = { ...sankeySpec([]), encoding: {} } as unknown as ChartSpec;
    const paths = errPaths(spec);
    expect(paths).toContain('encoding.source');
    expect(paths).toContain('encoding.target');
    expect(paths).toContain('encoding.value');
  });
});

describe('buildSankeyLayout', () => {
  it('lays out an acyclic graph with finite in-bounds geometry', () => {
    const graph = expectFiniteInBounds(
      sankeySpec([
        { source: 'A', target: 'B', value: 8 },
        { source: 'A', target: 'C', value: 4 },
        { source: 'B', target: 'D', value: 5 },
      ]),
    );
    expect(graph.maxLayer).toBeGreaterThan(0);
  });

  it('terminates on cycles by ignoring feedback edges for layout', () => {
    const graph = expectFiniteInBounds(
      sankeySpec([
        { source: 'A', target: 'B', value: 10 },
        { source: 'B', target: 'C', value: 5 },
        { source: 'C', target: 'B', value: 1 },
      ]),
    );
    expect(graph.nodes.map((n) => [n.name, n.layer])).toEqual([
      ['A', 0],
      ['B', 1],
      ['C', 2],
    ]);
    expect(graph.links.map((l) => `${l.source.name}->${l.target.name}`)).toEqual(['A->B', 'B->C']);
  });

  it('shrinks dense columns to stay inside a small content height', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({
      source: `S${i}`,
      target: `T${i}`,
      value: 1,
    }));
    expectFiniteInBounds(sankeySpec(rows, { nodePadding: 14 }), { x: 0, y: 0, width: 180, height: 40 });
  });
});

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number } {
  const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length
  };
}

describe('drawSankey — smoke', () => {
  it('renders and hit-tests a node', () => {
    const { ctx, calls } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 640,
      height: 400,
    } as unknown as Surface;

    const model = drawSankey(
      surface,
      sankeySpec([
        { source: 'A', target: 'B', value: 10 },
        { source: 'B', target: 'C', value: 5 },
      ]),
      resolveTheme('light'),
      { width: 640, height: 400 },
    );

    expect(calls()).toBeGreaterThan(0);
    expect(surface.overlay.textContent ?? '').toContain('A');
    expect(model).toBeTruthy();
    expect(model!.hitTest(26, 200)?.content.title).toBe('A');
    expect(model!.pick?.(26, 200)).toEqual({ kind: 'point', fields: ['source'], tuples: [['A']] });
  });

  it('focuses every flow through a hovered node behind a veil', () => {
    const surface = { marks: { ctx: fakeContext().ctx }, overlay: document.createElement('div'), width: 640, height: 400 } as unknown as Surface;
    const data = [
      { source: 'A', target: 'B', value: 10 },
      { source: 'B', target: 'C', value: 5 },
      { source: 'B', target: 'D', value: 5 },
      { source: 'E', target: 'D', value: 3 },
    ];
    const model = drawSankey(surface, sankeySpec(data), resolveTheme('light'), { width: 640, height: 400 })!;
    const graph = buildSankeyLayout(sankeySpec(data), palette, { x: 0, y: 0, width: 640, height: 400 });
    const b = graph.nodes.find((node) => node.name === 'B')!;
    const hover = model.hitTest((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    expect(hover?.content.title).toBe('B');
    const ictx = createCanvasStub();
    hover!.paint!(ictx.ctx, { focus: 1, glide: 1 });
    // One veil, three flows through B, and B plus its three neighbours repainted.
    expect(ictx.methodCalls('fillRect')).toBe(1);
    expect(ictx.methodCalls('fill')).toBe(3 + 4);

    const plain = drawSankey(surface, sankeySpec(data, { tooltip: { focus: false } }), resolveTheme('light'), { width: 640, height: 400 })!;
    const unfocused = createCanvasStub();
    plain.hitTest((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2)!.draw!(unfocused.ctx);
    expect(unfocused.methodCalls('fillRect')).toBe(0);
    expect(unfocused.methodCalls('stroke')).toBe(3);
  });

  it('reports feedback cycle links as omitted rows', () => {
    const { ctx } = fakeContext();
    const report = renderToContext(
      { marks: ctx, width: 640, height: 400 },
      sankeySpec([
        { source: 'A', target: 'B', value: 10 },
        { source: 'B', target: 'C', value: 5 },
        { source: 'C', target: 'B', value: 1 },
      ]),
    );

    expect(report.evidence.data.omittedRows).toBeGreaterThan(0);
  });

  it('places outer-column labels outward into asymmetric gutters', () => {
    const { ctx } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 640,
      height: 400,
    } as unknown as Surface;
    const spec = sankeySpec([
      { source: 'Source', target: 'Middle', value: 10 },
      { source: 'Middle', target: 'Sink', value: 8 },
    ]);

    drawSankey(surface, spec, resolveTheme('light'), { width: 640, height: 400 });

    const labels = [...surface.overlay.querySelectorAll('div')];
    const sourceLabel = labels.find((el) => el.textContent === 'Source');
    const middleLabel = labels.find((el) => el.textContent === 'Middle');
    const sinkLabel = labels.find((el) => el.textContent === 'Sink');

    expect(sourceLabel).toBeTruthy();
    expect(middleLabel).toBeTruthy();
    expect(sinkLabel).toBeTruthy();
    expect(sourceLabel!.style.transform).toBe('translate(-100%,-50%)');
    expect(sinkLabel!.style.transform).toBe('translateY(-50%)');
    expect(Number.parseFloat(sourceLabel!.style.left)).toBeLessThan(Number.parseFloat(middleLabel!.style.left));
    expect(Number.parseFloat(sinkLabel!.style.left)).toBeGreaterThan(Number.parseFloat(middleLabel!.style.left));
  });

  it('budgets and drops dense labels instead of drawing overlapping or off-canvas text', () => {
    const { ctx } = fakeContext();
    const labels = new LabelLedger();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      labels,
      width: 240,
      height: 160,
    } as unknown as Surface;
    const data = Array.from({ length: 20 }, (_, i) => ({
      source: i % 5 === 0 ? `S${i}` : `Very long source label ${i}`,
      target: i % 5 === 0 ? `T${i}` : `Very long target label ${i}`,
      value: 1,
    }));

    drawSankey(surface, sankeySpec(data), resolveTheme('light'), { width: 240, height: 160 });

    const records = labels.byRole('data-label');
    expect(records.length).toBeGreaterThan(0);
    expect(records.length).toBeLessThan(data.length * 4);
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

  it('paints links as outline-free source→target gradients, lifting pale hues to stay legible', () => {
    const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
    const gradients: Array<{ args: number[]; stops: Array<[number, string]> }> = [];
    (stub.ctx as unknown as Record<string, unknown>).createLinearGradient = (...args: number[]) => {
      const gradient = { args, stops: [] as Array<[number, string]> };
      gradients.push(gradient);
      return { addColorStop: (offset: number, color: string) => gradient.stops.push([offset, color]) };
    };
    // Default light palette order: A blue, B teal, C amber, D red — amber is pale on white.
    const report = renderToContext(
      { marks: stub.ctx, width: 640, height: 400 },
      sankeySpec([
        { source: 'A', target: 'B', value: 10 },
        { source: 'C', target: 'D', value: 6 },
        { source: 'B', target: 'D', value: 4 },
      ]),
    );

    expect(gradients).toHaveLength(3);
    for (const g of gradients) {
      expect(g.args[1]).toBe(0);
      expect(g.args[3]).toBe(0);
      expect(g.args[2]).toBeGreaterThan(g.args[0]);
      expect(g.stops[0][0]).toBe(0);
      expect(g.stops.at(-1)![0]).toBe(1);
    }
    const samples = report.evidence.colors.samples;
    expect(samples.some((paint) => paint.boundary)).toBe(false);
    const same = (a: string, b: string) => JSON.stringify(parseColor(a)) === JSON.stringify(parseColor(b));
    const amber = samples.find((paint) => same(paint.color, palette[2]) && paint.opacity < 1);
    expect(amber?.opacity).toBeGreaterThan(0.45);
    expect(report.diagnostics.map((d) => d.code)).not.toContain('low-contrast-mark');
  });
});
