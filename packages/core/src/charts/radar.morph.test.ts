// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RadarSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { LabelLedger } from '../render/labelLedger';
import { transientSurface } from '../render/transient';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawRadar } from './radar';
import { lerp, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Vertex {
  key: string;
  angle: number;
  r: number;
  present: number;
  mark: number;
  emph: number;
}

interface Shape {
  key: string;
  cx: number;
  cy: number;
  emph: number;
  alpha: number;
  fill: number;
  vertices: Vertex[];
}

const tokens = resolveTheme('light');
const size = { width: 640, height: 400 };

type Row = [string, string, number | null];
const radar = (rows: Row[], over: Partial<RadarSpec> = {}): RadarSpec => ({
  type: 'radar',
  data: rows.map(([axis, team, score]) => ({ axis, team, score })),
  encoding: { category: { field: 'axis' }, value: { field: 'score' }, series: { field: 'team' } },
  max: 10,
  ...over,
});

const rowsOf = (axes: string[], a: number[], b: number[]): Row[] =>
  axes.flatMap((axis, i): Row[] => [[axis, 'X', a[i]], [axis, 'Y', b[i]]]);
const AXES = ['Speed', 'Power', 'Range', 'Grip'];
const A = radar(rowsOf(AXES, [8, 5, 7, 6], [6, 9, 4, 7]));
const B = radar(rowsOf(AXES, [4, 9, 3, 8], [7, 5, 8, 2]));

function surfaceWith(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), labels: new LabelLedger(), width: size.width, height: size.height } as unknown as Surface;
}

function draw(spec: RadarSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = surfaceWith(stub);
  drawRadar(surface, spec, tokens, size, context);
  return { surface, stub };
}

const shapes = (surface: Surface): Shape[] => morphFrameOf<Shape[]>(surface, 'radar')!;

/** Draw `to` as an update-morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: RadarSpec, to: RadarSpec, t: number, context: RenderContext = {}) {
  const source = draw(from).surface;
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = surfaceWith(stub);
  drawRadar(transientSurface(owner), to, tokens, size, { ...context, morphProgress: t, morphFrom: shapes(source) });
  return { stub, frame: shapes(owner), from: shapes(source), to: shapes(draw(to, context).surface) };
}

const shape = (items: readonly Shape[], key: string): Shape => items.find((s) => s.key === key)!;
const vertex = (s: Shape, key: string): Vertex => s.vertices.find((v) => v.key === key)!;
const pointOf = (s: Shape, v: Vertex) => ({ x: s.cx + v.r * Math.sin(v.angle), y: s.cy - v.r * Math.cos(v.angle) });

/** Whether `p` lies on the segment a–b (within a pixel tolerance). */
function onSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const cross = ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len;
  const along = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (len * len);
  return Math.abs(cross) < 0.5 && along >= -1e-6 && along <= 1 + 1e-6;
}

