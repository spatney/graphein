// @vitest-environment jsdom
/**
 * Work budgets: how much a chart does, rather than how long it takes.
 *
 * Timings vary with the machine, but what makes a chart slow is repeated or
 * wasted work, and that can be counted exactly: canvas calls, measured labels,
 * elements, parsed dates. Each budget is generous next to what is needed now and
 * far below what the mistake it guards against would cost. For timings, run
 * `npm run bench`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartSpec } from '../spec/types';
import { createCanvasStub, type CanvasStub } from '../test/canvasStub';
import { setMeasureContext } from '../render/text';
import { render, type ChartInstance } from './render';
import { renderToContext } from './headless';

const size = { width: 800, height: 400 };
const range = <T,>(n: number, row: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => row(i));

let measured = 0;
let restore: () => void;
beforeEach(() => {
  measured = 0;
  const context = { font: '', measureText: (text: string) => { measured++; return { width: text.length * 6 }; } };
  restore = setMeasureContext(context as unknown as CanvasRenderingContext2D);
});
afterEach(() => { restore(); vi.restoreAllMocks(); });

function draw(spec: ChartSpec): CanvasStub {
  const canvas = createCanvasStub(size);
  renderToContext({ marks: canvas.ctx, ...size }, spec);
  return canvas;
}
const count = (canvas: CanvasStub, ...names: string[]): number => names.reduce((n, name) => n + canvas.methodCalls(name), 0);

describe('drawing is bounded by the screen, not the data', () => {
  const walk = range(200_000, (i) => ({ x: i, y: (i * 7919) % 100, s: `S${i % 4}` }));
  const encoding = { x: { field: 'x' }, y: { field: 'y' } };

  it('strokes a long line with about one vertex per pixel', () => {
    expect(count(draw({ type: 'line', data: walk, encoding }), 'lineTo', 'moveTo')).toBeLessThan(size.width * 2);
  });

  it('draws one mark per pixel of a dense scatter at most', () => {
    const cloud = range(300_000, (i) => ({ x: (i * 7919) % 1000, y: (i * 104_729) % 1000 }));
    expect(count(draw({ type: 'scatter', data: cloud, encoding }), 'fillRect', 'arc')).toBeLessThan(size.width * size.height);
  });

  it('fills heatmap cells without saving canvas state for each', () => {
    const cells = range(10_000, (i) => ({ x: `x${i % 100}`, y: `y${Math.floor(i / 100)}`, v: i }));
    const canvas = draw({ type: 'heatmap', data: cells, encoding: { ...encoding, color: { field: 'v' } } });
    expect(count(canvas, 'fillRect', 'fill')).toBeLessThan(11_000);
    expect(count(canvas, 'beginPath')).toBeLessThan(1000);
  });
});

describe('text', () => {
  it('measures only labels that could be shown', () => {
    const bars = range(10_000, (i) => ({ x: `Category number ${i}`, y: i }));
    draw({ type: 'bar', data: bars, encoding: { x: { field: 'x' }, y: { field: 'y' } } });
    expect(measured).toBeLessThan(600);
  });
});

describe('a mounted chart', () => {
  let chart: ChartInstance;
  let canvases: CanvasStub[];
  beforeEach(() => {
    canvases = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      const canvas = createCanvasStub(size);
      canvases.push(canvas);
      return canvas.ctx as never;
    });
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => { callback(0); return 0; });
  });
  afterEach(() => chart.destroy());

  const mount = (spec: object): void => {
    chart = render(document.createElement('div'), { dimensions: size, animation: false, ...spec } as ChartSpec);
  };

  it('hovers without touching the marks or rescanning the rows', () => {
    let reads = 0;
    const data = range(50_000, (i) => ({ x: i, get y() { reads++; return i % 100; } }));
    mount({ type: 'line', data, encoding: { x: { field: 'x' }, y: { field: 'y' } } });
    const move = (x: number) => chart.surface.root.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: 200, bubbles: true }));
    move(300);
    const [marks] = canvases;
    marks.reset();
    reads = 0;
    for (let x = 310; x < 700; x += 10) move(x);
    expect(marks.calls).toHaveLength(0);
    expect(reads).toBe(0);
  });

  it('redraws the same data without parsing it again', () => {
    let reads = 0;
    const data = range(5000, (i) => ({ get x() { reads++; return `2024-01-01T${String(i % 24).padStart(2, '0')}:00`; }, y: i }));
    mount({ type: 'line', data, encoding: { x: { field: 'x', type: 'temporal' }, y: { field: 'y' } } });
    reads = 0;
    chart.resize();
    // What is drawn may look a row up again; the rest of the 5,000 must not be.
    expect(reads).toBeLessThan(3000);
  });

  it('keeps the overlay small however many rows there are', () => {
    const data = range(20_000, (i) => ({ x: `Item ${i}`, y: i }));
    mount({ type: 'bar', data, encoding: { x: { field: 'x' }, y: { field: 'y' } }, labels: true });
    expect(chart.surface.root.querySelectorAll('*').length).toBeLessThan(1500);
  });
});
