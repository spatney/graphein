// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from './render';
import type { BarSpec, BoxSpec, PieSpec } from '../spec/types';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

const barSpec = (over: Partial<BarSpec> = {}): BarSpec => ({
  type: 'bar',
  dimensions: { width: 420, height: 260, autoResize: false },
  data: [
    { category: 'A', value: 2 },
    { category: 'B', value: 5 },
    { category: 'C', value: 3 },
  ],
  encoding: { x: { field: 'category' }, y: { field: 'value' } },
  animation: false,
  ...over,
});

const calls: string[] = [];
let frames: Array<(time: number) => void> = [];
let now = 0;
let previous: {
  anim: boolean | undefined;
  raf: typeof requestAnimationFrame;
  caf: typeof cancelAnimationFrame;
};

function step(ms: number): void {
  now += ms;
  const due = frames;
  frames = [];
  for (const frame of due) frame(now);
}

function settle(): void {
  for (let i = 0; i < 100 && frames.length; i++) step(16);
}

beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6, onCall: (name) => calls.push(name) });
});
afterAll(() => restoreCanvasStub());

beforeEach(() => {
  previous = {
    anim: globalThis.__GRAPHEIN_DISABLE_ANIM,
    raf: globalThis.requestAnimationFrame,
    caf: globalThis.cancelAnimationFrame,
  };
  globalThis.__GRAPHEIN_DISABLE_ANIM = false;
  globalThis.requestAnimationFrame = ((cb: (time: number) => void) => frames.push(cb)) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => undefined) as typeof cancelAnimationFrame;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  frames = [];
  calls.length = 0;
});

afterEach(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = previous.anim;
  globalThis.requestAnimationFrame = previous.raf;
  globalThis.cancelAnimationFrame = previous.caf;
  vi.restoreAllMocks();
});

function mount(): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return host;
}

describe('update morphs', () => {
  it('morphs bar geometry on update instead of cross-fading the bitmap', () => {
    const host = mount();
    const chart = render(host, barSpec());
    try {
      calls.length = 0;
      chart.update(barSpec({ animation: { duration: 120 }, data: [{ category: 'A', value: 6 }, { category: 'B', value: 1 }, { category: 'C', value: 4 }] }));
      expect(frames.length).toBeGreaterThan(0);
      // Animation frames repaint geometry; a cross-fade would composite bitmaps.
      calls.length = 0;
      step(60);
      expect(calls).not.toContain('drawImage');
      expect(calls.filter((name) => name === 'fill').length).toBeGreaterThanOrEqual(3);
      settle();
      expect(frames).toHaveLength(0);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('keeps report evidence on the final frame while a morph is in flight', () => {
    const host = mount();
    const chart = render(host, barSpec());
    try {
      const next = barSpec({ animation: { duration: 200 }, data: [{ category: 'A', value: 1 }, { category: 'B', value: 9 }] });
      chart.update(next);
      step(50);
      const midflight = chart.report();
      const reference = render(mount(), { ...next, animation: false });
      expect(midflight.evidence?.marks).toEqual(reference.report().evidence?.marks);
      expect(midflight.diagnostics).toEqual(reference.report().diagnostics);
      reference.destroy();
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('morphs selection-driven redraws such as highlights', () => {
    const host = mount();
    const chart = render(host, barSpec({ animation: { duration: 120 }, params: [{ name: 'pick', select: { type: 'point', fields: ['category'] } }], highlight: { param: 'pick' } }));
    try {
      settle();
      calls.length = 0;
      chart.setSelection('pick', { kind: 'point', fields: ['category'], tuples: [['B']] });
      chart.report();
      expect(frames.length).toBeGreaterThan(0);
      step(40);
      expect(calls).not.toContain('drawImage');
      expect(calls).toContain('fill');
      settle();
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('snaps when the update opts out of animation', () => {
    const host = mount();
    const chart = render(host, barSpec());
    try {
      chart.update(barSpec({ data: [{ category: 'A', value: 4 }] }));
      expect(frames).toHaveLength(0);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('re-balances pie slices on update instead of cross-fading', () => {
    const host = mount();
    const pie = (data: Array<{ k: string; v: number }>, animation: PieSpec['animation'] = false): PieSpec => ({
      type: 'pie',
      dimensions: { width: 420, height: 260, autoResize: false },
      data,
      encoding: { theta: { field: 'v' }, color: { field: 'k' } },
      animation,
    });
    const chart = render(host, pie([{ k: 'a', v: 1 }, { k: 'b', v: 1 }, { k: 'c', v: 1 }]));
    try {
      const next = pie([{ k: 'a', v: 3 }, { k: 'b', v: 1 }], { duration: 120 });
      chart.update(next);
      expect(frames.length).toBeGreaterThan(0);
      calls.length = 0;
      step(60);
      expect(calls).not.toContain('drawImage');
      expect(calls).toContain('fill');
      // Re-balancing frames (with the leaving slice still closing) never reach the report.
      const reference = render(mount(), { ...next, animation: false });
      expect(chart.report().evidence?.marks).toEqual(reference.report().evidence?.marks);
      reference.destroy();
      settle();
      expect(frames).toHaveLength(0);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('glides box plots to their new quartiles instead of cross-fading', () => {
    const host = mount();
    const box = (data: Array<{ tier: string; ms: number }>, animation: BoxSpec['animation'] = false): BoxSpec => ({
      type: 'box',
      dimensions: { width: 420, height: 260, autoResize: false },
      data,
      encoding: { x: { field: 'tier' }, y: { field: 'ms' } },
      animation,
    });
    const rows = (scale: number) => ['Free', 'Pro'].flatMap((tier, t) =>
      [80, 95, 110, 120, 135, 150].map((ms) => ({ tier, ms: Math.round(ms * scale * (1 + t * 0.3)) })));
    const chart = render(host, box(rows(1)));
    try {
      const next = box([...rows(1.4), { tier: 'Team', ms: 90 }, { tier: 'Team', ms: 130 }], { duration: 120 });
      chart.update(next);
      expect(frames.length).toBeGreaterThan(0);
      calls.length = 0;
      step(60);
      expect(calls).not.toContain('drawImage');
      expect(calls).toContain('stroke');
      const reference = render(mount(), { ...next, animation: false });
      expect(chart.report().evidence?.marks).toEqual(reference.report().evidence?.marks);
      reference.destroy();
      settle();
      expect(frames).toHaveLength(0);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('falls back to a cross-fade when the mark kinds differ', () => {
    const host = mount();
    const chart = render(host, barSpec());
    try {
      calls.length = 0;
      chart.update({
        type: 'line',
        dimensions: { width: 420, height: 260, autoResize: false },
        data: [{ x: 1, y: 2 }, { x: 2, y: 3 }],
        encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } },
        animation: { duration: 120 },
      });
      step(40);
      expect(calls).toContain('drawImage');
      settle();
    } finally {
      chart.destroy();
      host.remove();
    }
  });
});
