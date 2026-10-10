// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HistogramSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawHistogram } from './histogram';
import { lerpRect, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Bar {
  key: string;
  rect: { x: number; y: number; width: number; height: number };
  alpha: number;
}

const tokens = resolveTheme('light');
const size = { width: 600, height: 400 };

const hist = (values: number[], extent: [number, number] = [0, 4]): HistogramSpec => ({
  type: 'histogram',
  data: values.map((v) => ({ v })),
  encoding: { x: { field: 'v' } },
  bin: { step: 1, extent, nice: false },
});

// Same bin edges and y-domain (max count 3), different counts per bin.
const A = hist([0.5, 1.5, 1.5, 2.5, 2.5, 2.5, 3.5]);
const B = hist([0.5, 0.5, 0.5, 1.5, 2.5, 3.5, 3.5]);

function draw(spec: HistogramSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
  drawHistogram(surface, spec, tokens, size, context);
  return { surface, stub };
}

const bars = (surface: Surface): Bar[] => morphFrameOf<Bar[]>(surface, 'histogram')!;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: HistogramSpec, to: HistogramSpec, t: number) {
  const source = draw(from).surface;
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
  drawHistogram(transientSurface(owner), to, tokens, size, { morphProgress: t, morphFrom: bars(source) });
  return { stub, frame: bars(owner), from: bars(source), to: bars(draw(to).surface) };
}

describe('histogram update morph', () => {
  it('stashes one keyed bar per bin, including empty bins', () => {
    const empty = bars(draw(hist([0.5, 3.5])).surface);
    expect(empty.map((bar) => bar.key)).toEqual(['0', '1', '2', '3']);
    expect(empty[1].rect.height).toBe(0);
    expect(bars(draw({ ...hist([]), bin: undefined }).surface)).toEqual([]);
  });

  it('carries each bin from its bar on screen to its new height', () => {
    const { frame, from, to } = morphFrame(A, B, 0.5);
    expect(frame.map((bar) => bar.key)).toEqual(['0', '1', '2', '3']);
    frame.forEach((bar, i) => {
      const expected = lerpRect(from[i].rect, to[i].rect, 0.5);
      expect(bar.rect.y).toBeCloseTo(expected.y);
      expect(bar.rect.height).toBeCloseTo(expected.height);
      expect(bar.alpha).toBe(1);
    });
    // Bin 0 rises from one row to three; mid-way it stands at two.
    expect(frame[0].rect.height).toBeCloseTo((from[0].rect.height + to[0].rect.height) / 2);
    expect(frame[0].rect.height).toBeGreaterThan(from[0].rect.height);
    expect(frame[0].rect.height).toBeLessThan(to[0].rect.height);
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = bars(draw(A).surface);
    const still = draw(B).stub;
    const last = draw(B, { morphProgress: 1, morphFrom: from }).stub;
    const plain = draw(B, { morphFrom: from }).stub;
    expect(last.calls).toEqual(still.calls);
    expect(plain.calls).toEqual(still.calls);
    expect(last.alphas()).toEqual(still.alphas());
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still.calls);
  });

  it('grows new bins out of the baseline and sinks removed ones, fading both', () => {
    const wider = hist([0.5, 1.5, 4.5, 5.5, 5.5], [0, 6]);
    const grow = morphFrame(A, wider, 0.25);
    const entering = grow.frame.filter((bar) => bar.key === '4' || bar.key === '5');
    expect(entering).toHaveLength(2);
    for (const bar of entering) {
      const final = grow.to.find((b) => b.key === bar.key)!;
      expect(bar.alpha).toBeCloseTo(0.25);
      expect(bar.rect.height).toBeCloseTo(final.rect.height * 0.25);
      expect(bar.rect.y + bar.rect.height).toBeCloseTo(final.rect.y + final.rect.height);
    }
    expect(grow.stub.alphas()).toContain(0.25);

    const shrink = morphFrame(wider, A, 0.25);
    // Leaving bins paint first, beneath the persisting ones.
    expect(shrink.frame.slice(0, 2).map((bar) => bar.key)).toEqual(['4', '5']);
    for (const bar of shrink.frame.slice(0, 2)) {
      const source = shrink.from.find((b) => b.key === bar.key)!;
      expect(bar.alpha).toBeCloseTo(0.75);
      expect(bar.rect.height).toBeCloseTo(source.rect.height * 0.75);
    }
  });

  it('stashes the frame on screen so an interrupted morph continues from it', () => {
    const { frame } = morphFrame(A, B, 0.5);
    const owner = { marks: { ctx: createCanvasStub().ctx }, overlay: document.createElement('div'), width: 600, height: 400 } as unknown as Surface;
    drawHistogram(transientSurface(owner), A, tokens, size, { morphProgress: 0, morphFrom: frame });
    expect(bars(owner).map((bar) => bar.rect)).toEqual(frame.map((bar) => bar.rect));
  });
});
