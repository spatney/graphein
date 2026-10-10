// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, type ChartInstance } from './render';
import type { BarSpec, ChartSpec, ScatterSpec, WaterfallSpec } from '../spec/types';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { captureChrome } from '../render/chromeMotion';
import { AXIS_LABELS, AXIS_SCALES, type ScaleFrame } from '../axes/morph';

let frames: Array<(time: number) => void> = [];
let now = 0;
let previous: {
  anim: boolean | undefined;
  raf: typeof requestAnimationFrame;
  caf: typeof cancelAnimationFrame;
};

beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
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
});

afterEach(() => {
  globalThis.__GRAPHEIN_DISABLE_ANIM = previous.anim;
  globalThis.requestAnimationFrame = previous.raf;
  globalThis.cancelAnimationFrame = previous.caf;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function step(ms: number): void {
  now += ms;
  const due = frames;
  frames = [];
  for (const frame of due) frame(now);
}

function settle(): void {
  for (let i = 0; i < 200 && frames.length; i++) step(16);
}

function mount(): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return host;
}

interface Label {
  top: number;
  left: number;
  opacity: number;
}

/** Overlay text by content: its position and opacity. */
function labels(chart: ChartInstance): Map<string, Label> {
  const out = new Map<string, Label>();
  for (const el of chart.surface.overlay.querySelectorAll('div')) {
    const text = el.textContent ?? '';
    if (!text || el.children.length) continue;
    out.set(text, {
      top: parseFloat(el.style.top) || 0,
      left: parseFloat(el.style.left) || 0,
      opacity: el.style.opacity === '' ? 1 : Number(el.style.opacity),
    });
  }
  return out;
}

const between = (value: number, a: number, b: number) =>
  value > Math.min(a, b) + 0.5 && value < Math.max(a, b) - 0.5;

const sized = <T extends ChartSpec>(spec: T): T => ({ ...spec, dimensions: { width: 480, height: 300, autoResize: false } });

const bars = (values: number[], extra: Partial<BarSpec> = {}): BarSpec => sized({
  type: 'bar',
  data: ['A', 'B', 'C'].map((c, i) => ({ c, v: values[i] })),
  encoding: { x: { field: 'c' }, y: { field: 'v' } },
  animation: false,
  ...extra,
});

describe('axis motion on update', () => {
  it('glides shared tick labels with the scale, fades new ones in, and lands on the static frame', () => {
    const chart = render(mount(), bars([10, 20, 30]));
    const next = bars([40, 80, 120], { animation: { duration: 200 } });
    const reference = render(mount(), { ...next, animation: false });
    try {
      const before = labels(chart);
      const after = labels(reference);
      const shared = [...before.keys()].find((text) => after.has(text) && Math.abs(before.get(text)!.top - after.get(text)!.top) > 4);
      expect(shared, 'a tick label present on both scales at different heights').toBeDefined();
      const entering = [...after.keys()].find((text) => !before.has(text) && /^\d/.test(text));
      expect(entering).toBeDefined();

      chart.update(next);
      // The synchronous first tween frame starts exactly where the labels were.
      expect(labels(chart).get(shared!)!.top).toBeCloseTo(before.get(shared!)!.top, 5);
      step(100);
      const mid = labels(chart);
      expect(between(mid.get(shared!)!.top, before.get(shared!)!.top, after.get(shared!)!.top)).toBe(true);
      expect(mid.get(shared!)!.opacity).toBe(1);
      expect(mid.get(entering!)!.opacity).toBeGreaterThan(0);
      expect(mid.get(entering!)!.opacity).toBeLessThan(1);

      settle();
      expect(chart.surface.overlay.innerHTML).toBe(reference.surface.overlay.innerHTML);
    } finally {
      chart.destroy();
      reference.destroy();
    }
  });

  it('continues from the labels on screen when an update interrupts a morph', () => {
    const chart = render(mount(), bars([10, 20, 30]));
    try {
      chart.update(bars([40, 80, 120], { animation: { duration: 200 } }));
      step(90);
      const onScreen = labels(chart);
      chart.update(bars([20, 40, 60], { animation: { duration: 200 } }));
      const resumed = labels(chart);
      for (const [text, label] of resumed) {
        const was = onScreen.get(text);
        if (was && label.opacity > 0.5 && was.opacity > 0.5) expect(Math.abs(label.top - was.top)).toBeLessThan(1);
      }
      settle();
      expect(frames).toHaveLength(0);
    } finally {
      chart.destroy();
    }
  });

  it('moves the axes of custom charts drawn on the shared chrome (waterfall)', () => {
    const waterfall = (scale: number): WaterfallSpec => sized({
      type: 'waterfall',
      data: [{ stage: 'Start', d: 10 * scale }, { stage: 'Up', d: 5 * scale }, { stage: 'Down', d: -3 * scale }],
      encoding: { stage: { field: 'stage' }, value: { field: 'd' } },
      animation: false,
    });
    const chart = render(mount(), waterfall(2));
    const reference = render(mount(), waterfall(4));
    try {
      const before = labels(chart);
      const after = labels(reference);
      const shared = [...before.keys()].find((text) => /^\d/.test(text) && after.has(text) && Math.abs(before.get(text)!.top - after.get(text)!.top) > 4);
      expect(shared).toBeDefined();
      chart.update({ ...waterfall(4), animation: { duration: 200 } });
      step(100);
      expect(between(labels(chart).get(shared!)!.top, before.get(shared!)!.top, after.get(shared!)!.top)).toBe(true);
      settle();
      expect(chart.surface.overlay.innerHTML).toBe(reference.surface.overlay.innerHTML);
    } finally {
      chart.destroy();
      reference.destroy();
    }
  });
});

describe('annotation and trendline motion', () => {
  const target = { type: 'line' as const, axis: 'y' as const, value: 25, label: 'Target' };

  it('carries reference lines and their labels with the scale on update', () => {
    const chart = render(mount(), bars([10, 20, 30], { annotations: [target] }));
    const next = bars([40, 80, 120], { annotations: [target], animation: { duration: 200 } });
    const reference = render(mount(), { ...next, animation: false });
    try {
      const before = labels(chart).get('Target')!.top;
      const after = labels(reference).get('Target')!.top;
      expect(Math.abs(before - after)).toBeGreaterThan(10);
      chart.update(next);
      step(100);
      const mid = labels(chart).get('Target')!;
      expect(between(mid.top, before, after)).toBe(true);
      expect(mid.opacity).toBe(1);
      settle();
      expect(chart.surface.overlay.innerHTML).toBe(reference.surface.overlay.innerHTML);
    } finally {
      chart.destroy();
      reference.destroy();
    }
  });

  it('fades an annotation that the update removes', () => {
    const chart = render(mount(), bars([10, 20, 30], { annotations: [target] }));
    try {
      chart.update(bars([40, 80, 120], { animation: { duration: 200 } }));
      step(100);
      const fading = labels(chart).get('Target');
      expect(fading).toBeDefined();
      expect(fading!.opacity).toBeGreaterThan(0);
      expect(fading!.opacity).toBeLessThan(1);
      settle();
      expect(labels(chart).has('Target')).toBe(false);
    } finally {
      chart.destroy();
    }
  });

  it('holds annotation labels back until the marks have entered', () => {
    const chart = render(mount(), bars([10, 20, 30], { annotations: [target], animation: { duration: 300 } }));
    try {
      expect(labels(chart).get('Target')!.opacity).toBe(0);
      step(120);
      expect(labels(chart).get('Target')!.opacity).toBeLessThan(1);
      settle();
      expect(labels(chart).get('Target')!.opacity).toBe(1);
    } finally {
      chart.destroy();
    }
  });

  it('glides trendline badges to the new fit', () => {
    const scatter = (slope: number, animation: ScatterSpec['animation'] = false): ScatterSpec => sized({
      type: 'scatter',
      data: Array.from({ length: 12 }, (_, i) => ({ x: i, y: 5 + slope * i + ((i * 7) % 5) })),
      encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } },
      trendline: { label: true },
      animation,
    });
    const chart = render(mount(), scatter(1));
    const reference = render(mount(), scatter(-1));
    try {
      const badge = (c: ChartInstance) => [...labels(c).entries()].find(([text]) => text.startsWith('R'))![1];
      const before = badge(chart);
      const after = badge(reference);
      chart.update(scatter(-1, { duration: 200 }));
      step(100);
      const mid = badge(chart);
      expect(between(mid.top, before.top, after.top) || Math.abs(before.top - after.top) < 1).toBe(true);
      settle();
      expect(chart.surface.overlay.innerHTML).toBe(reference.surface.overlay.innerHTML);
    } finally {
      chart.destroy();
      reference.destroy();
    }
  });
});

