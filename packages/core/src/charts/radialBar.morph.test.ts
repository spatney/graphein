// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RadialBarSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawRadialBar, type RadialBarMark } from './radialBar';
import { lerp, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

const tokens = resolveTheme('light');
const size = { width: 600, height: 400 };

const goals = (rows: Array<[string, number]>, extra: Partial<RadialBarSpec> = {}): RadialBarSpec => ({
  type: 'radialBar',
  data: rows.map(([goal, pct]) => ({ goal, pct })),
  encoding: { category: { field: 'goal' }, value: { field: 'pct' } },
  max: 100,
  ...extra,
});

const A = goals([['Revenue', 82], ['Pipeline', 64], ['Retention', 91]]);
const B = goals([['Revenue', 40], ['Pipeline', 88], ['Retention', 55]]);

function surfaceWith(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
}

function draw(spec: RadialBarSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = surfaceWith(stub);
  drawRadialBar(surface, spec, tokens, size, context);
  return { surface, stub };
}

const marks = (surface: Surface): RadialBarMark[] => morphFrameOf<RadialBarMark[]>(surface, 'radialBar')!;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: RadialBarSpec, to: RadialBarSpec, t: number, context: RenderContext = {}, fromContext?: RenderContext) {
  const source = draw(from, fromContext).surface;
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = surfaceWith(stub);
  drawRadialBar(transientSurface(owner), to, tokens, size, { ...context, morphProgress: t, morphFrom: marks(source) });
  return { stub, owner, frame: marks(owner), from: marks(source), to: marks(draw(to, context).surface) };
}

