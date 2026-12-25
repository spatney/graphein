// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, type ChartInstance } from './render';
import { starterSpec } from '../spec/templates';
import type { ChartSpec, ChartType } from '../spec/types';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import { morphFrameOf } from '../charts/morphFrame';

/** Custom canvas charts whose updates carry marks to the new data. */
const MORPHING: ChartType[] = [
  'waterfall', 'funnel', 'treemap', 'heatmap', 'calendarHeatmap', 'choropleth',
  'sankey', 'network', 'combo', 'histogram', 'slope', 'dumbbell', 'bullet',
  'radar', 'gantt', 'sunburst', 'candlestick', 'bubbleMap', 'radialBar',
];

const GEOMETRY = new Set(['fillRect', 'strokeRect', 'rect', 'roundRect', 'moveTo', 'lineTo', 'bezierCurveTo', 'quadraticCurveTo', 'arc', 'arcTo', 'ellipse']);
/** Paint state that carries a morph too: color-encoded marks (heatmap cells, map regions) only recolor. */
const STYLES = new Set(['fillStyle', 'strokeStyle', 'globalAlpha']);

type Call = { name: string; args: unknown[] };
const logs = new Map<unknown, Call[]>();
let frames: Array<(time: number) => void> = [];
let now = 0;
let previous: {
  anim: boolean | undefined;
  raf: typeof requestAnimationFrame;
  caf: typeof cancelAnimationFrame;
};

const round = (value: unknown): unknown => (typeof value === 'number' ? Math.round(value * 1000) / 1000 : value);

function logOf(canvas: unknown): Call[] {
  let log = logs.get(canvas);
  if (!log) logs.set(canvas, (log = []));
  return log;
}

beforeAll(() => {
  installCanvasStub({
    measure: (text) => String(text).length * 6,
    onCall: (name, args, state) => logOf(state.canvas).push({ name, args: args.map(round) }),
    onSet: (name, value, state) => {
      // Gradients/patterns are per-context stub objects; record that one was set.
      const paint = typeof value === 'object' && value !== null ? '<paint-server>' : round(value);
      if (STYLES.has(name)) logOf(state.canvas).push({ name: `set:${name}`, args: [paint] });
    },
  });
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
  logs.clear();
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

function mount(): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return host;
}

function marksLog(chart: ChartInstance): Call[] {
  return logOf(chart.surface.marks.ctx.canvas);
}

/** What a frame paints: its geometry and the colors/opacity it paints with. */
const painted = (log: readonly Call[]): Call[] =>
  log.filter((call) => GEOMETRY.has(call.name) || call.name.startsWith('set:'));

const same = (a: readonly Call[], b: readonly Call[]): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The starter spec with every numeric data field nudged up or down per row. */
function perturbed(type: ChartType): ChartSpec {
  const spec = starterSpec(type);
  const factors = [0.6, 1.45, 0.8, 1.25];
  const data = (spec.data ?? []).map((row, index) => Object.fromEntries(Object.entries(row).map(([key, value]) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return [key, value];
    const next = value * factors[index % factors.length];
    return [key, Number.isInteger(value) ? Math.round(next) : next];
  })));
  return { ...spec, data } as ChartSpec;
}

const sized = (spec: ChartSpec, animation: ChartSpec['animation']): ChartSpec =>
  ({ ...spec, dimensions: { width: 560, height: 340, autoResize: false }, animation }) as ChartSpec;

