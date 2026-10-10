// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SunburstSpec } from '../spec/types';
import type { Surface } from '../render/surface';
import type { Datum } from '../types';
import { LabelLedger } from '../render/labelLedger';
import { resolveTheme } from '../theme';
import { drawSunburst } from './sunburst';
import { mixColor, morphFrameOf } from './morphFrame';
import type { RenderContext } from './index';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
});
afterAll(() => {
  restoreCanvasStub();
});

interface Arc {
  key: string; id: string; parentId: string | null; parentKey: string | null; depth: number;
  a0: number; a1: number; r0: number; r1: number; color: string; emph: number; alpha: number; value: number;
  leaving?: boolean; labelled?: boolean;
}
interface Frame { cx: number; cy: number; total: number; arcs: Arc[] }

const TAU = Math.PI * 2;
const SIZE = { width: 640, height: 400 };
const tokens = resolveTheme('light');

function draw(spec: SunburstSpec, context?: RenderContext) {
  const fills: Array<{ fill: string; alpha: number }> = [];
  const log: unknown[] = [];
  const stub = createCanvasStub({
    ...SIZE,
    measure: (text) => String(text).length * 6,
    onCall(name, args, state) {
      log.push([name, ...args]);
      if (name === 'fill') fills.push({ fill: String(state.fillStyle), alpha: Number(state.globalAlpha) });
    },
    onSet: (name, value) => log.push(['=', name, value]),
  });
  const overlay = document.createElement('div');
  const surface = { ...SIZE, marks: { ctx: stub.ctx }, overlay, labels: new LabelLedger() } as unknown as Surface;
  drawSunburst(surface, spec, tokens, SIZE, context);
  const texts = [...overlay.children].map((el) => el.textContent ?? '');
  return { fills, log, texts, html: overlay.innerHTML, frame: morphFrameOf<Frame>(surface, 'sunburst')! };
}

const spec = (data: Datum[]): SunburstSpec => ({
  type: 'sunburst',
  data,
  levels: ['region', 'country'],
  encoding: { value: { field: 'revenue' } },
});

const before = spec([
  { region: 'Americas', country: 'United States', revenue: 120 },
  { region: 'Americas', country: 'Brazil', revenue: 40 },
  { region: 'Europe', country: 'Germany', revenue: 70 },
  { region: 'Europe', country: 'France', revenue: 50 },
  { region: 'Asia', country: 'Japan', revenue: 60 },
]);
const after = spec([
  { region: 'Americas', country: 'United States', revenue: 60 },
  { region: 'Americas', country: 'Brazil', revenue: 40 },
  { region: 'Americas', country: 'Canada', revenue: 30 },
  { region: 'Europe', country: 'Germany', revenue: 70 },
  { region: 'Europe', country: 'Spain', revenue: 55 },
  { region: 'Asia', country: 'Japan', revenue: 90 },
  { region: 'Asia', country: 'India', revenue: 20 },
]);

const mid = (from: unknown, t = 0.5): RenderContext => ({ morphProgress: t, morphFrom: from });
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const live = (frame: Frame, key: string) => frame.arcs.find((arc) => arc.key === key && !arc.leaving)!;
const span = (arc: Arc) => arc.a1 - arc.a0;
const parentOf = (frame: Frame, arc: Arc) => frame.arcs.find((other) => other.id === arc.parentId);
/** An arc's share of its parent (or of the circle). */
const shareOf = (frame: Frame, arc: Arc) => span(arc) / (arc.parentId == null ? TAU : span(parentOf(frame, arc)!));

/** Every ring tiles its parents: siblings abut in order, children never leave their parent. */
function expectTiled(frame: Frame): void {
  const groups = new Map<string | null, Arc[]>();
  for (const arc of frame.arcs) groups.set(arc.parentId, [...(groups.get(arc.parentId) ?? []), arc]);
  for (const [parentId, siblings] of groups) {
    const sorted = [...siblings].sort((a, b) => a.a0 - b.a0);
    const parent = parentId == null ? { a0: 0, a1: TAU } : frame.arcs.find((arc) => arc.id === parentId)!;
    expect(parent, `parent ${parentId}`).toBeDefined();
    expect(sorted[0].a0).toBeCloseTo(parent.a0, 9);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i].a0).toBeCloseTo(sorted[i - 1].a1, 9);
    expect(sorted[sorted.length - 1].a1).toBeLessThanOrEqual(parent.a1 + 1e-9);
    if (parentId == null) expect(sorted[sorted.length - 1].a1).toBeCloseTo(TAU, 9);
  }
}