describe('radial bar update morph', () => {
  it('stashes one keyed mark per category, and nothing without usable values', () => {
    expect(marks(draw(A).surface).map((mark) => [mark.key, mark.alpha])).toEqual([['Revenue', 1], ['Pipeline', 1], ['Retention', 1]]);
    expect(marks(draw(goals([['Revenue', -1]])).surface)).toEqual([]);
  });

  it('carries each arc from its length on screen to its new value, counting its label', () => {
    const { frame, from, to, owner } = morphFrame(A, B, 0.5);
    expect(frame.map((mark) => mark.key)).toEqual(['Revenue', 'Pipeline', 'Retention']);
    frame.forEach((mark, i) => {
      expect(mark.arc.end).toBeCloseTo(lerp(from[i].arc.end, to[i].arc.end, 0.5));
      expect(mark.track.outer).toBeCloseTo(lerp(from[i].track.outer, to[i].track.outer, 0.5));
      expect(mark.alpha).toBe(1);
    });
    // Revenue shrinks from 82 toward 40 (the arc never cross-fades).
    expect(frame[0].arc.end).toBeLessThan(from[0].arc.end);
    expect(frame[0].arc.end).toBeGreaterThan(to[0].arc.end);
    expect(frame[0].value).toBe(61);
    expect(owner.overlay.textContent).toContain('61');
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = marks(draw(A).surface);
    const still = draw(B).stub;
    expect(draw(B, { morphProgress: 1, morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(draw(B, { morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(draw(B, { morphProgress: 1, morphFrom: from }).stub.alphas()).toEqual(still.alphas());
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still.calls);
  });

  it('re-spaces the tracks and sweeps a new category in from zero, fading it', () => {
    const wider = goals([['Revenue', 82], ['NPS', 70], ['Pipeline', 64], ['Retention', 91]]);
    const grow = morphFrame(A, wider, 0.25);
    expect(grow.frame.map((mark) => mark.key)).toEqual(['Revenue', 'NPS', 'Pipeline', 'Retention']);
    const nps = grow.frame[1];
    const final = grow.to[1];
    expect(nps.alpha).toBeCloseTo(0.25);
    expect(nps.arc.start).toBe(0);
    expect(nps.arc.end).toBeCloseTo(final.arc.end * 0.25);
    // Its ring opens about its final radius as the neighbours make room.
    const thickness = (mark: RadialBarMark) => mark.track.outer - mark.track.inner;
    expect(thickness(nps)).toBeCloseTo(thickness(final) * 0.25);
    expect((nps.track.inner + nps.track.outer) / 2).toBeCloseTo((final.track.inner + final.track.outer) / 2);
    expect(grow.stub.alphas()).toContain(0.25);
    // Existing tracks slide toward their new, tighter spacing.
    const pipelineFrom = grow.from.find((mark) => mark.key === 'Pipeline')!;
    const pipelineTo = grow.to.find((mark) => mark.key === 'Pipeline')!;
    expect(grow.frame[2].track.outer).toBeCloseTo(lerp(pipelineFrom.track.outer, pipelineTo.track.outer, 0.25));
  });

  it('shrinks a removed category away beneath the rest', () => {
    const wider = goals([['Revenue', 82], ['NPS', 70], ['Pipeline', 64], ['Retention', 91]]);
    const shrink = morphFrame(wider, A, 0.25);
    expect(shrink.frame.map((mark) => mark.key)).toEqual(['NPS', 'Revenue', 'Pipeline', 'Retention']);
    const source = shrink.from.find((mark) => mark.key === 'NPS')!;
    expect(shrink.frame[0].alpha).toBeCloseTo(0.75);
    expect(shrink.frame[0].arc.end).toBeCloseTo(source.arc.end * 0.75);
    // Its ring closes as it leaves, so the arcs sliding into the gap never overlap it.
    expect(shrink.frame[0].track.outer - shrink.frame[0].track.inner).toBeCloseTo((source.track.outer - source.track.inner) * 0.75);
  });

  it('drops the overflow chevron from an arc in transit', () => {
    const over = goals([['Revenue', 82], ['Booked', 150]]);
    const leaving = morphFrame(over, goals([['Revenue', 82]]), 0.3).frame.find((mark) => mark.key === 'Booked')!;
    expect(leaving.over).toBe(0);
    const arriving = morphFrame(goals([['Revenue', 82]]), over, 0.7).frame.find((mark) => mark.key === 'Booked')!;
    expect(arriving.over).toBe(0);
    expect(marks(draw(over).surface)[1].over).toBe(1);
  });

  it('hands labels over halfway: arrivals gain theirs, leavers hold theirs until half gone', () => {
    const wider = goals([['Revenue', 82], ['NPS', 70], ['Pipeline', 64], ['Retention', 91]]);
    const label = (from: RadialBarSpec, to: RadialBarSpec, t: number) => morphFrame(from, to, t).owner.overlay.textContent;
    expect(label(A, wider, 0.25)).not.toContain('NPS');
    expect(label(A, wider, 0.75)).toContain('NPS');
    expect(label(wider, A, 0.25)).toContain('NPS');
    expect(label(wider, A, 0.75)).not.toContain('NPS');
  });

  it('fades a highlight change instead of snapping it', () => {
    const dim: RenderContext = { emphasis: { match: (row) => row.goal === 'Revenue', dim: 0.2 } };
    const { frame, stub } = morphFrame(A, A, 0.5, dim);
    expect(frame.map((mark) => mark.emph)).toEqual([1, 0.6, 0.6]);
    expect(stub.alphas()).toContain(0.6);
  });

  it('blends colors and the overflow flag when a category passes max', () => {
    const over = goals([['Revenue', 140], ['Pipeline', 64], ['Retention', 91]], { palette: ['#ff0000', '#00ff00', '#0000ff'] });
    const { frame } = morphFrame(A, over, 0.5);
    expect(frame[0].over).toBeCloseTo(0.5);
    const recolor = morphFrame(A, { ...A, palette: ['#000000', '#00ff00', '#0000ff'] }, 0.5).frame[0].color;
    expect(recolor).not.toBe(marks(draw(A).surface)[0].color);
  });

  it('collapses every arc away when an update leaves no usable values', () => {
    const { frame, stub, owner } = morphFrame(A, goals([['Revenue', -5]]), 0.5);
    expect(frame.map((mark) => [mark.key, mark.alpha])).toEqual([['Revenue', 0.5], ['Pipeline', 0.5], ['Retention', 0.5]]);
    // Three faded tracks and three shrinking arcs, under the empty-state message.
    expect(stub.methodCalls('fill')).toBe(6);
    expect(owner.overlay.textContent).toContain('No usable values');
  });

  it('grows new polar wedges out of the hole and slides existing ones to their new angles', () => {
    const rose = (rows: Array<[string, number]>) => goals(rows, { layout: 'polar' });
    const { frame, from, to } = morphFrame(rose([['N', 40], ['E', 80]]), rose([['N', 40], ['E', 80], ['S', 60]]), 0.5);
    const south = frame.find((mark) => mark.key === 'S')!;
    const finalSouth = to.find((mark) => mark.key === 'S')!;
    expect(south.arc.inner).toBeCloseTo(finalSouth.arc.inner);
    expect(south.arc.outer).toBeCloseTo(lerp(finalSouth.arc.inner, finalSouth.arc.outer, 0.5));
    // The new slot widens about its final mid-angle while the others slide over.
    expect(south.track.end - south.track.start).toBeCloseTo((finalSouth.track.end - finalSouth.track.start) * 0.5);
    expect((south.track.start + south.track.end) / 2).toBeCloseTo((finalSouth.track.start + finalSouth.track.end) / 2);
    const east = frame.find((mark) => mark.key === 'E')!;
    expect(east.track.start).toBeCloseTo(lerp(from[1].track.start, to[1].track.start, 0.5));
  });

  it('stashes the frame on screen so an interrupted morph continues from it', () => {
    const { frame } = morphFrame(A, B, 0.5);
    const owner = surfaceWith(createCanvasStub());
    drawRadialBar(transientSurface(owner), A, tokens, size, { morphProgress: 0, morphFrom: frame });
    expect(marks(owner).map((mark) => mark.arc)).toEqual(frame.map((mark) => mark.arc));
  });
});
