// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FunnelSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { formatValue } from '../format';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawFunnel } from './funnel';
import { lerp, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Band {
  key: string;
  stage: { value: number; color: string };
  band: { top: number; bottom: number; topHalf: number; botHalf: number; cx: number };
  pct: number;
  emph: number;
  alpha: number;
}

const tokens = resolveTheme('light');
const size = { width: 600, height: 400 };

const funnel = (rows: Array<[string, number]>): FunnelSpec => ({
  type: 'funnel',
  data: rows.map(([stage, users]) => ({ stage, users })),
  encoding: { stage: { field: 'stage' }, value: { field: 'users' } },
});

const A = funnel([['Visited', 1000], ['Signed up', 420], ['Purchased', 180]]);
const B = funnel([['Visited', 800], ['Signed up', 600], ['Purchased', 90]]);

function surfaceWith(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
}

function draw(spec: FunnelSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = surfaceWith(stub);
  drawFunnel(surface, spec, tokens, size, context);
  return { surface, stub };
}

const bands = (surface: Surface): Band[] => morphFrameOf<Band[]>(surface, 'funnel')!;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: FunnelSpec, to: FunnelSpec, t: number, context: RenderContext = {}, fromContext?: RenderContext) {
  const source = draw(from, fromContext).surface;
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = surfaceWith(stub);
  drawFunnel(transientSurface(owner), to, tokens, size, { ...context, morphProgress: t, morphFrom: bands(source) });
  return { stub, owner, frame: bands(owner), from: bands(source), to: bands(draw(to, context).surface) };
}

describe('funnel update morph', () => {
  it('stashes one keyed band per stage, and nothing when no stage is positive', () => {
    expect(bands(draw(A).surface).map((band) => [band.key, band.alpha])).toEqual([['Visited', 1], ['Signed up', 1], ['Purchased', 1]]);
    expect(bands(draw(funnel([['A', 0]])).surface)).toEqual([]);
  });

  it('carries each stage from its band on screen to its new width, counting its labels', () => {
    const { frame, from, to, owner } = morphFrame(A, B, 0.5);
    expect(frame.map((band) => band.key)).toEqual(['Visited', 'Signed up', 'Purchased']);
    frame.forEach((band, i) => {
      for (const edge of ['top', 'bottom', 'topHalf', 'botHalf', 'cx'] as const) {
        expect(band.band[edge]).toBeCloseTo(lerp(from[i].band[edge], to[i].band[edge], 0.5));
      }
      expect(band.pct).toBeCloseTo(lerp(from[i].pct, to[i].pct, 0.5));
      expect(band.alpha).toBe(1);
    });
    // "Signed up" widens from 420/1000 to 600/800 of the first stage.
    expect(frame[1].band.topHalf).toBeGreaterThan(from[1].band.topHalf);
    expect(frame[1].band.topHalf).toBeLessThan(to[1].band.topHalf);
    expect(frame[0].stage.value).toBe(900);
    expect(owner.overlay.textContent).toContain(formatValue(900));
    expect(owner.overlay.textContent).toContain(formatValue(510));
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = bands(draw(A).surface);
    const still = draw(B).stub;
    expect(draw(B, { morphProgress: 1, morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(draw(B, { morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(draw(B, { morphProgress: 1, morphFrom: from }).stub.alphas()).toEqual(still.alphas());
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still.calls);
  });

  it('grows a new stage out of its midline and collapses a removed one, fading both', () => {
    const wider = funnel([['Visited', 1000], ['Trial', 700], ['Signed up', 420], ['Purchased', 180]]);
    const grow = morphFrame(A, wider, 0.25);
    const trial = grow.frame.find((band) => band.key === 'Trial')!;
    const final = grow.to.find((band) => band.key === 'Trial')!;
    expect(trial.alpha).toBeCloseTo(0.25);
    expect(trial.band.bottom - trial.band.top).toBeCloseTo((final.band.bottom - final.band.top) * 0.25);
    expect((trial.band.top + trial.band.bottom) / 2).toBeCloseTo((final.band.top + final.band.bottom) / 2);
    expect(grow.stub.alphas()).toContain(0.25);

    const shrink = morphFrame(wider, A, 0.25);
    // The leaving stage paints first, beneath the rest, and is stashed with them.
    expect(shrink.frame.map((band) => band.key)).toEqual(['Trial', 'Visited', 'Signed up', 'Purchased']);
    const source = shrink.from.find((band) => band.key === 'Trial')!;
    expect(shrink.frame[0].alpha).toBeCloseTo(0.75);
    expect(shrink.frame[0].band.bottom - shrink.frame[0].band.top).toBeCloseTo((source.band.bottom - source.band.top) * 0.75);
  });

  it('hands labels over halfway: arrivals gain theirs, leavers hold theirs until half collapsed', () => {
    const wider = funnel([['Visited', 1000], ['Trial', 700], ['Signed up', 420], ['Purchased', 180]]);
    const label = (from: FunnelSpec, to: FunnelSpec, t: number) => morphFrame(from, to, t).owner.overlay.textContent;
    expect(label(A, wider, 0.25)).not.toContain('Trial');
    expect(label(A, wider, 0.75)).toContain('Trial');
    expect(label(wider, A, 0.25)).toContain('Trial');
    expect(label(wider, A, 0.75)).not.toContain('Trial');
  });

  it('fades a highlight change instead of snapping it', () => {
    const dim: RenderContext = { emphasis: { match: (row) => row.stage === 'Visited', dim: 0.2 } };
    const { frame, stub } = morphFrame(A, A, 0.5, dim);
    expect(frame.map((band) => band.emph)).toEqual([1, 0.6, 0.6]);
    expect(stub.alphas()).toContain(0.6);
  });

  it('collapses every stage away when an update leaves none positive', () => {
    const { frame, stub } = morphFrame(A, funnel([['Visited', 0]]), 0.5);
    expect(frame.map((band) => [band.key, band.alpha])).toEqual([['Visited', 0.5], ['Signed up', 0.5], ['Purchased', 0.5]]);
    expect(stub.methodCalls('fill')).toBe(3);
  });

  it('stashes the frame on screen so an interrupted morph continues from it', () => {
    const { frame } = morphFrame(A, B, 0.5);
    const owner = surfaceWith(createCanvasStub());
    drawFunnel(transientSurface(owner), A, tokens, size, { morphProgress: 0, morphFrom: frame });
    expect(bands(owner).map((band) => band.band)).toEqual(frame.map((band) => band.band));
  });
});