describe('drawSunburst — update morph', () => {
  it('stashes the arcs it drew, keyed by their level path', () => {
    const { frame } = draw(before);
    expect(frame.total).toBe(340);
    expect(frame.arcs).toHaveLength(8);
    expect(frame.arcs[3]).toMatchObject({
      key: 'Americas\u0000United States', id: 'Americas\u0000United States', parentId: 'Americas', parentKey: 'Americas',
      depth: 1, value: 120, emph: 1, alpha: 1,
    });
  });

  it('re-packs persisting arcs from their old shares to their new ones, never cross-fading', () => {
    const a = draw(before).frame;
    const b = draw(after).frame;
    const m = draw(after, mid(a));
    expectTiled(m.frame);
    for (const key of ['Americas', 'Europe', 'Asia', 'Americas\u0000United States', 'Europe\u0000Germany', 'Asia\u0000Japan']) {
      const [x, y, z] = [live(a, key), live(b, key), live(m.frame, key)];
      // Siblings that keep their order glide: their share of the parent interpolates.
      expect(shareOf(m.frame, z)).toBeCloseTo(lerp(shareOf(a, x), shareOf(b, y), 0.5), 9);
      expect(z.r0).toBeCloseTo(lerp(x.r0, y.r0, 0.5), 9);
      expect(z.r1).toBeCloseTo(lerp(x.r1, y.r1, 0.5), 9);
      expect(z.alpha).toBe(1);
      expect(z.color).toBe(mixColor(x.color, y.color, 0.5));
    }
    expect(span(live(m.frame, 'Americas'))).not.toBeCloseTo(span(live(b, 'Americas')), 3);
    expect(m.frame.cx).toBeCloseTo(b.cx, 9);
    // The total in the hole counts toward its new value.
    expect(m.texts).toContain('353');
    expect(m.fills.every((paint) => paint.alpha > 0)).toBe(true);
  });

  it('opens arriving arcs inside their parent and closes leaving ones beneath the rest', () => {
    const a = draw(before).frame;
    const b = draw(after).frame;
    const m = draw(after, mid(a));
    // Canada arrives under a persisting Americas: half its final share, fading in.
    const canada = live(m.frame, 'Americas\u0000Canada');
    expect(canada.alpha).toBe(0.5);
    expect(shareOf(m.frame, canada)).toBeCloseTo(shareOf(b, live(b, 'Americas\u0000Canada')) * 0.5, 9);
    expect(parentOf(m.frame, canada)!.key).toBe('Americas');
    // France leaves from inside Europe, half closed and fading, painted first.
    const leaving = m.frame.arcs[0];
    expect(leaving).toMatchObject({ key: 'Europe\u0000France', leaving: true, alpha: 0.5 });
    expect(parentOf(m.frame, leaving)!.key).toBe('Europe');
    expect(shareOf(m.frame, leaving)).toBeCloseTo(shareOf(a, live(a, 'Europe\u0000France')) * 0.5, 9);
    expect(m.fills[0].alpha).toBe(0.5);
    // Labels wait until an arriving arc is mostly there.
    expect(draw(after, mid(a, 0.25)).texts).not.toContain('Canada');
    expect(draw(after, mid(a, 0.75)).texts).toContain('Canada');
    expect(draw(after, mid(a, 0.25)).texts).toContain('France');
    expect(draw(after, mid(a, 0.75)).texts).not.toContain('France');
  });

  it('closes a re-ordered arc at its old place while it opens at its new one, with no gap or overlap', () => {
    const first = spec([
      { region: 'A', country: 'a1', revenue: 60 },
      { region: 'B', country: 'b1', revenue: 40 },
      { region: 'C', country: 'c1', revenue: 30 },
    ]);
    const second = spec([
      { region: 'A', country: 'a1', revenue: 60 },
      { region: 'B', country: 'b1', revenue: 20 },
      { region: 'C', country: 'c1', revenue: 50 },
    ]);
    const a = draw(first).frame;
    const b = draw(second).frame;
    const m = draw(second, mid(a, 0.25));
    expectTiled(m.frame);
    const roots = m.frame.arcs.filter((arc) => arc.depth === 0).sort((x, y) => x.a0 - y.a0);
    expect(roots.map((arc) => [arc.key, Boolean(arc.leaving)])).toEqual([['A', false], ['B', true], ['C', false], ['B', false]]);
    expect(shareOf(m.frame, roots[1])).toBeCloseTo(shareOf(a, live(a, 'B')) * 0.75, 9);
    expect(shareOf(m.frame, roots[3])).toBeCloseTo(shareOf(b, live(b, 'B')) * 0.25, 9);
    // A moving arc keeps its color and full strength; its name stays with the larger copy.
    expect(roots[1].alpha).toBe(1);
    expect([roots[1].labelled, roots[3].labelled]).toEqual([true, false]);
    // Each copy carries its own children.
    const kids = m.frame.arcs.filter((arc) => arc.key === 'B\u0000b1');
    expect(kids.map((kid) => parentOf(m.frame, kid)!.id).sort()).toEqual([roots[1].id, roots[3].id].sort());
    // Interrupting the move continues from the frame on screen.
    const back = draw(first, mid(m.frame, 0.5)).frame;
    expectTiled(back);
    expect(draw(first, mid(m.frame, 1)).log).toEqual(draw(first).log);
  });

  it('opens a brand-new family whose children ride along with it', () => {
    const a = draw(before).frame;
    const next = spec([...(before.data as Datum[]), { region: 'Africa', country: 'Kenya', revenue: 40 }]);
    const b = draw(next).frame;
    const m = draw(next, mid(a, 0.25)).frame;
    expectTiled(m);
    const africa = live(m, 'Africa');
    expect(africa.alpha).toBe(0.25);
    expect(span(africa)).toBeCloseTo(span(live(b, 'Africa')) * 0.25, 9);
    const kenya = live(m, 'Africa\u0000Kenya');
    expect(kenya.a0).toBeCloseTo(africa.a0, 9);
    expect(kenya.a1).toBeCloseTo(africa.a1, 9);
    expect(kenya.alpha).toBe(0.25);
  });

  it('fades a changed highlight rather than snapping', () => {
    const a = draw(before).frame;
    const emphasis = { match: (row: Datum) => row.region === 'Asia', dim: 0.2 };
    const m = draw(before, { ...mid(a), emphasis });
    expect(live(m.frame, 'Europe').emph).toBeCloseTo(0.6, 9);
    expect(live(m.frame, 'Asia').emph).toBe(1);
  });

  it('paints exactly the static frame at t = 1 or without a morph source', () => {
    const a = draw(before).frame;
    const b = draw(after);
    const settled = draw(after, mid(a, 1));
    expect(settled.log).toEqual(b.log);
    expect(settled.html).toEqual(b.html);
    expect(draw(after, { morphProgress: 0.5 }).log).toEqual(b.log);
    expect(draw(after, { morphProgress: 0.5, morphFrom: { not: 'a frame' } }).log).toEqual(b.log);
    // t = 0 reproduces the frame that was on screen (arriving slots are still closed).
    const start = draw(after, mid(a, 0)).frame;
    for (const arc of a.arcs) {
      const copy = start.arcs.find((other) => other.key === arc.key && span(other) > 1e-12)!;
      expect(copy.a0).toBeCloseTo(arc.a0, 9);
      expect(copy.a1).toBeCloseTo(arc.a1, 9);
    }
    expect(start.arcs.filter((arc) => span(arc) > 1e-12)).toHaveLength(a.arcs.length);
  });

  it('closes the arcs on screen when no values remain, and stashes nothing to morph from', () => {
    const a = draw(before).frame;
    const empty = spec([{ region: 'Europe', country: 'Germany', revenue: 0 }]);
    const m = draw(empty, mid(a));
    expect(m.fills.map((paint) => paint.alpha)).toEqual(Array(8).fill(0.5));
    expect(m.frame.arcs.every((arc) => arc.leaving && span(arc) <= span(live(a, arc.key)) / 2 + 1e-9)).toBe(true);
    expect(m.texts).toContain('No positive values');
    expect(draw(empty).frame.arcs).toEqual([]);
  });
});
