// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChoroplethSpec, GeoFeature } from '../spec/types';
import type { Surface } from '../render/surface';
import type { Datum } from '../types';
import { resolveTheme } from '../theme';
import { rgbaToCss, sequential } from '../color';
import { drawChoropleth } from './choropleth';
import { mixColor, morphFrameOf } from './morphFrame';
import type { RenderContext } from './index';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

interface Paint { fill: string; alpha: number; x0: number; x1: number }

const SIZE = { width: 640, height: 400 };
const tokens = resolveTheme('light');

/** Draw on a recording surface, collecting every filled polygon (color, alpha, x-extent) and the full call log. */
function draw(spec: ChoroplethSpec, context?: RenderContext) {
  const fills: Paint[] = [];
  const log: unknown[] = [];
  let xs: number[] = [];
  const stub = createCanvasStub({
    ...SIZE,
    measure: (text) => String(text).length * 6,
    onCall(name, args, state) {
      log.push([name, ...args]);
      if (name === 'beginPath') xs = [];
      if (name === 'moveTo' || name === 'lineTo') xs.push(args[0] as number);
      if (name === 'fill' && xs.length) {
        fills.push({ fill: String(state.fillStyle), alpha: Number(state.globalAlpha), x0: Math.min(...xs), x1: Math.max(...xs) });
      }
    },
    onSet: (name, value) => log.push(['=', name, value]),
  });
  const surface = { ...SIZE, marks: { ctx: stub.ctx }, overlay: document.createElement('div') } as unknown as Surface;
  drawChoropleth(surface, spec, tokens, SIZE, context);
  return { fills, log, frame: morphFrameOf<Array<{ key: string }>>(surface, 'choropleth') };
}

const square = (id: string, x: number): GeoFeature => ({
  type: 'Feature',
  properties: { id },
  geometry: { type: 'Polygon', coordinates: [[[x, 0], [x + 1, 0], [x + 1, 1], [x, 1], [x, 0]]] },
});

const spec = (data: Datum[], features = [square('A', 0), square('B', 1), square('C', 2)]): ChoroplethSpec => ({
  type: 'choropleth',
  geo: { type: 'FeatureCollection', features },
  data,
  encoding: { key: { field: 'region' }, color: { field: 'value' } },
  featureId: 'id',
  projection: 'identity',
});

const before = spec([{ region: 'A', value: 1 }, { region: 'B', value: 5 }, { region: 'C', value: 9 }]);
const after = spec([{ region: 'A', value: 9 }, { region: 'B', value: 5 }, { region: 'C', value: 1 }]);

const mid = (from: unknown, t = 0.5): RenderContext => ({ morphProgress: t, morphFrom: from });

describe('drawChoropleth — update morph', () => {
  it('stashes the regions it draws keyed by feature', () => {
    expect(draw(before).frame?.map((region) => region.key)).toEqual(['A', 'B', 'C']);
  });

  it('recolors regions in place mid-morph, along the color ramp', () => {
    const a = draw(before);
    const b = draw(after);
    const m = draw(after, mid(a.frame));
    expect(m.fills).toHaveLength(3);
    m.fills.forEach((paint, i) => expect(paint).toMatchObject({ x0: b.fills[i].x0, x1: b.fills[i].x1, alpha: 1 }));
    // A and C swap ends of the scale, so both pass through the ramp's own midpoint
    // (a straight mix of its two ends would cut through a duller, greyer tone).
    const midTone = rgbaToCss(sequential('teal')(0.5));
    expect(m.fills[0].fill).toBe(midTone);
    expect(m.fills[2].fill).toBe(midTone);
    expect(m.fills[0].fill).not.toBe(mixColor(a.fills[0].fill, b.fills[0].fill, 0.5));
    expect(m.fills[1].fill).toBe(b.fills[1].fill);
    // The frame on screen remembers where it is on the ramp, so an interruption resumes from there.
    expect(m.frame?.[0]).toMatchObject({ ramp: { scheme: 'teal', at: 0.5 } });
  });

  it('recolors a region that gains data from the no-data fill', () => {
    const a = draw(spec([{ region: 'A', value: 1 }, { region: 'C', value: 9 }]));
    const b = draw(after);
    const m = draw(after, mid(a.frame));
    expect(m.fills[1].fill).toBe(mixColor(a.fills[1].fill, b.fills[1].fill, 0.5));
  });

  it('fades out regions leaving the map beneath the rest, and fades in arriving ones', () => {
    const a = draw(before);
    const features = [square('A', 0), square('B', 1), square('D', 2)];
    const next = spec([{ region: 'A', value: 1 }, { region: 'B', value: 5 }, { region: 'D', value: 9 }], features);
    const b = draw(next);
    const m = draw(next, mid(a.frame));
    expect(m.fills.map((paint) => paint.alpha)).toEqual([0.5, 1, 1, 0.5]);
    expect(m.fills[0]).toMatchObject({ x0: a.fills[2].x0, x1: a.fills[2].x1, fill: a.fills[2].fill });
    expect(m.fills[3]).toMatchObject({ x0: b.fills[2].x0, x1: b.fills[2].x1, fill: b.fills[2].fill });
  });

  it('fades a changed highlight rather than snapping', () => {
    const a = draw(before);
    const emphasis = { match: (row: Datum) => row.region === 'B', dim: 0.2 };
    expect(draw(before, { ...mid(a.frame), emphasis }).fills.map((paint) => paint.alpha)).toEqual([0.6, 1, 0.6]);
  });

  it('paints exactly the static frame at t = 1 or without a morph source', () => {
    const a = draw(before);
    const b = draw(after);
    expect(draw(after, mid(a.frame, 1)).log).toEqual(b.log);
    expect(draw(after, { morphProgress: 0.5 }).log).toEqual(b.log);
  });

  it('fades out the regions on screen when the map empties, and stashes nothing to morph from', () => {
    const a = draw(before);
    const m = draw(spec([], []), mid(a.frame));
    expect(m.fills.map((paint) => paint.alpha)).toEqual([0.5, 0.5, 0.5]);
    expect(draw(spec([], [])).frame).toEqual([]);
  });
});
