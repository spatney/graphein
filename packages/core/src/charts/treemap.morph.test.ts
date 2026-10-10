// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TreemapSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import type { Datum } from '../types';
import { LabelLedger } from '../render/labelLedger';
import { rgbaToCss, sequential } from '../color';
import { resolveTheme } from '../theme';
import { drawTreemap } from './treemap';
import { morphFrameOf } from './morphFrame';
import type { RenderContext } from './index';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

interface Box { x0: number; y0: number; x1: number; y1: number }
interface Paint extends Box { fill: string; alpha: number }

const SIZE = { width: 640, height: 400 };
const tokens = resolveTheme('light');

/** Draw on a recording surface, collecting every filled tile (color, alpha, bounds), the labels and the call log. */
function draw(spec: TreemapSpec, context?: RenderContext) {
  const fills: Paint[] = [];
  const log: unknown[] = [];
  let points: number[][] = [];
  const stub = createCanvasStub({
    ...SIZE,
    measure: (text) => String(text).length * 6,
    onCall(name, args, state) {
      log.push([name, ...args]);
      const n = args as number[];
      if (name === 'beginPath') points = [];
      if (name === 'moveTo' || name === 'lineTo') points.push([n[0], n[1]]);
      if (name === 'quadraticCurveTo') points.push([n[0], n[1]], [n[2], n[3]]);
      if (name === 'fill' && points.length) {
        const xs = points.map((p) => p[0]);
        const ys = points.map((p) => p[1]);
        fills.push({
          fill: String(state.fillStyle), alpha: Number(state.globalAlpha),
          x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys),
        });
      }
    },
    onSet: (name, value) => log.push(['=', name, value]),
  });
  const labels = new LabelLedger();
  const overlay = document.createElement('div');
  const surface = { ...SIZE, marks: { ctx: stub.ctx }, overlay, labels } as unknown as Surface;
  drawTreemap(surface, spec, tokens, SIZE, context);
  const texts = [...overlay.children].map((el) => el.textContent ?? '');
  return { fills, log, labels, texts, html: overlay.innerHTML, frame: morphFrameOf<{ tiles: unknown[]; groups: unknown[] }>(surface, 'treemap') };
}

const spec = (data: Datum[], over: Partial<TreemapSpec> = {}): TreemapSpec => ({
  type: 'treemap',
  data,
  encoding: { category: { field: 'category' }, value: { field: 'value' } },
  ...over,
});

const before = spec([{ category: 'A', value: 60 }, { category: 'B', value: 40 }, { category: 'C', value: 25 }]);
const after = spec([{ category: 'A', value: 36 }, { category: 'B', value: 58 }, { category: 'C', value: 20 }]);

const mid = (from: unknown, t = 0.5): RenderContext => ({ morphProgress: t, morphFrom: from });
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Box, b: Box, t: number): Box => ({ x0: lerp(a.x0, b.x0, t), y0: lerp(a.y0, b.y0, t), x1: lerp(a.x1, b.x1, t), y1: lerp(a.y1, b.y1, t) });
/** `box` scaled by `k` about its center. */
const scaled = (box: Box, k: number): Box => {
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  return { x0: cx - ((box.x1 - box.x0) * k) / 2, y0: cy - ((box.y1 - box.y0) * k) / 2, x1: cx + ((box.x1 - box.x0) * k) / 2, y1: cy + ((box.y1 - box.y0) * k) / 2 };
};
function expectBox(actual: Box, expected: Box): void {
  expect(actual.x0).toBeCloseTo(expected.x0, 6);
  expect(actual.y0).toBeCloseTo(expected.y0, 6);
  expect(actual.x1).toBeCloseTo(expected.x1, 6);
  expect(actual.y1).toBeCloseTo(expected.y1, 6);
}

