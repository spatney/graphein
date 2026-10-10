// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SlopeSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { LabelLedger } from '../render/labelLedger';
import { transientSurface } from '../render/transient';
import { formatNumber } from '../format';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawSlope } from './slope';
import { lerp, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Point {
  key: string;
  x: number;
  y: number;
  value: number;
  fade: number;
}

interface Line {
  key: string;
  series: { color: string; points: Point[] };
  emph: number;
  alpha: number;
}

const tokens = resolveTheme('light');
const size = { width: 640, height: 400 };

const slope = (rows: Array<[string, string, number]>, over: Partial<SlopeSpec> = {}): SlopeSpec => ({
  type: 'slope',
  data: rows.map(([segment, period, score]) => ({ segment, period, score })),
  encoding: { x: { field: 'period' }, y: { field: 'score' }, series: { field: 'segment' } },
  ...over,
});

const A = slope([['A', 'Before', 42], ['A', 'After', 58], ['B', 'Before', 35], ['B', 'After', 46]]);
const B = slope([['A', 'Before', 26], ['A', 'After', 84], ['B', 'Before', 27], ['B', 'After', 58]]);

function surfaceWith(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), labels: new LabelLedger(), width: size.width, height: size.height } as unknown as Surface;
}

function draw(spec: SlopeSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = surfaceWith(stub);
  drawSlope(surface, spec, tokens, size, context);
  return { surface, stub };
}

const lines = (surface: Surface): Line[] => morphFrameOf<Line[]>(surface, 'slope')!;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: SlopeSpec, to: SlopeSpec, t: number, context: RenderContext = {}) {
  const source = draw(from).surface;
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = surfaceWith(stub);
  drawSlope(transientSurface(owner), to, tokens, size, { ...context, morphProgress: t, morphFrom: lines(source) });
  return { stub, owner, frame: lines(owner), from: lines(source), to: lines(draw(to, context).surface) };
}

const texts = (surface: Surface): string[] => [...surface.overlay.querySelectorAll('div')].map((el) => el.textContent ?? '');

describe('slope update morph', () => {
  it('stashes each series with its points keyed by x category', () => {
    expect(lines(draw(A).surface).map((line) => [line.key, line.series.points.map((p) => p.key)])).toEqual([
      ['A', ['Before', 'After']],
      ['B', ['Before', 'After']],
    ]);
    expect(lines(draw(slope([])).surface)).toEqual([]);
  });

  it('carries every endpoint from the line on screen to its new value, counting the end labels', () => {
    const { frame, from, to, owner } = morphFrame(A, B, 0.5);
    frame.forEach((line, i) => {
      line.series.points.forEach((p, k) => {
        expect(p.x).toBeCloseTo(lerp(from[i].series.points[k].x, to[i].series.points[k].x, 0.5));
        expect(p.y).toBeCloseTo(lerp(from[i].series.points[k].y, to[i].series.points[k].y, 0.5));
      });
      expect(line.alpha).toBe(1);
    });
    expect(frame[0].series.points.map((p) => p.value)).toEqual([34, 71]);
    expect(texts(owner)).toEqual(expect.arrayContaining([formatNumber(34, ','), formatNumber(71, ',')]));
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = lines(draw(A).surface);
    const still = draw(B).stub;
    expect(draw(B, { morphProgress: 1, morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(draw(B, { morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still.calls);
  });

  it('fades a new series in where it lands and a removed one out beneath', () => {
    const more = slope([...A.data!.map((r) => [r.segment, r.period, r.score] as [string, string, number]), ['C', 'Before', 20], ['C', 'After', 30]]);
    const grow = morphFrame(A, more, 0.25);
    const c = grow.frame.find((line) => line.key === 'C')!;
    expect(c.alpha).toBeCloseTo(0.25);
    expect(c.series.points).toEqual(grow.to.find((line) => line.key === 'C')!.series.points);
    expect(grow.stub.alphas()).toContain(0.25);

    const shrink = morphFrame(more, A, 0.25);
    expect(shrink.frame.map((line) => line.key)).toEqual(['C', 'A', 'B']);
    expect(shrink.frame[0].alpha).toBeCloseTo(0.75);
    // End labels hand over halfway: a leaving series holds its name until half faded.
    expect(texts(grow.owner)).not.toContain('C');
    expect(texts(shrink.owner)).toContain('C');
    expect(texts(morphFrame(more, A, 0.75).owner)).not.toContain('C');
  });

  it('blends a series color that changes with the data', () => {
    const rising = slope([['A', 'Before', 10], ['A', 'After', 20], ['B', 'Before', 5], ['B', 'After', 8]], { colorByChange: true });
    const falling = slope([['A', 'Before', 20], ['A', 'After', 10], ['B', 'Before', 5], ['B', 'After', 8]], { colorByChange: true });
    const { frame } = morphFrame(rising, falling, 0.5);
    expect(frame[0].series.color).not.toBe(tokens.color.positive);
    expect(frame[0].series.color).not.toBe(tokens.color.negative);
    expect(frame[1].series.color).toBe(tokens.color.positive);
  });

  it('raises a new x position out of the outgoing line and settles a dropped one onto the incoming line', () => {
    const three = slope([['A', 'Before', 40], ['A', 'Middle', 90], ['A', 'After', 60]]);
    const two = slope([['A', 'Before', 40], ['A', 'After', 60]]);
    const grow = morphFrame(two, three, 0);
    const [before, after] = grow.from[0].series.points;
    const middle = grow.frame[0].series.points[1];
    expect(middle.key).toBe('Middle');
    expect(middle.fade).toBe(0);
    // At t = 0 the new vertex lies on the old line, so the path is unchanged.
    expect(middle.y).toBeCloseTo(lerp(before.y, after.y, (middle.x - before.x) / (after.x - before.x)));

    const half = morphFrame(two, three, 0.5);
    expect(half.frame[0].series.points[1].fade).toBe(0.5);
    expect(half.stub.alphas()).toContain(0.5);

    const shrink = morphFrame(three, two, 0.5);
    expect(shrink.frame[0].series.points.map((p) => p.key)).toEqual(['Before', 'Middle', 'After']);
    expect(shrink.frame[0].series.points[1].fade).toBe(0.5);
  });

  it('fades a highlight change instead of snapping it', () => {
    const dim: RenderContext = { emphasis: { match: (row) => row.segment === 'A', dim: 0.2 } };
    const { frame, stub } = morphFrame(A, A, 0.5, dim);
    expect(frame.map((line) => line.emph)).toEqual([1, 0.6]);
    expect(stub.alphas()).toContain(0.6);
  });

  it('stashes the frame on screen so an interrupted morph continues from it', () => {
    const { frame } = morphFrame(A, B, 0.5);
    const owner = surfaceWith(createCanvasStub());
    drawSlope(transientSurface(owner), A, tokens, size, { morphProgress: 0, morphFrom: frame });
    expect(lines(owner).map((line) => line.series.points.map((p) => [p.x, p.y]))).toEqual(
      frame.map((line) => line.series.points.map((p) => [p.x, p.y])),
    );
  });
});