describe.each(MORPHING)('%s update morph', (type) => {
  it('carries its marks to the new data instead of cross-fading', () => {
    const before = sized(starterSpec(type), false);
    const after = sized(perturbed(type), { duration: 160 });
    const chart = render(mount(), before);
    const initial = render(mount(), before);
    const reference = render(mount(), { ...after, animation: false } as ChartSpec);
    try {
      expect(morphFrameOf(chart.surface, type), 'the renderer stashes the marks it drew').toBeDefined();
      const final = painted(marksLog(reference));
      const log = marksLog(chart);
      chart.update(after);
      expect(frames.length, 'an update morph is scheduled').toBeGreaterThan(0);
      log.length = 0;
      step(70);
      expect(log.map((call) => call.name)).not.toContain('drawImage');
      // A frame mid-morph sits between the datasets — whenever they render
      // differently at all (the starter map's two regions sit at both ends of
      // its color ramp either way).
      if (!same(painted(marksLog(initial)), final)) {
        expect(painted(log), 'a mid-morph frame sits between the two datasets').not.toEqual(final);
      }
      // Tween frames are transient: the report keeps describing the final frame.
      const mid = chart.report();
      const settled = reference.report();
      expect(mid.evidence?.marks).toEqual(settled.evidence?.marks);
      expect(mid.diagnostics).toEqual(settled.diagnostics);
      // The last paint (onUpdate(1) + onComplete) is the static frame itself.
      let last: Call[] = [];
      for (let i = 0; i < 100 && frames.length; i++) {
        log.length = 0;
        step(16);
        last = [...log];
      }
      expect(frames).toHaveLength(0);
      expect(painted(last)).toEqual([...final, ...final]);
    } finally {
      chart.destroy();
      initial.destroy();
      reference.destroy();
    }
  });

  it('continues from the frame on screen when interrupted', () => {
    const chart = render(mount(), sized(starterSpec(type), false));
    try {
      chart.update(sized(perturbed(type), { duration: 160 }));
      step(60);
      const log = marksLog(chart);
      log.length = 0;
      chart.update(sized(starterSpec(type), { duration: 160 }));
      expect(frames.length).toBeGreaterThan(0);
      step(16);
      expect(log.map((call) => call.name)).not.toContain('drawImage');
      for (let i = 0; i < 100 && frames.length; i++) step(16);
      expect(frames).toHaveLength(0);
    } finally {
      chart.destroy();
    }
  });
});

describe('custom morph limits', () => {
  const big = (): ChartSpec => ({
    ...starterSpec('heatmap'),
    data: Array.from({ length: 5001 }, (_, i) => ({ day: `d${i % 100}`, hour: `h${Math.floor(i / 100)}`, activity: i })),
  }) as ChartSpec;

  it.each([
    ['from', () => sized(big(), false), () => sized(starterSpec('heatmap'), { duration: 160 })],
    ['to', () => sized(starterSpec('heatmap'), false), () => sized(big(), { duration: 160 })],
  ])('cross-fades instead of morphing %s a very large dataset', (_side, first, second) => {
    const chart = render(mount(), first());
    try {
      const log = marksLog(chart);
      chart.update(second());
      log.length = 0;
      step(40);
      expect(log.map((call) => call.name)).toContain('drawImage');
      for (let i = 0; i < 100 && frames.length; i++) step(16);
    } finally {
      chart.destroy();
    }
  });

  it('fades a map whose outlines are too long to repaint every frame', () => {
    // One region whose border winds across the whole map, a vertex every pixel.
    const border = Array.from({ length: 160 }, (_, r) => Array.from({ length: 500 }, (_v, i) => [r % 2 ? 500 - i : i, r * 2])).flat();
    const map = (lon: number): ChartSpec => sized({
      type: 'bubbleMap',
      projection: 'identity',
      geo: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [border] } }] },
      data: [{ lon, lat: 100 }],
      encoding: { longitude: { field: 'lon' }, latitude: { field: 'lat' } },
    } as ChartSpec, { duration: 160 });
    const chart = render(mount(), map(100));
    try {
      const log = marksLog(chart);
      log.length = 0;
      step(40);
      expect(painted(log), 'the entrance leaves the finished marks alone').toEqual([]);
      for (let i = 0; i < 100 && frames.length; i++) step(16);
      chart.update(map(200));
      log.length = 0;
      step(40);
      expect(log.map((call) => call.name)).toContain('drawImage');
    } finally {
      chart.destroy();
    }
  });
});
