// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { clearMorphFrame, lerpValue, mixColor, morphFrameOf, morphInput, morphKeyed, stashMorphFrame } from './morphFrame';

interface Mark {
  key: string;
  x: number;
  alpha: number;
}

const plan = {
  lerp: (a: Mark, b: Mark, t: number): Mark => ({ ...b, x: a.x + (b.x - a.x) * t, alpha: a.alpha + (b.alpha - a.alpha) * t }),
  enter: (b: Mark, t: number): Mark => ({ ...b, alpha: t }),
  exit: (a: Mark, t: number): Mark => ({ ...a, alpha: 1 - t }),
};

describe('morphKeyed', () => {
  const from: Mark[] = [{ key: 'a', x: 0, alpha: 1 }, { key: 'b', x: 10, alpha: 1 }, { key: 'gone', x: 5, alpha: 1 }];
  const to: Mark[] = [{ key: 'b', x: 30, alpha: 1 }, { key: 'a', x: 20, alpha: 1 }, { key: 'new', x: 40, alpha: 1 }];

  it('pairs by key, keeps items aligned with the incoming marks, and returns leavers separately', () => {
    const { items, exits } = morphKeyed(from, to, 0.5, plan);
    expect(items.map((m) => [m.key, m.x, m.alpha])).toEqual([['b', 20, 1], ['a', 10, 1], ['new', 40, 0.5]]);
    expect(exits).toEqual([{ key: 'gone', x: 5, alpha: 0.5 }]);
  });

  it('is exactly the incoming marks at t = 1', () => {
    const { items, exits } = morphKeyed(from, to, 1, plan);
    expect(items).toEqual(to);
    expect(exits).toEqual([]);
  });

  it('pairs repeated keys in order of occurrence', () => {
    const dupFrom: Mark[] = [{ key: 'x', x: 0, alpha: 1 }, { key: 'x', x: 100, alpha: 1 }];
    const dupTo: Mark[] = [{ key: 'x', x: 10, alpha: 1 }, { key: 'x', x: 110, alpha: 1 }];
    expect(morphKeyed(dupFrom, dupTo, 0.5, plan).items.map((m) => m.x)).toEqual([5, 105]);
  });

  it('pairs a persisting duplicate before one that was already leaving when a morph is interrupted', () => {
    // Two 'x' marks shrink to one: the second is leaving. Stash it the way renderers
    // paint (leavers first), then interrupt with a new single 'x'.
    const first = morphKeyed<Mark>(
      [{ key: 'x', x: 0, alpha: 1 }, { key: 'x', x: 100, alpha: 1 }],
      [{ key: 'x', x: 0, alpha: 1 }],
      0.5,
      plan,
    );
    const onScreen = [...first.exits, ...first.items];
    const next = morphKeyed<Mark>(onScreen, [{ key: 'x', x: 20, alpha: 1 }], 0.5, plan);
    expect(next.items[0].x).toBe(10);
    expect(next.exits.map((m) => m.x)).toEqual([100]);
  });

  it('passes unmatched marks through when the plan has no enter/exit', () => {
    const { items, exits } = morphKeyed(from, to, 0.5, { lerp: plan.lerp });
    expect(items[2]).toBe(to[2]);
    expect(exits).toEqual([]);
  });
});

describe('morph helpers', () => {
  it('counts labels at the precision of their endpoints', () => {
    expect(lerpValue(1200, 1450, 0.37)).toBe(1293);
    expect(lerpValue(0.25, 0.4, 0.5)).toBe(0.33);
    expect(lerpValue(3, 7, 1)).toBe(7);
    expect(lerpValue(3, 7, 0)).toBe(3);
  });

  it('mixes colors with exact endpoints and switches unparseable ones at the midpoint', () => {
    expect(mixColor('#ff0000', '#0000ff', 0)).toBe('#ff0000');
    expect(mixColor('#ff0000', '#0000ff', 1)).toBe('#0000ff');
    expect(mixColor('#ff0000', '#0000ff', 0.5)).not.toMatch(/^#(ff0000|0000ff)$/);
    expect(mixColor('url(a)', 'url(b)', 0.4)).toBe('url(a)');
    expect(mixColor('url(a)', 'url(b)', 0.6)).toBe('url(b)');
  });

  it('only reports a morph mid-flight', () => {
    expect(morphInput(undefined)).toBeNull();
    expect(morphInput({ morphProgress: 0.5 })).toBeNull();
    expect(morphInput({ morphProgress: 1, morphFrom: [] })).toBeNull();
    expect(morphInput({ morphProgress: 0.25, morphFrom: [] })).toEqual({ from: [], t: 0.25 });
  });
});

describe('morph frame stash', () => {
  it('is keyed by the owning surface and the chart type', () => {
    installCanvasStub();
    try {
      const surface = new Surface(document.createElement('div'));
      stashMorphFrame(transientSurface(surface), 'funnel', [1, 2]);
      expect(morphFrameOf(surface, 'funnel')).toEqual([1, 2]);
      expect(morphFrameOf(surface, 'treemap')).toBeUndefined();
      clearMorphFrame(surface);
      expect(morphFrameOf(surface, 'funnel')).toBeUndefined();
    } finally {
      restoreCanvasStub();
    }
  });
});
