// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CandlestickSpec } from '../spec/types';
import type { Datum } from '../types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawCandlestick, type CandleMark } from './candlestick';
import { mixColor, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

const tokens = resolveTheme('light');
const size = { width: 600, height: 400 };

const candles = (bars: Array<[string, number, number, number, number]>): CandlestickSpec => ({
  type: 'candlestick',
  data: bars.map(([date, open, high, low, close]): Datum => ({ date, open, high, low, close })),
  encoding: {
    x: { field: 'date', type: 'temporal' },
    open: { field: 'open' },
    high: { field: 'high' },
    low: { field: 'low' },
    close: { field: 'close' },
  },
});

// The same four sessions, re-priced; Jan 3 flips from a down to an up close.
const A = candles([
  ['2024-01-02', 100, 106, 98, 104],
  ['2024-01-03', 104, 108, 101, 102],
  ['2024-01-04', 102, 103, 95, 96],
  ['2024-01-05', 96, 101, 94, 100],
]);
const B = candles([
  ['2024-01-02', 100, 104, 97, 103],
  ['2024-01-03', 101, 107, 99, 106],
  ['2024-01-04', 106, 107, 98, 99],
  ['2024-01-05', 99, 103, 95, 101],
]);

function surfaceFor(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
}

function draw(spec: CandlestickSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = surfaceFor(stub);
  drawCandlestick(surface, spec, tokens, size, context);
  return { surface, stub };
}

const marks = (surface: Surface): CandleMark[] => morphFrameOf<CandleMark[]>(surface, 'candlestick')!;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: CandlestickSpec, to: CandlestickSpec, t: number, context: RenderContext = {}) {
  const source = marks(draw(from).surface);
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = surfaceFor(stub);
  drawCandlestick(transientSurface(owner), to, tokens, size, { ...context, morphProgress: t, morphFrom: source });
  return { stub, frame: marks(owner), from: source, to: marks(draw(to, context).surface) };
}

const mid = (a: number, b: number): number => (a + b) / 2;

