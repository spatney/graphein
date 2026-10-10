// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DumbbellSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { LabelLedger } from '../render/labelLedger';
import { transientSurface } from '../render/transient';
import { formatNumber } from '../format';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawDumbbell } from './dumbbell';
import { lerp, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Dot {
  key: string;
  x: number;
  value: number;
  alpha: number;
}

interface Row {
  key: string;
  y: number;
  dots: Dot[];
  r: number;
  emph: number;
  alpha: number;
}

const tokens = resolveTheme('light');
const size = { width: 640, height: 400 };

const dumbbell = (rows: Array<[string, string, number]>, over: Partial<DumbbellSpec> = {}): DumbbellSpec => ({
  type: 'dumbbell',
  data: rows.map(([category, group, value]) => ({ category, group, value })),
  encoding: { category: { field: 'category' }, value: { field: 'value' }, group: { field: 'group' } },
  labels: true,
  ...over,
});

const A = dumbbell([['A', 'Before', 42], ['A', 'After', 58], ['B', 'Before', 35], ['B', 'After', 46]]);
const B = dumbbell([['A', 'Before', 26], ['A', 'After', 84], ['B', 'Before', 27], ['B', 'After', 58]]);

function surfaceWith(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), labels: new LabelLedger(), width: size.width, height: size.height } as unknown as Surface;
}

function draw(spec: DumbbellSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = surfaceWith(stub);
  drawDumbbell(surface, spec, tokens, size, context);
  return { surface, stub };
}

const rows = (surface: Surface): Row[] => morphFrameOf<Row[]>(surface, 'dumbbell')!;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: DumbbellSpec, to: DumbbellSpec, t: number, context: RenderContext = {}) {
  const source = draw(from).surface;
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = surfaceWith(stub);
  drawDumbbell(transientSurface(owner), to, tokens, size, { ...context, morphProgress: t, morphFrom: rows(source) });
  return { stub, owner, frame: rows(owner), from: rows(source), to: rows(draw(to, context).surface) };
}

const row = (items: readonly Row[], key: string): Row => items.find((item) => item.key === key)!;
const dot = (item: Row, key: string): Dot => item.dots.find((d) => d.key === key)!;
const texts = (surface: Surface): string[] => [...surface.overlay.querySelectorAll('div')].map((el) => el.textContent ?? '');

describe('dumbbell update morph', () => {
  it('stashes rows by category with their dots keyed by group, left to right', () => {
    expect(rows(draw(A).surface).map((item) => [item.key, item.dots.map((d) => d.key)])).toEqual([
      ['A', ['Before', 'After']],
      ['B', ['Before', 'After']],
    ]);
    expect(rows(draw(dumbbell([])).surface)).toEqual([]);
  });

  it('carries each dot from its place on screen to its new value, counting its label', () => {
    const { frame, from, to, owner } = morphFrame(A, B, 0.5);
    for (const item of frame) {
      for (const d of item.dots) {
        expect(d.x).toBeCloseTo(lerp(dot(row(from, item.key), d.key).x, dot(row(to, item.key), d.key).x, 0.5));
        expect(d.alpha).toBe(1);
      }
    }
    expect(row(frame, 'A').dots.map((d) => d.value)).toEqual([34, 71]);
    expect(texts(owner)).toEqual(expect.arrayContaining([formatNumber(34, ','), formatNumber(71, ',')]));
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = rows(draw(A).surface);
    const still = draw(B).stub;
    expect(draw(B, { morphProgress: 1, morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(draw(B, { morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still.calls);
  });

  it('glides reordered rows to their new slots', () => {
    const sorted = { ...B, sort: 'descending' } as DumbbellSpec;
    const { frame, from, to } = morphFrame({ ...A, sort: 'descending' } as DumbbellSpec, sorted, 0.5);
    // Sorted by the first group: A leads before (42 vs 35), B after (27 vs 26).
    expect(from.map((item) => item.key)).toEqual(['A', 'B']);
    expect(to.map((item) => item.key)).toEqual(['B', 'A']);
    for (const item of frame) expect(item.y).toBeCloseTo(lerp(row(from, item.key).y, row(to, item.key).y, 0.5));
  });

  it('fades new rows in at their slot and removed ones out beneath, resizing the rest', () => {
    const more = dumbbell([...A.data!.map((r) => [r.category, r.group, r.value] as [string, string, number]), ['C', 'Before', 30], ['C', 'After', 50]]);
    const grow = morphFrame(A, more, 0.25);
    const c = row(grow.frame, 'C');
    expect(c.alpha).toBeCloseTo(0.25);
    expect(c.y).toBeCloseTo(row(grow.to, 'C').y);
    expect(row(grow.frame, 'A').r).toBeCloseTo(lerp(row(grow.from, 'A').r, row(grow.to, 'A').r, 0.25));
    expect(grow.stub.alphas()).toContain(0.25);
    expect(texts(grow.owner)).not.toContain('C');

    const shrink = morphFrame(more, A, 0.25);
    expect(shrink.frame.map((item) => item.key)).toEqual(['C', 'A', 'B']);
    expect(shrink.frame[0].alpha).toBeCloseTo(0.75);
    // A leaving row holds its label until half faded.
    expect(texts(shrink.owner)).toContain('C');
    expect(texts(morphFrame(more, A, 0.75).owner)).not.toContain('C');
  });

  it('slides a new group out of the old connector and a removed one into the new connector', () => {
    const target = dumbbell([...A.data!.map((r) => [r.category, r.group, r.value] as [string, string, number]), ['A', 'Target', 90]]);
    const grow = morphFrame(A, target, 0);
    const oldRight = Math.max(...row(grow.from, 'A').dots.map((d) => d.x));
    expect(dot(row(grow.frame, 'A'), 'Target').x).toBeCloseTo(oldRight);
    expect(dot(row(grow.frame, 'A'), 'Target').alpha).toBe(0);

    const half = morphFrame(A, target, 0.5);
    const final = dot(row(half.to, 'A'), 'Target');
    expect(dot(row(half.frame, 'A'), 'Target').x).toBeCloseTo(lerp(oldRight, final.x, 0.5));
    expect(half.stub.alphas()).toContain(0.5);

    const shrink = morphFrame(target, A, 1 - 1e-9);
    const newRight = Math.max(...row(shrink.to, 'A').dots.map((d) => d.x));
    expect(dot(row(shrink.frame, 'A'), 'Target').x).toBeCloseTo(newRight);
  });

  it('fades a highlight change instead of snapping it', () => {
    const dim: RenderContext = { emphasis: { match: (r) => r.category === 'A', dim: 0.2 } };
    const { frame, stub } = morphFrame(A, A, 0.5, dim);
    expect(frame.map((item) => item.emph)).toEqual([1, 0.6]);
    expect(stub.alphas()).toContain(0.6);
  });

  it('fades every row out when an update leaves no values', () => {
    const { frame, stub } = morphFrame(A, dumbbell([]), 0.5);
    expect(frame.map((item) => [item.key, item.alpha])).toEqual([['A', 0.5], ['B', 0.5]]);
    expect(stub.methodCalls('arc')).toBe(4);
  });

  it('stashes the frame on screen so an interrupted morph continues from it', () => {
    const { frame } = morphFrame(A, B, 0.5);
    const owner = surfaceWith(createCanvasStub());
    drawDumbbell(transientSurface(owner), A, tokens, size, { morphProgress: 0, morphFrom: frame });
    expect(rows(owner).map((item) => item.dots.map((d) => d.x))).toEqual(frame.map((item) => item.dots.map((d) => d.x)));
  });
});
