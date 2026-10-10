// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { rgbaToCss, sequential } from '../color';
import type { Surface } from '../render/surface';
import type { BubbleMapSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Datum } from '../types';
import { createCanvasStub } from '../test/canvasStub';
import { drawBubbleMap } from './bubbleMap';
import type { RenderContext } from './index';
import { mixColor, morphFrameOf } from './morphFrame';

interface Arc { x: number; y: number; r: number; fill?: string; alpha: number }
interface Mark { key: string; x: number; y: number; r: number; fill: string; ramp?: { scheme: string; at: number }; emph: number; alpha: number }

const SIZE = { width: 640, height: 400 };
const tokens = resolveTheme('light');

/** Draw on a recording surface, collecting every bubble arc (center, radius, fill, alpha) and the full call log. */
function draw(spec: BubbleMapSpec, context?: RenderContext) {
  const arcs: Arc[] = [];
  const log: unknown[] = [];
  let open: Arc | null = null;
  const stub = createCanvasStub({
    ...SIZE,
    measure: (text) => String(text).length * 6,
    onCall(name, args, state) {
      log.push([name, ...args]);
      if (name === 'arc') open = { x: Number(args[0]), y: Number(args[1]), r: Number(args[2]), alpha: 1 };
      if (name === 'fill' && open) open.fill = String(state.fillStyle);
      if (name === 'stroke' && open) {
        open.alpha = Number(state.globalAlpha);
        arcs.push(open);
        open = null;
      }
    },
    onSet: (name, value) => log.push(['=', name, value]),
  });
  const surface = { ...SIZE, headless: true, marks: { ctx: stub.ctx } } as unknown as Surface;
  drawBubbleMap(surface, spec, tokens, SIZE, context);
  return { arcs, log, frame: morphFrameOf<Mark[]>(surface, 'bubbleMap') };
}

const spec = (data: Datum[], label = true): BubbleMapSpec => ({
  type: 'bubbleMap',
  data,
  projection: 'equirectangular',
  encoding: {
    longitude: { field: 'lon' },
    latitude: { field: 'lat' },
    size: { field: 'v' },
    color: { field: 'c' },
    ...(label ? { label: { field: 'name' } } : {}),
  },
  maxRadius: 20,
  legend: false,
});

const before = spec([
  { name: 'A', lon: 0, lat: 0, v: 100, c: 0 },
  { name: 'B', lon: 10, lat: 0, v: 25, c: 5 },
  { name: 'C', lon: 20, lat: 10, v: 4, c: 10 },
]);
const after = spec([
  { name: 'A', lon: 0, lat: 0, v: 4, c: 10 },
  { name: 'B', lon: 10, lat: 0, v: 25, c: 5 },
  { name: 'C', lon: 20, lat: 10, v: 100, c: 0 },
]);

const mid = (from: unknown, t = 0.5): RenderContext => ({ morphProgress: t, morphFrom: from });
const keyed = (frame: Mark[] | undefined, name: string) => frame!.find((m) => m.key === `l\u0000${name}`)!;