describe('chrome motion robustness', () => {
  const target = { type: 'line' as const, axis: 'y' as const, value: 25, label: 'Target' };

  it('survives rapid back-to-back updates without piling up chrome', () => {
    const chart = render(mount(), bars([10, 20, 30], { annotations: [target] }));
    try {
      for (let i = 0; i < 300; i++) {
        const avg = { type: 'line' as const, axis: 'y' as const, value: 10 + (i % 17), label: 'Avg' };
        chart.update(bars([10 + (i % 13), 20 + (i % 7), 30 + (i % 11)], { annotations: [target, avg], animation: { duration: 360 } }));
        step(50);
      }
      const chrome = captureChrome(chart.surface);
      // Interrupted blends stay a flat, bounded mix of frames...
      expect((chrome.get(AXIS_SCALES) as ScaleFrame).parts.length).toBeLessThanOrEqual(12);
      // ...and faded-out ticks and annotations are dropped, not carried forward.
      for (const name of [AXIS_LABELS, 'annotations', 'annotations:labels']) {
        expect((chrome.get(name) as Array<{ alpha: number }>).every((item) => item.alpha > 0.002), name).toBe(true);
      }
      expect([...chart.surface.overlay.querySelectorAll('div')].every((el) => el.style.opacity === '' || Number(el.style.opacity) > 0.002)).toBe(true);
      settle();
      expect(frames).toHaveLength(0);
    } finally {
      chart.destroy();
    }
  });

  it('continues reference labels from how far they had entered when an update interrupts the entrance', () => {
    const chart = render(mount(), bars([10, 20, 30], { annotations: [target], animation: { duration: 480 } }));
    try {
      step(130);
      // Early in the entrance the label is still held back.
      expect(labels(chart).get('Target')!.opacity).toBeLessThan(0.05);
      chart.update(bars([40, 80, 120], { annotations: [target], animation: { duration: 200 } }));
      // The morph starts it from there instead of popping it in at full strength.
      expect(labels(chart).get('Target')?.opacity ?? 0).toBeLessThan(0.05);
      step(100);
      const mid = labels(chart).get('Target')!.opacity;
      expect(mid).toBeGreaterThan(0.05);
      expect(mid).toBeLessThan(1);
      settle();
      expect(labels(chart).get('Target')!.opacity).toBe(1);
    } finally {
      chart.destroy();
    }
  });

  it('keeps gutter labels against the moving plot edge when the gutter widens', () => {
    const chart = render(mount(), bars([1, 2, 3]));
    const reference = render(mount(), bars([1000, 2000, 3000]));
    try {
      const rightEdge = (c: ChartInstance): number => {
        const el = [...c.surface.overlay.querySelectorAll('div')].find((d) => d.textContent === '0' && d.style.width !== '')!;
        return parseFloat(el.style.left) + parseFloat(el.style.width);
      };
      const before = rightEdge(chart);
      const after = rightEdge(reference);
      expect(Math.abs(after - before)).toBeGreaterThan(4);
      chart.update(bars([1000, 2000, 3000], { animation: { duration: 200 } }));
      // The first tween frame keeps the labels where they were...
      expect(rightEdge(chart)).toBeCloseTo(before, 3);
      step(100);
      // ...then they travel with the plot edge, in step with the gridlines.
      expect(between(rightEdge(chart), before, after)).toBe(true);
      settle();
      expect(rightEdge(chart)).toBeCloseTo(after, 3);
    } finally {
      chart.destroy();
      reference.destroy();
    }
  });

  it('fades late labels in once under an overshooting easing', () => {
    const chart = render(mount(), bars([10, 20], { annotations: [target], animation: { duration: 500, easing: 'elasticOut' } }));
    try {
      let last = 0;
      for (let i = 0; i < 40 && frames.length; i++) {
        step(16);
        const opacity = labels(chart).get('Target')!.opacity;
        expect(opacity).toBeGreaterThanOrEqual(last - 1e-9);
        last = opacity;
      }
      settle();
      expect(labels(chart).get('Target')!.opacity).toBe(1);
    } finally {
      chart.destroy();
    }
  });
});