describe('radar update morph', () => {
  it('stashes polygons by series with vertices keyed by spoke, clockwise from 12 o’clock', () => {
    const items = shapes(draw(A).surface);
    expect(items.map((s) => [s.key, s.vertices.map((v) => v.key)])).toEqual([['X', AXES], ['Y', AXES]]);
    expect(items[0].vertices.map((v) => v.angle)).toEqual([0, Math.PI / 2, Math.PI, Math.PI * 1.5]);
    expect(shapes(draw(radar([])).surface)).toEqual([]);
  });

  it('carries every vertex along its spoke to the new value', () => {
    const { frame, from, to } = morphFrame(A, B, 0.5);
    for (const s of frame) {
      for (const v of s.vertices) {
        expect(v.r).toBeCloseTo(lerp(vertex(shape(from, s.key), v.key).r, vertex(shape(to, s.key), v.key).r, 0.5));
        expect(v.present).toBe(1);
      }
    }
  });

  it('turns vertices in polar space when the spokes re-space', () => {
    const five = radar(rowsOf([...AXES, 'Mass'], [8, 5, 7, 6, 5], [6, 9, 4, 7, 6]));
    const { frame, from, to } = morphFrame(A, five, 0.5);
    const power = vertex(shape(frame, 'X'), 'Power');
    expect(power.angle).toBeCloseTo(lerp(Math.PI / 2, (Math.PI * 2) / 5, 0.5));
    expect(power.r).toBeCloseTo(lerp(vertex(shape(from, 'X'), 'Power').r, vertex(shape(to, 'X'), 'Power').r, 0.5));
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = shapes(draw(A).surface);
    const still = draw(B).stub;
    expect(draw(B, { morphProgress: 1, morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(draw(B, { morphFrom: from }).stub.calls).toEqual(still.calls);
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still.calls);
  });

  it('grows a new series out of the center and collapses a removed one beneath the rest', () => {
    const three = radar([...rowsOf(AXES, [8, 5, 7, 6], [6, 9, 4, 7]), ...AXES.map((axis): Row => [axis, 'Z', 5])]);
    const grow = morphFrame(A, three, 0.25);
    const z = shape(grow.frame, 'Z');
    expect(z.alpha).toBeCloseTo(0.25);
    for (const v of z.vertices) expect(v.r).toBeCloseTo(vertex(shape(grow.to, 'Z'), v.key).r * 0.25);
    expect(grow.stub.alphas()).toContain(0.25);

    const shrink = morphFrame(three, A, 0.25);
    expect(shrink.frame.map((s) => s.key)).toEqual(['Z', 'X', 'Y']);
    expect(shrink.frame[0].alpha).toBeCloseTo(0.75);
    for (const v of shrink.frame[0].vertices) expect(v.r).toBeCloseTo(vertex(shape(shrink.from, 'Z'), v.key).r * 0.75);
  });

  it('raises a new spoke’s vertex out of the old outline', () => {
    const inserted = radar(rowsOf(['Speed', 'Power', 'Mass', 'Range', 'Grip'], [8, 5, 9, 7, 6], [6, 9, 2, 4, 7]));
    const start = morphFrame(A, inserted, 0);
    for (const key of ['X', 'Y']) {
      const now = shape(start.frame, key);
      const old = shape(start.from, key);
      expect(vertex(now, 'Mass').present).toBe(1);
      expect(onSegment(pointOf(now, vertex(now, 'Mass')), pointOf(old, vertex(old, 'Power')), pointOf(old, vertex(old, 'Range')))).toBe(true);
    }
    const half = morphFrame(A, inserted, 0.5);
    expect(vertex(shape(half.frame, 'X'), 'Mass').mark).toBeCloseTo(0.5);
    expect(half.stub.alphas()).toContain(0.5);
  });

  it('settles a removed spoke’s vertex onto the new outline', () => {
    const inserted = radar(rowsOf(['Speed', 'Power', 'Mass', 'Range', 'Grip'], [8, 5, 9, 7, 6], [6, 9, 2, 4, 7]));
    const end = morphFrame(inserted, A, 1 - 1e-9);
    for (const key of ['X', 'Y']) {
      const now = shape(end.frame, key);
      const next = shape(end.to, key);
      expect(now.vertices.map((v) => v.key)).toEqual(['Speed', 'Power', 'Mass', 'Range', 'Grip']);
      expect(onSegment(pointOf(now, vertex(now, 'Mass')), pointOf(next, vertex(next, 'Power')), pointOf(next, vertex(next, 'Range')))).toBe(true);
    }
  });

  it('fades the outline into a gap where a value goes missing, and back', () => {
    const gap = radar([...rowsOf(AXES, [8, 5, 7, 6], [6, 9, 4, 7]).filter(([axis, team]) => !(axis === 'Range' && team === 'Y')), ['Range', 'Y', null]]);
    const out = morphFrame(A, gap, 0.5);
    const y = vertex(shape(out.frame, 'Y'), 'Range');
    expect(y.present).toBeCloseTo(0.5);
    expect(y.r).toBeCloseTo(vertex(shape(out.from, 'Y'), 'Range').r * 0.5);
    expect(shape(out.to, 'Y').vertices.map((v) => v.present)).toEqual([1, 1, 0, 1]);
    const back = morphFrame(gap, A, 0.5);
    expect(vertex(shape(back.frame, 'Y'), 'Range').present).toBeCloseTo(0.5);
  });

  it('fades a highlight change instead of snapping it', () => {
    const dim: RenderContext = { emphasis: { match: (row) => row.team === 'X', dim: 0.2 } };
    const { frame, stub } = morphFrame(A, A, 0.5, dim);
    expect(frame.map((s) => s.emph)).toEqual([1, 0.6]);
    expect(stub.alphas()).toContain(0.6);
  });

  it('collapses every polygon when an update leaves no values', () => {
    const { frame, stub } = morphFrame(A, radar([]), 0.5);
    expect(frame.map((s) => [s.key, s.alpha])).toEqual([['X', 0.5], ['Y', 0.5]]);
    expect(stub.methodCalls('stroke')).toBeGreaterThan(0);
  });

  it('stashes the frame on screen so an interrupted morph continues from it', () => {
    const { frame } = morphFrame(A, B, 0.5);
    const owner = surfaceWith(createCanvasStub());
    drawRadar(transientSurface(owner), A, tokens, size, { morphProgress: 0, morphFrom: frame });
    expect(shapes(owner).map((s) => s.vertices.map((v) => v.r))).toEqual(frame.map((s) => s.vertices.map((v) => v.r)));
  });
});