describe('drawBubbleMap — update morph', () => {
  it('stashes the bubbles it draws, keyed by label (or by coordinates without one)', () => {
    expect(draw(before).frame?.map((m) => m.key)).toEqual(['l\u0000A', 'l\u0000B', 'l\u0000C']);
    expect(draw(spec([{ lon: 1, lat: 2, v: 1, c: 1 }], false)).frame?.map((m) => m.key)).toEqual(['p\u00001,2']);
  });

  it('resizes and recolors bubbles mid-morph, traveling along the color ramp', () => {
    const a = draw(before);
    const b = draw(after);
    const m = draw(after, mid(a.frame));
    const A = keyed(m.frame, 'A');
    const C = keyed(m.frame, 'C');
    expect(A.r).toBeCloseTo((keyed(a.frame, 'A').r + keyed(b.frame, 'A').r) / 2, 9);
    expect(C.r).toBeCloseTo((keyed(a.frame, 'C').r + keyed(b.frame, 'C').r) / 2, 9);
    // A and C swap ends of the scale, so both pass through the ramp's own midpoint
    // rather than a straight (duller) mix of its two ends.
    const midTone = rgbaToCss(sequential('teal')(0.5));
    expect(A.fill).toBe(midTone);
    expect(C.fill).toBe(midTone);
    expect(A.fill).not.toBe(mixColor(keyed(a.frame, 'A').fill, keyed(b.frame, 'A').fill, 0.5));
    expect(A.ramp).toEqual({ scheme: 'teal', at: 0.5 });
    expect(keyed(m.frame, 'B')).toMatchObject({ r: keyed(b.frame, 'B').r, fill: keyed(b.frame, 'B').fill });
    expect(m.arcs.map((arc) => arc.r).sort()).toEqual(m.frame!.map((mark) => mark.r).sort());
  });

  it('glides bubbles to their new places when the fit changes', () => {
    const a = draw(before);
    const moved = spec([
      { name: 'A', lon: 0, lat: 0, v: 100, c: 0 },
      { name: 'B', lon: 15, lat: 5, v: 25, c: 5 },
      { name: 'C', lon: 40, lat: 20, v: 4, c: 10 },
    ]);
    const b = draw(moved);
    const m = draw(moved, mid(a.frame, 0.25));
    for (const name of ['A', 'B', 'C']) {
      expect(keyed(m.frame, name).x).toBeCloseTo(keyed(a.frame, name).x + (keyed(b.frame, name).x - keyed(a.frame, name).x) * 0.25, 9);
      expect(keyed(m.frame, name).y).toBeCloseTo(keyed(a.frame, name).y + (keyed(b.frame, name).y - keyed(a.frame, name).y) * 0.25, 9);
    }
  });

  it('grows arriving bubbles in and shrinks leaving ones out beneath the rest', () => {
    const a = draw(before);
    const next = spec([
      { name: 'A', lon: 0, lat: 0, v: 100, c: 0 },
      { name: 'B', lon: 10, lat: 0, v: 25, c: 5 },
      { name: 'D', lon: 20, lat: 10, v: 64, c: 10 },
    ]);
    const b = draw(next);
    const m = draw(next, mid(a.frame));
    // The leaver paints first (beneath), at half its radius and half its strength.
    expect(m.arcs[0]).toMatchObject({ r: keyed(a.frame, 'C').r / 2, alpha: 0.5 });
    expect(m.frame![0].key).toBe('l\u0000C');
    const D = keyed(m.frame, 'D');
    expect(D.r).toBeCloseTo(keyed(b.frame, 'D').r / 2, 9);
    expect(D.alpha).toBe(0.5);
  });

  it('fades a changed highlight rather than snapping', () => {
    const a = draw(before);
    const emphasis = { match: (row: Datum) => row.name === 'B', dim: 0.2 };
    const m = draw(before, { ...mid(a.frame), emphasis });
    expect(m.frame!.map((mark) => mark.emph)).toEqual([0.6, 1, 0.6]);
    expect(m.arcs.map((arc) => arc.alpha)).toEqual([0.6, 1, 0.6]);
  });

  it('pairs repeated labels by occurrence', () => {
    const twins = (shift: number) => spec([
      { name: 'Twin', lon: 0 + shift, lat: 0, v: 9, c: 1 },
      { name: 'Twin', lon: 30 + shift, lat: 10, v: 4, c: 2 },
      { name: 'Anchor', lon: 60, lat: 30, v: 1, c: 3 },
    ]);
    const a = draw(twins(0));
    const b = draw(twins(5));
    const m = draw(twins(5), mid(a.frame));
    m.frame!.forEach((mark, i) => {
      expect(mark.x).toBeCloseTo((a.frame![i].x + b.frame![i].x) / 2, 9);
      expect(mark.r).toBeCloseTo((a.frame![i].r + b.frame![i].r) / 2, 9);
    });
  });

  it('paints exactly the static frame at t = 1 or without a morph source', () => {
    const a = draw(before);
    const b = draw(after);
    expect(draw(after, mid(a.frame, 1)).log).toEqual(b.log);
    expect(draw(after, { morphProgress: 0.5 }).log).toEqual(b.log);
    expect(draw(after, { morphFrom: a.frame }).log).toEqual(b.log);
  });

  it('continues from the frame on screen when interrupted', () => {
    const a = draw(before);
    const halfway = draw(after, mid(a.frame, 0.5));
    const resumed = draw(before, mid(halfway.frame, 0.5));
    const A = keyed(resumed.frame, 'A');
    expect(A.r).toBeCloseTo((keyed(halfway.frame, 'A').r + keyed(a.frame, 'A').r) / 2, 9);
  });

  it('shrinks the bubbles on screen away when the map empties, and stashes nothing to morph from', () => {
    const a = draw(before);
    const m = draw(spec([]), mid(a.frame));
    expect(m.arcs.map((arc) => arc.alpha)).toEqual([0.5, 0.5, 0.5]);
    expect(m.arcs.map((arc) => arc.r)).toEqual(a.frame!.map((mark) => mark.r / 2));
    expect(draw(spec([])).frame).toEqual([]);
  });
});
