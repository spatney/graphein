// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GanttSpec } from '../spec/types';
import type { Rect } from '../types';
import type { Surface } from '../render/surface';
import { resolveTheme } from '../theme';
import { LabelLedger } from '../render/labelLedger';
import { transientSurface } from '../render/transient';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawGantt } from './gantt';
import { lerp, lerpRect, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Mark {
  key: string;
  milestone: boolean;
  rect: Rect;
  progress: number;
  text: string;
  emph: number;
  alpha: number;
}

interface Frame {
  marks: Mark[];
  bands: Array<{ key: string; rect: Rect; alpha: number }>;
}

const tokens = resolveTheme('light');
const size = { width: 640, height: 400 };

const gantt = (rows: Array<[string, string, string, number?]>): GanttSpec => ({
  type: 'gantt',
  data: rows.map(([task, start, end, done]) => ({ task, start, end, ...(done === undefined ? {} : { done }) })),
  encoding: { task: { field: 'task' }, start: { field: 'start' }, end: { field: 'end' }, progress: { field: 'done' } },
});

const A = gantt([
  ['Research', '2024-01-02', '2024-01-19', 1],
  ['Design', '2024-01-15', '2024-02-09', 0.5],
  ['Launch', '2024-03-20', '2024-03-20'],
]);
const B = gantt([
  ['Research', '2024-01-02', '2024-01-26', 1],
  ['Design', '2024-01-22', '2024-02-20', 0.9],
  ['Launch', '2024-03-27', '2024-03-27'],
]);

function surfaceWith(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), labels: new LabelLedger(), width: size.width, height: size.height } as unknown as Surface;
}

function stubbed(): CanvasStub {
  return createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
}

function draw(spec: GanttSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = stubbed();
  const surface = surfaceWith(stub);
  drawGantt(surface, spec, tokens, size, context);
  return { surface, stub };
}

const frameOf = (surface: Surface): Frame => morphFrameOf<Frame>(surface, 'gantt')!;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: GanttSpec, to: GanttSpec, t: number, context: RenderContext = {}) {
  const source = frameOf(draw(from, context.emphasis ? {} : context).surface);
  const stub = stubbed();
  const owner = surfaceWith(stub);
  drawGantt(transientSurface(owner), to, tokens, size, { ...context, morphProgress: t, morphFrom: source });
  return { stub, owner, frame: frameOf(owner), from: source, to: frameOf(draw(to, context).surface) };
}

const mark = (frame: Frame, key: string): Mark => frame.marks.find((item) => item.key === key)!;
const texts = (surface: Surface): string[] => [...surface.overlay.querySelectorAll('div')].map((el) => el.textContent ?? '');
const close = (a: Rect, b: Rect) => {
  expect(a.x).toBeCloseTo(b.x);
  expect(a.y).toBeCloseTo(b.y);
  expect(a.width).toBeCloseTo(b.width);
  expect(a.height).toBeCloseTo(b.height);
};

describe('gantt update morph', () => {
  it('stashes keyed bars (then milestones) and lane bands as drawn', () => {
    const frame = frameOf(draw(A).surface);
    expect(frame.marks.map((item) => [item.key, item.milestone])).toEqual([['Research', false], ['Design', false], ['Launch', true]]);
    expect(frame.bands.map((band) => band.key)).toEqual(['band:1']);
  });

  it('carries each bar from its place on screen to its new extent, translating rather than cross-fading', () => {
    const { frame, from, to } = morphFrame(A, B, 0.5);
    for (const key of ['Research', 'Design', 'Launch']) {
      close(mark(frame, key).rect, lerpRect(mark(from, key).rect, mark(to, key).rect, 0.5));
      expect(mark(frame, key).alpha).toBe(1);
    }
    expect(mark(frame, 'Design').progress).toBeCloseTo(lerp(0.5, 0.9, 0.5));
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = frameOf(draw(A).surface);
    const still = draw(B).stub.calls;
    expect(draw(B, { morphProgress: 1, morphFrom: from }).stub.calls).toEqual(still);
    expect(draw(B, { morphFrom: from }).stub.calls).toEqual(still);
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still);
  });

  it('grows new tasks out of their start and shrinks removed ones back into theirs, fading both', () => {
    const more = gantt([
      ['Research', '2024-01-02', '2024-01-19', 1],
      ['Design', '2024-01-15', '2024-02-09', 0.5],
      ['Build', '2024-02-01', '2024-03-15', 0.2],
      ['Launch', '2024-03-20', '2024-03-20'],
    ]);
    const grow = morphFrame(A, more, 0.25);
    const build = mark(grow.frame, 'Build');
    const final = mark(grow.to, 'Build');
    expect(build.rect.x).toBeCloseTo(final.rect.x);
    expect(build.rect.width).toBeCloseTo(final.rect.width * 0.25);
    expect(build.alpha).toBeCloseTo(0.25);
    expect(grow.stub.alphas()).toContain(0.25);
    expect(texts(grow.owner)).not.toContain('20%');

    const shrink = morphFrame(more, A, 0.25);
    // The leaving bar paints first, beneath the persisting ones.
    expect(shrink.frame.marks[0].key).toBe('Build');
    const leaving = shrink.frame.marks[0];
    const was = mark(shrink.from, 'Build');
    expect(leaving.rect.x).toBeCloseTo(was.rect.x);
    expect(leaving.rect.width).toBeCloseTo(was.rect.width * 0.75);
    expect(leaving.alpha).toBeCloseTo(0.75);
    // Its label holds until it is half faded.
    expect(texts(shrink.owner)).toContain('20%');
    expect(texts(morphFrame(more, A, 0.75).owner)).not.toContain('20%');
  });

  it('pairs repeated tasks by occurrence', () => {
    const twice = gantt([
      ['QA', '2024-01-01', '2024-01-05'],
      ['QA', '2024-02-01', '2024-02-05'],
    ]);
    const moved = gantt([
      ['QA', '2024-01-03', '2024-01-07'],
      ['QA', '2024-02-03', '2024-02-09'],
    ]);
    const { frame, from, to } = morphFrame(twice, moved, 0.5);
    expect(frame.marks).toHaveLength(2);
    frame.marks.forEach((item, i) => close(item.rect, lerpRect(from.marks[i].rect, to.marks[i].rect, 0.5)));
  });

  it('fades a highlight change instead of snapping it', () => {
    const dim: RenderContext = { emphasis: { match: (row) => row.task === 'Research', dim: 0.2 } };
    const { frame, stub } = morphFrame(A, A, 0.5, dim);
    expect(frame.marks.map((item) => item.emph)).toEqual([1, 0.6, 0.6]);
    expect(stub.alphas()).toContain(0.6);
  });

  it('fades every task out when an update leaves no drawable rows', () => {
    const { frame, stub } = morphFrame(A, gantt([]), 0.5);
    expect(frame.marks.map((item) => [item.key, item.alpha])).toEqual([['Research', 0.5], ['Design', 0.5], ['Launch', 0.5]]);
    expect(stub.alphas()).toContain(0.5);
  });

  it('stashes the frame on screen so an interrupted morph continues from it', () => {
    const { frame } = morphFrame(A, B, 0.5);
    const owner = surfaceWith(stubbed());
    drawGantt(transientSurface(owner), A, tokens, size, { morphProgress: 0, morphFrom: frame });
    frameOf(owner).marks.forEach((item, i) => close(item.rect, frame.marks[i].rect));
  });
});
