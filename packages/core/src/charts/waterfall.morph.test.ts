// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WaterfallSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawWaterfall } from './waterfall';
import { morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

const tokens = resolveTheme('light');
const size = { width: 600, height: 400 };

const waterfall = (rows: Array<[string, number]>): WaterfallSpec => ({
  type: 'waterfall',
  data: rows.map(([stage, delta]) => ({ stage, delta })),
  encoding: { stage: { field: 'stage' }, value: { field: 'delta' } },
});

interface Painted {
  name: string;
  alpha: number;
  args: unknown[];
}

function draw(spec: WaterfallSpec, context?: RenderContext, transient = false): { surface: Surface; calls: Painted[] } {
  const calls: Painted[] = [];
  const stub = createCanvasStub({
    width: size.width,
    height: size.height,
    measure: (text) => String(text).length * 6,
    onCall: (name, args, state) => calls.push({ name, alpha: Number(state.globalAlpha), args }),
  });
  const owner = { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
  drawWaterfall(transient ? transientSurface(owner) : owner, spec, tokens, size, context);
  return { surface: owner, calls };
}

/** Stroke calls — connectors and gridlines (bars are fills). */
const strokes = (calls: readonly Painted[]) => calls.filter((call) => call.name === 'stroke');

describe('waterfall update morph', () => {
  const before = waterfall([['Start', 100], ['Gone', 20], ['Q2', -30]]);
  const after = waterfall([['Start', 140], ['Q2', -50]]);

  it('stashes one keyed bar per stage', () => {
    const { surface } = draw(before);
    expect(morphFrameOf<Array<{ key: string }>>(surface, 'waterfall')?.map((bar) => bar.key)).toEqual(['Start', 'Gone', 'Q2']);
  });

  it('keeps connectors at the opacity of the bar they leave while a stage collapses away', () => {
    const from = morphFrameOf(draw(before).surface, 'waterfall');
    const { calls } = draw(after, { morphProgress: 0.5, morphFrom: from }, true);
    // Bars are fills; connectors (and gridlines) are strokes — none should pick up the leaving bar's fade.
    expect(strokes(calls).length).toBeGreaterThan(0);
    expect(strokes(calls).every((call) => call.alpha === 1)).toBe(true);
    // The leaving stage still paints, fading, beneath the persisting bars.
    expect(calls.some((call) => call.name === 'fill' && call.alpha > 0 && call.alpha < 1)).toBe(true);
  });

  it('paints the static frame once the morph completes', () => {
    const from = morphFrameOf(draw(before).surface, 'waterfall');
    const done = draw(after, { morphProgress: 1, morphFrom: from }, true).calls;
    const fresh = draw(after).calls;
    const shape = (calls: readonly Painted[]) => calls.map(({ name, alpha, args }) => [name, alpha, args.map((v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v))]);
    expect(shape(done)).toEqual(shape(fresh));
  });

  it('carries the bars between levels mid-morph', () => {
    const before2 = waterfall([['Start', 100], ['Q2', -30]]);
    const from = morphFrameOf(draw(before2).surface, 'waterfall');
    const owner = draw(after, { morphProgress: 0.5, morphFrom: from }, true).surface;
    const mid = morphFrameOf<Array<{ key: string; bar: { delta: number } }>>(owner, 'waterfall')!;
    // Delta labels count between 100 → 140 and −30 → −50.
    expect(mid.map((item) => [item.key, item.bar.delta])).toEqual([['Start', 120], ['Q2', -40]]);
  });
});