describe('candlestick update morph', () => {
  it('stashes one keyed mark per candle, keyed by the period instant', () => {
    expect(marks(draw(A).surface).map((mark) => mark.key)).toEqual(
      ['2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05'].map((day) => String(new Date(`${day}T00:00:00`).getTime())),
    );
  });

  it('carries every candle halfway to its new prices at t = 0.5', () => {
    const { frame, from, to } = morphFrame(A, B, 0.5);
    expect(frame.map((mark) => mark.key)).toEqual(to.map((mark) => mark.key));
    frame.forEach((mark, i) => {
      for (const key of ['cx', 'width', 'top', 'bottom', 'openY', 'closeY'] as const) {
        expect(mark[key]).toBeCloseTo(mid(from[i][key], to[i][key]));
      }
      expect(mark.alpha).toBe(1);
    });
    // Jan 3 flips direction: its color turns smoothly instead of snapping.
    expect(from[1].color).toBe(tokens.color.negative);
    expect(to[1].color).toBe(tokens.color.positive);
    expect(frame[1].color).toBe(mixColor(tokens.color.negative, tokens.color.positive, 0.5));
    expect(frame[1].color).not.toBe(from[1].color);
    expect(frame[1].color).not.toBe(to[1].color);
  });

  it('carries volume bars and averages along with their candles', () => {
    const withExtras = (base: CandlestickSpec, volumes: number[]): CandlestickSpec => ({
      ...base,
      data: base.data!.map((row, i) => ({ ...row, volume: volumes[i] })),
      encoding: { ...base.encoding, volume: { field: 'volume', scale: { domain: [0, 100] } } },
      movingAverages: [3],
    });
    const { frame, from, to } = morphFrame(withExtras(A, [10, 40, 80, 20]), withExtras(B, [90, 20, 40, 60]), 0.5);
    frame.forEach((mark, i) => {
      expect(mark.volume).toBeCloseTo(mid(from[i].volume, to[i].volume));
      if (i >= 2) expect(mark.averages[0]).toBeCloseTo(mid(from[i].averages[0], to[i].averages[0]));
      else expect(mark.averages).toEqual([NaN]);
    });
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = marks(draw(A).surface);
    const still = draw(B).stub;
    const last = draw(B, { morphProgress: 1, morphFrom: from }).stub;
    const plain = draw(B, { morphFrom: from }).stub;
    expect(last.calls).toEqual(still.calls);
    expect(plain.calls).toEqual(still.calls);
    expect(last.alphas()).toEqual(still.alphas());
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still.calls);
  });

  it('opens new periods out of their mid-body and folds removed ones away beneath', () => {
    const later = candles([
      ['2024-01-03', 104, 108, 101, 102],
      ['2024-01-04', 102, 103, 95, 96],
      ['2024-01-05', 96, 101, 94, 100],
      ['2024-01-08', 100, 109, 99, 107],
    ]);
    const grow = morphFrame(A, later, 0.25);
    const entering = grow.frame.find((mark) => mark.key === String(new Date('2024-01-08T00:00:00').getTime()))!;
    const final = grow.to[3];
    const body = mid(final.openY, final.closeY);
    expect(entering.alpha).toBeCloseTo(0.25);
    expect(entering.top).toBeCloseTo(body + (final.top - body) * 0.25);
    expect(entering.bottom).toBeCloseTo(body + (final.bottom - body) * 0.25);
    expect(entering.openY).toBeCloseTo(body + (final.openY - body) * 0.25);
    expect(grow.stub.alphas()).toContain(0.25);

    // Jan 2 leaves: painted first (beneath), folding toward its mid-body and fading.
    const leaving = grow.frame[0];
    const source = grow.from[0];
    expect(leaving.key).toBe(source.key);
    expect(leaving.alpha).toBeCloseTo(0.75);
    const sourceBody = mid(source.openY, source.closeY);
    expect(leaving.top).toBeCloseTo(sourceBody + (source.top - sourceBody) * 0.75);
    expect(grow.frame.slice(1).map((mark) => mark.key)).toEqual(grow.to.map((mark) => mark.key));
  });

  it('fades a highlight change instead of snapping', () => {
    const emphasis = { match: (row: Datum) => row.date === '2024-01-03', dim: 0.2 };
    const { frame } = morphFrame(A, A, 0.5, { emphasis });
    expect(frame.map((mark) => mark.emph)).toEqual([0.6, 1, 0.6, 0.6]);
  });

  it('pairs repeated periods by occurrence', () => {
    const twice = candles([
      ['2024-01-02', 100, 106, 98, 104],
      ['2024-01-02', 90, 95, 88, 92],
    ]);
    const moved = candles([
      ['2024-01-02', 101, 107, 99, 105],
      ['2024-01-02', 91, 96, 89, 93],
    ]);
    const { frame, from, to } = morphFrame(twice, moved, 0.5);
    expect(frame).toHaveLength(2);
    expect(frame[0].openY).toBeCloseTo(mid(from[0].openY, to[0].openY));
    expect(frame[1].openY).toBeCloseTo(mid(from[1].openY, to[1].openY));
  });

  it('folds every candle away over the empty message when the data empties', () => {
    const { frame, stub } = morphFrame(A, candles([]), 0.5);
    expect(frame).toHaveLength(4);
    expect(frame.every((mark) => mark.alpha === 0.5)).toBe(true);
    expect(stub.calls.some((call) => call.name === 'fill')).toBe(true);
  });

  it('stashes the frame on screen so an interrupted morph continues from it', () => {
    const { frame } = morphFrame(A, B, 0.5);
    const owner = surfaceFor(createCanvasStub());
    drawCandlestick(transientSurface(owner), A, tokens, size, { morphProgress: 0, morphFrom: frame });
    expect(marks(owner).map((mark) => [mark.cx, mark.top, mark.bottom, mark.openY, mark.closeY]))
      .toEqual(frame.map((mark) => [mark.cx, mark.top, mark.bottom, mark.openY, mark.closeY]));
  });
});
