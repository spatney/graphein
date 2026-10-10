// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CalendarHeatmapSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import type { Datum } from '../types';
import { resolveTheme } from '../theme';
import { rgbaToCss, sequential } from '../color';
import { drawCalendarHeatmap } from './calendarHeatmap';
import { morphFrameOf } from './morphFrame';
import type { RenderContext } from './index';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

interface Paint { fill: string; alpha: number; x0: number; y0: number; x1: number; y1: number }

const SIZE = { width: 640, height: 260 };
const tokens = resolveTheme('light');

/** Draw on a recording surface, collecting every filled day (color, alpha, bounds) and the full call log. */
function draw(spec: CalendarHeatmapSpec, context?: RenderContext) {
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
  drawCalendarHeatmap(surface, spec, tokens, SIZE, context);
  return { fills, log, frame: morphFrameOf<Array<{ key: string }>>(surface, 'calendarHeatmap') };
}

const spec = (data: Datum[]): CalendarHeatmapSpec => ({
  type: 'calendarHeatmap',
  data,
  encoding: { date: { field: 'date', type: 'temporal' }, color: { field: 'value' } },
});

// 2024-01-01 is a Monday: one week of grid, Sun 31 Dec → Sat 6 Jan.
const before = spec([
  { date: '2024-01-01', value: 3 },
  { date: '2024-01-02', value: 7 },
  { date: '2024-01-03', value: 4 },
]);
const after = spec([
  { date: '2024-01-01', value: 2 },
  { date: '2024-01-02', value: 10 },
  { date: '2024-01-03', value: 3 },
]);

const mid = (from: unknown, t = 0.5): RenderContext => ({ morphProgress: t, morphFrom: from });
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

describe('drawCalendarHeatmap — update morph', () => {
  it('stashes every grid day keyed by its ISO date', () => {
    const { frame } = draw(before);
    expect(frame?.map((cell) => cell.key)).toEqual([
      '2023-12-31', '2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04', '2024-01-05', '2024-01-06',
    ]);
  });

  it('recolors days in place mid-morph, along the color ramp', () => {
    const a = draw(before);
    const b = draw(after);
    const m = draw(after, mid(a.frame));
    expect(m.fills).toHaveLength(7);
    m.fills.forEach((paint, i) => {
      expect(paint).toMatchObject({ x0: b.fills[i].x0, y0: b.fills[i].y0, x1: b.fills[i].x1, y1: b.fills[i].y1, alpha: 1 });
    });
    // Days with data travel the ramp: Mon 1 Jan stays at the bottom, Tue 2 Jan at the top,
    // and Wed 3 Jan moves from a quarter (4 of 3–7) to an eighth (3 of 2–10) of the way up.
    const teal = sequential('teal');
    expect(m.fills.slice(1, 4).map((paint) => paint.fill)).toEqual([0, 1, 0.1875].map((at) => rgbaToCss(teal(at))));
    expect(m.fills[3].fill).not.toBe(a.fills[3].fill);
    expect(m.fills[3].fill).not.toBe(b.fills[3].fill);
    // Empty padding days keep the surface color.
    expect(m.fills[0].fill).toBe(b.fills[0].fill);
  });

  it('glides days when the grid re-flows, fading in days that join the range', () => {
    const a = draw(before);
    const longer = spec([...(after.data ?? []), { date: '2024-01-10', value: 5 }]);
    const b = draw(longer);
    const m = draw(longer, mid(a.frame));
    // Two weeks of grid now: 7 persisting days glide (the cells shrink), 7 new days fade in.
    expect(b.fills).toHaveLength(14);
    expect(m.fills).toHaveLength(14);
    const monday = (paints: Paint[]) => paints[1];
    expect(monday(m.fills).x0).toBeCloseTo(lerp(monday(a.fills).x0, monday(b.fills).x0, 0.5), 6);
    expect(monday(m.fills).x1).toBeCloseTo(lerp(monday(a.fills).x1, monday(b.fills).x1, 0.5), 6);
    expect(m.fills.slice(0, 7).every((paint) => paint.alpha === 1)).toBe(true);
    expect(m.fills.slice(7).every((paint) => paint.alpha === 0.5)).toBe(true);
  });

  it('fades days that leave the range beneath the rest', () => {
    const a = draw(spec([{ date: '2024-01-01', value: 1 }, { date: '2024-01-10', value: 5 }]));
    const b = draw(before);
    const m = draw(before, mid(a.frame));
    expect(m.fills).toHaveLength(b.fills.length + 7);
    expect(m.fills.slice(0, 7).every((paint) => paint.alpha === 0.5)).toBe(true);
    expect(m.fills.slice(7).every((paint) => paint.alpha === 1)).toBe(true);
  });

  it('fades a changed highlight rather than snapping', () => {
    const a = draw(before);
    const emphasis = { match: (row: Datum) => row.date === '2024-01-02', dim: 0.2 };
    const m = draw(before, { ...mid(a.frame), emphasis });
    // Only days with data dim; Tue 2 Jan matches and the grid padding stays put.
    expect(m.fills.map((paint) => paint.alpha)).toEqual([1, 0.6, 1, 0.6, 1, 1, 1]);
  });

  it('paints exactly the static frame at t = 1 or without a morph source', () => {
    const a = draw(before);
    const b = draw(after);
    expect(draw(after, mid(a.frame, 1)).log).toEqual(b.log);
    expect(draw(after, { morphProgress: 0.5 }).log).toEqual(b.log);
  });

  it('fades out the days on screen when the data empties, and stashes nothing to morph from', () => {
    const a = draw(before);
    const m = draw(spec([]), mid(a.frame));
    expect(m.fills).toHaveLength(7);
    expect(m.fills.every((paint) => paint.alpha === 0.5)).toBe(true);
    expect(draw(spec([])).frame).toEqual([]);
  });
});