describe('drawTreemap — update morph', () => {
  it('stashes its tiles keyed by category (and group)', () => {
    const { frame } = draw(before);
    expect(frame?.tiles).toHaveLength(3);
    expect(frame?.tiles[0]).toMatchObject({ key: 'A', alpha: 1, tile: { value: 60, alpha: 1 } });
    expect(frame?.groups).toEqual([]);
  });

  it('slides and resizes tiles between the two layouts', () => {
    const a = draw(before);
    const b = draw(after);
    const m = draw(after, mid(a.frame));
    expect(m.fills).toHaveLength(3);
    m.fills.forEach((paint, i) => {
      expectBox(paint, between(a.fills[i], b.fills[i], 0.5));
      expect(paint.alpha).toBe(1);
    });
    expect(m.fills[0]).not.toMatchObject({ x1: b.fills[0].x1, y1: b.fills[0].y1 });
  });

  it('counts tile values toward their new totals', () => {
    const a = draw(before);
    expect(draw(after, mid(a.frame)).texts).toEqual(expect.arrayContaining(['48', '49', '23']));
  });

  it('grows arriving tiles out of their centers and shrinks leaving ones beneath the rest', () => {
    const a = draw(before);
    const next = spec([{ category: 'A', value: 60 }, { category: 'B', value: 40 }, { category: 'D', value: 30 }]);
    const b = draw(next);
    const m = draw(next, mid(a.frame));
    expect(m.fills.map((paint) => paint.alpha)).toEqual([0.5, 1, 1, 0.5]);
    expectBox(m.fills[0], scaled(a.fills[2], 0.5));
    expectBox(m.fills[3], scaled(b.fills[2], 0.5));
    // Labels wait until a tile is mostly there.
    expect(draw(next, mid(a.frame, 0.25)).texts).not.toContain('D');
    expect(draw(next, mid(a.frame, 0.75)).texts).toContain('D');
  });

  it('carries group headers with their groups', () => {
    const rows = [
      { group: 'Compute', category: 'API', value: 148 },
      { group: 'Compute', category: 'Batch', value: 92 },
      { group: 'Storage', category: 'Warehouse', value: 104 },
      { group: 'Network', category: 'CDN', value: 58 },
    ];
    const encoding = { group: { field: 'group' }, category: { field: 'category' }, value: { field: 'value' } };
    const first = spec(rows, { encoding });
    const second = spec(rows.map((row) => (row.group === 'Compute' ? { ...row, value: row.value / 4 } : row)), { encoding });
    const a = draw(first);
    const b = draw(second);
    const m = draw(second, mid(a.frame));
    const header = (run: ReturnType<typeof draw>) => run.labels.records.find((label) => label.fullText === 'Network')!.box;
    expect(header(m).x).toBeCloseTo(lerp(header(a).x, header(b).x, 0.5), 6);
    expect(header(m).y).toBeCloseTo(lerp(header(a).y, header(b).y, 0.5), 6);
    expect(header(a)).not.toEqual(header(b));
    expect(m.frame?.groups.map((group) => (group as { key: string }).key)).toEqual(['Compute', 'Storage', 'Network']);
  });

  it('carries quantitative tile colors along the ramp', () => {
    const encoding = { category: { field: 'category' }, value: { field: 'value' }, color: { field: 'growth', type: 'quantitative' as const } };
    const colored = (lo: number, hi: number) => spec([{ category: 'A', value: 60, growth: lo }, { category: 'B', value: 40, growth: hi }], { encoding });
    const a = draw(colored(0, 10));
    const m = draw(colored(10, 0), mid(a.frame));
    const midTone = rgbaToCss(sequential('teal')(0.5));
    expect(m.fills.map((paint) => paint.fill)).toEqual([midTone, midTone]);
  });

  it('fades a changed highlight rather than snapping', () => {
    const a = draw(before);
    const emphasis = { match: (row: Datum) => row.category === 'B', dim: 0.2 };
    expect(draw(before, { ...mid(a.frame), emphasis }).fills.map((paint) => paint.alpha)).toEqual([0.6, 1, 0.6]);
  });

  it('paints exactly the static frame at t = 1 or without a morph source', () => {
    const a = draw(before);
    const b = draw(after);
    const settled = draw(after, mid(a.frame, 1));
    expect(settled.log).toEqual(b.log);
    expect(settled.html).toEqual(b.html);
    expect(draw(after, { morphProgress: 0.5 }).log).toEqual(b.log);
  });

  it('shrinks the tiles on screen away when no values remain, and stashes nothing to morph from', () => {
    const a = draw(before);
    const empty = spec([{ category: 'A', value: 0 }]);
    const m = draw(empty, mid(a.frame));
    expect(m.fills.map((paint) => paint.alpha)).toEqual([0.5, 0.5, 0.5]);
    m.fills.forEach((paint, i) => expectBox(paint, scaled(a.fills[i], 0.5)));
    expect(draw(empty).frame).toEqual({ tiles: [], groups: [] });
  });
});
