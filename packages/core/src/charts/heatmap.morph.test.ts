// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HeatmapSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import type { Datum } from '../types';
import { resolveTheme } from '../theme';
import { rgbaToCss, sequential } from '../color';
import { drawHeatmap } from './heatmap';
import { mixColor, morphFrameOf } from './morphFrame';
import type { RenderContext } from './index';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

interface Paint { fill: string; alpha: number; x0: number; y0: number; x1: number; y1: number }

const SIZE = { width: 640, height: 400 };
const tokens = resolveTheme('light');

/** Draw on a recording surface, collecting every filled cell (color, alpha, bounds) and the full call log. */
function draw(spec: HeatmapSpec, context?: RenderContext) {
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
  const surface = { ...SIZE, marks: { ctx: stub.ctx }, overlay: document.createElement('div') } as unknown as Surface;
  drawHeatmap(surface, spec, tokens, SIZE, context);
  return { fills, log, frame: morphFrameOf<unknown[]>(surface, 'heatmap') };
}

const spec = (data: Datum[]): HeatmapSpec => ({
  type: 'heatmap',
  data,
  encoding: { x: { field: 'day' }, y: { field: 'hour' }, color: { field: 'v' } },
});

const before = spec([
  { day: 'Mon', hour: 'AM', v: 12 },
  { day: 'Mon', hour: 'PM', v: 18 },
  { day: 'Tue', hour: 'AM', v: 9 },
  { day: 'Tue', hour: 'PM', v: 21 },
]);
const after = spec([
  { day: 'Mon', hour: 'AM', v: 7 },
  { day: 'Mon', hour: 'PM', v: 26 },
  { day: 'Tue', hour: 'AM', v: 7 },
  { day: 'Tue', hour: 'PM', v: 26 },
]);

const mid = (from: unknown, t = 0.5): RenderContext => ({ morphProgress: t, morphFrom: from });
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

describe('drawHeatmap — update morph', () => {
  it('stashes the keyed cells it draws', () => {
    const { frame } = draw(before);
    expect(frame).toHaveLength(4);
    expect(frame?.[0]).toMatchObject({ key: 'Mon\u0000AM', alpha: 1, emph: 1 });
  });

  it('recolors cells in place mid-morph', () => {
    const a = draw(before);
    const b = draw(after);
    const m = draw(after, mid(a.frame));
    expect(m.fills).toHaveLength(4);
    m.fills.forEach((paint, i) => {
      expect(paint).toMatchObject({ x0: b.fills[i].x0, y0: b.fills[i].y0, x1: b.fills[i].x1, y1: b.fills[i].y1, alpha: 1 });
    });
    // Ramp positions: Mon AM 12 of 9–21 → 7 of 7–26 (0.25 → 0), Mon PM 18 → 26 (0.75 → 1),
    // Tue AM stays at the bottom and Tue PM at the top.
    const teal = sequential('teal');
    expect(m.fills.map((paint) => paint.fill)).toEqual([0.125, 0.875, 0, 1].map((at) => rgbaToCss(teal(at))));
    expect(m.fills[0].fill).not.toBe(a.fills[0].fill);
    expect(m.fills[0].fill).not.toBe(b.fills[0].fill);
  });

  it('glides cells to new categories while added cells fade in and removed ones fade out beneath', () => {
    const a = draw(spec([{ day: 'Mon', hour: 'AM', v: 1 }, { day: 'Tue', hour: 'AM', v: 5 }]));
    const b = draw(spec([{ day: 'Tue', hour: 'AM', v: 5 }, { day: 'Wed', hour: 'AM', v: 1 }]));
    const m = draw(spec([{ day: 'Tue', hour: 'AM', v: 5 }, { day: 'Wed', hour: 'AM', v: 1 }]), mid(a.frame));
    const [leaving, tue, wed] = m.fills;
    expect(m.fills).toHaveLength(3);
    // Mon leaves from where it was, fading out first (beneath the rest).
    expect(leaving).toMatchObject({ x0: a.fills[0].x0, x1: a.fills[0].x1, alpha: 0.5 });
    // Tue slides from the right-hand column to the left-hand one.
    expect(tue.x0).toBeCloseTo(lerp(a.fills[1].x0, b.fills[0].x0, 0.5), 6);
    expect(tue.x1).toBeCloseTo(lerp(a.fills[1].x1, b.fills[0].x1, 0.5), 6);
    expect(tue.alpha).toBe(1);
    // Wed arrives in place, half faded in.
    expect(wed).toMatchObject({ x0: b.fills[1].x0, x1: b.fills[1].x1, alpha: 0.5 });
  });

  it('fades a changed highlight rather than snapping', () => {
    const a = draw(before);
    const emphasis = { match: (row: Datum) => row.day === 'Mon', dim: 0.2 };
    const m = draw(before, { ...mid(a.frame), emphasis });
    expect(m.fills.map((paint) => paint.alpha)).toEqual([1, 1, 0.6, 0.6]);
  });

  it('travels along the color ramp when a cell crosses the scale', () => {
    const two = (lo: number, hi: number, scheme?: string): HeatmapSpec =>
      ({ ...spec([{ day: 'Mon', hour: 'AM', v: lo }, { day: 'Tue', hour: 'AM', v: hi }]), scheme });
    const a = draw(two(0, 10, 'viridis'));
    const b = draw(two(10, 0, 'viridis'));
    const m = draw(two(10, 0, 'viridis'), mid(a.frame));
    // Both cells swap ends, meeting at viridis' teal midpoint rather than a grey straight mix.
    const midTone = rgbaToCss(sequential('viridis')(0.5));
    expect(m.fills.map((paint) => paint.fill)).toEqual([midTone, midTone]);
    expect(midTone).not.toBe(mixColor(a.fills[0].fill, b.fills[0].fill, 0.5));
    // A different scheme has no shared ramp to travel: the fills mix instead.
    const recolored = draw(two(10, 0, 'magma'));
    const switched = draw(two(10, 0, 'magma'), mid(a.frame));
    expect(switched.fills[0].fill).toBe(mixColor(a.fills[0].fill, recolored.fills[0].fill, 0.5));
  });

  it('paints exactly the static frame at t = 1 or without a morph source', () => {
    const a = draw(before);
    const b = draw(after);
    expect(draw(after, mid(a.frame, 1)).log).toEqual(b.log);
    expect(draw(after, { morphProgress: 0.5 }).log).toEqual(b.log);
  });

  it('fades out the cells on screen when the data empties, and stashes nothing to morph from', () => {
    const a = draw(before);
    const empty = spec([]);
    const m = draw(empty, mid(a.frame));
    expect(m.fills.map((paint) => paint.alpha)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(m.frame).toHaveLength(4);
    const settled = draw(empty);
    expect(settled.fills).toHaveLength(0);
    expect(settled.frame).toEqual([]);
  });
});
