// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ComboLayer, ComboSpec } from '../spec/types';
import type { Datum } from '../types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import type { CartesianGeometry } from './geometry';
import type { BarGeometry } from './bar';
import type { LineGeometry } from './line';
import type { ScatterGeometry } from './scatter';
import { drawCombo } from './combo';
import { morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Layer {
  key: string;
  geometry: CartesianGeometry;
}

const tokens = resolveTheme('light');
const size = { width: 600, height: 400 };

const BAR: ComboLayer = { mark: 'bar', encoding: { y: { field: 'revenue' } } };
const LINE: ComboLayer = { mark: 'line', axis: 'right', encoding: { y: { field: 'units' } } };
const SCATTER: ComboLayer = { mark: 'scatter', axis: 'right', encoding: { y: { field: 'units' } } };

const DATA_A = [
  { month: 'Jan', revenue: 100, units: 5 },
  { month: 'Feb', revenue: 200, units: 9 },
  { month: 'Mar', revenue: 150, units: 7 },
];
const DATA_B = [
  { month: 'Jan', revenue: 180, units: 3 },
  { month: 'Feb', revenue: 120, units: 8 },
  { month: 'Mar', revenue: 60, units: 9 },
];

const combo = (data: Datum[], layers: ComboLayer[] = [BAR, LINE]): ComboSpec => ({
  type: 'combo',
  data,
  encoding: { x: { field: 'month' } },
  layers,
});

function surfaceFor(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
}

function draw(spec: ComboSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = surfaceFor(stub);
  drawCombo(surface, spec, tokens, size, context);
  return { surface, stub };
}

const layers = (surface: Surface): Layer[] => morphFrameOf<Layer[]>(surface, 'combo')!;
const layer = <G extends CartesianGeometry>(list: Layer[], key: string): G => list.find((l) => l.key === key)!.geometry as G;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` left on screen. */
function morphFrame(from: ComboSpec, to: ComboSpec, t: number) {
  const source = layers(draw(from).surface);
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = surfaceFor(stub);
  drawCombo(transientSurface(owner), to, tokens, size, { morphProgress: t, morphFrom: source });
  return { stub, frame: layers(owner), from: source, to: layers(draw(to).surface) };
}

describe('combo update morph', () => {
  it('stashes each layer’s drawn geometry keyed by mark and measure', () => {
    const drawn = layers(draw(combo(DATA_A)).surface);
    expect(drawn.map((l) => [l.key, l.geometry.kind])).toEqual([['bar:revenue', 'bar'], ['line:units', 'line']]);
  });

  it('carries bars and line vertices from the frame on screen to the new data', () => {
    const { frame, from, to } = morphFrame(combo(DATA_A), combo(DATA_B), 0.5);
    const bars = layer<BarGeometry>(frame, 'bar:revenue');
    const fromBars = layer<BarGeometry>(from, 'bar:revenue');
    const toBars = layer<BarGeometry>(to, 'bar:revenue');
    expect(bars.marks).toHaveLength(3);
    bars.marks.forEach((mark, i) => {
      expect(mark.key).toBe(toBars.marks[i].key);
      expect(mark.end).toBeCloseTo((fromBars.marks[i].end + toBars.marks[i].end) / 2);
    });
    const line = layer<LineGeometry>(frame, 'line:units').series[0].points;
    const fromLine = layer<LineGeometry>(from, 'line:units').series[0].points;
    const toLine = layer<LineGeometry>(to, 'line:units').series[0].points;
    line.forEach((point, i) => expect(point.y).toBeCloseTo((fromLine[i].y + toLine[i].y) / 2));
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = layers(draw(combo(DATA_A)).surface);
    const still = draw(combo(DATA_B)).stub;
    const last = draw(combo(DATA_B), { morphProgress: 1, morphFrom: from }).stub;
    const plain = draw(combo(DATA_B), { morphFrom: from }).stub;
    expect(last.calls).toEqual(still.calls);
    expect(plain.calls).toEqual(still.calls);
    expect(last.alphas()).toEqual(still.alphas());
    expect(morphFrame(combo(DATA_A), combo(DATA_B), 0.5).stub.calls).not.toEqual(still.calls);
  });

  it('fades an added layer in and a removed layer out (beneath the rest)', () => {
    const added = morphFrame(combo(DATA_A, [BAR]), combo(DATA_A, [BAR, LINE]), 0.25);
    expect(layer<LineGeometry>(added.frame, 'line:units').series[0].alpha).toBeCloseTo(0.25);

    const removed = morphFrame(combo(DATA_A, [BAR, SCATTER]), combo(DATA_A, [BAR]), 0.25);
    expect(removed.frame.map((l) => l.key)).toEqual(['scatter:units', 'bar:revenue']);
    const points = layer<ScatterGeometry>(removed.frame, 'scatter:units').points;
    const source = layer<ScatterGeometry>(removed.from, 'scatter:units').points;
    expect(points).toHaveLength(3);
    points.forEach((point, i) => {
      expect(point.alpha).toBeCloseTo(0.75);
      expect(point.r).toBeCloseTo(source[i].r * 0.75);
    });
  });

  it('grows bars out of the baseline when the data was empty', () => {
    const { frame, to } = morphFrame(combo([], [BAR]), combo(DATA_A, [BAR]), 0.5);
    const bars = layer<BarGeometry>(frame, 'bar:revenue');
    const final = layer<BarGeometry>(to, 'bar:revenue');
    expect(bars.marks).toHaveLength(3);
    bars.marks.forEach((mark, i) => {
      expect(mark.alpha).toBeCloseTo(0.5);
      expect(mark.base).toBeCloseTo(final.marks[i].base);
      expect(mark.end).toBeCloseTo((final.marks[i].base + final.marks[i].end) / 2);
    });
  });
});
