// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BulletSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { transientSurface } from '../render/transient';
import { createCanvasStub, installCanvasStub, restoreCanvasStub, type CanvasStub } from '../test/canvasStub';
import type { RenderContext } from './index';
import { drawBullet } from './bullet';
import { lerpRect, morphFrameOf } from './morphFrame';

beforeAll(() => installCanvasStub({ nullContext: true }));
afterAll(() => restoreCanvasStub());

interface Mark {
  key: string;
  rect: { x: number; y: number; width: number; height: number };
  value: number;
  alpha: number;
}

const tokens = resolveTheme('light');
const size = { width: 600, height: 240 };

const A: BulletSpec = { type: 'bullet', label: 'Revenue', value: 40, target: 70, ranges: [50, 80], max: 100 };
const B: BulletSpec = { type: 'bullet', label: 'Revenue', value: 80, target: 60, ranges: [30, 60, 90], max: 100 };

function surfaceFor(stub: CanvasStub): Surface {
  return { marks: { ctx: stub.ctx }, overlay: document.createElement('div'), width: size.width, height: size.height } as unknown as Surface;
}

function draw(spec: BulletSpec, context?: RenderContext): { surface: Surface; stub: CanvasStub } {
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const surface = surfaceFor(stub);
  drawBullet(surface, spec, tokens, size, context);
  return { surface, stub };
}

const marks = (surface: Surface): Mark[] => morphFrameOf<Mark[]>(surface, 'bullet')!;
const byKey = (list: Mark[], key: string): Mark => list.find((mark) => mark.key === key)!;

/** Draw `to` as an update morph frame at `t` from what a static draw of `from` (or `source`) left on screen. */
function morphFrame(from: BulletSpec | Mark[], to: BulletSpec, t: number) {
  const source = Array.isArray(from) ? from : marks(draw(from).surface);
  const stub = createCanvasStub({ width: size.width, height: size.height, measure: (text) => String(text).length * 6 });
  const owner = surfaceFor(stub);
  drawBullet(transientSurface(owner), to, tokens, size, { morphProgress: t, morphFrom: source });
  const labels = [...owner.overlay.children] as HTMLElement[];
  return { stub, labels, frame: marks(owner), from: source, to: marks(draw(to).surface) };
}

describe('bullet update morph', () => {
  it('stashes keyed bands, the measure bar and the target tick', () => {
    expect(marks(draw(A).surface).map((mark) => mark.key)).toEqual(['range:0', 'range:1', 'range:2', 'value', 'target']);
    expect(marks(draw({ type: 'bullet', value: 3 }).surface).map((mark) => mark.key)).toEqual(['range:0', 'value']);
  });

  it('carries the bar, target tick and bands to their new extents while the value counts', () => {
    const { frame, from, to, labels } = morphFrame(A, B, 0.5);
    const bar = byKey(frame, 'value');
    expect(bar.rect.width).toBeCloseTo((byKey(from, 'value').rect.width + byKey(to, 'value').rect.width) / 2);
    expect(bar.value).toBe(60);
    expect(byKey(frame, 'target').rect.x).toBeCloseTo((byKey(from, 'target').rect.x + byKey(to, 'target').rect.x) / 2);
    const band = lerpRect(byKey(from, 'range:1').rect, byKey(to, 'range:1').rect, 0.5);
    expect(byKey(frame, 'range:1').rect.x).toBeCloseTo(band.x);
    expect(byKey(frame, 'range:1').rect.width).toBeCloseTo(band.width);
    // The new fourth band opens out of the track's far end, so the bands keep tiling the track.
    const bands = frame.filter((mark) => mark.key.startsWith('range:'));
    expect(bands.map((mark) => mark.key)).toEqual(['range:0', 'range:1', 'range:2', 'range:3']);
    for (let i = 0; i < bands.length - 1; i++) expect(bands[i].rect.x + bands[i].rect.width).toBeCloseTo(bands[i + 1].rect.x);
    const last = byKey(to, 'range:3');
    expect(bands[3].rect.x + bands[3].rect.width).toBeCloseTo(last.rect.x + last.rect.width);
    expect(bands[3].alpha).toBeCloseTo(0.5);
    // The measure label counts through the morph.
    expect(labels.map((label) => label.textContent)).toContain('60');
  });

  it('paints exactly the static frame at t = 1 and without a morph', () => {
    const from = marks(draw(A).surface);
    const still = draw(B);
    const last = draw(B, { morphProgress: 1, morphFrom: from });
    const plain = draw(B, { morphFrom: from });
    expect(last.stub.calls).toEqual(still.stub.calls);
    expect(plain.stub.calls).toEqual(still.stub.calls);
    expect(last.surface.overlay.innerHTML).toEqual(still.surface.overlay.innerHTML);
    expect(morphFrame(A, B, 0.5).stub.calls).not.toEqual(still.stub.calls);
  });

  it('fades a removed target tick out on top of the bands, and a new one in', () => {
    const noTarget: BulletSpec = { ...A, target: undefined };
    const leaving = morphFrame(A, noTarget, 0.25);
    expect(leaving.frame[leaving.frame.length - 1]).toMatchObject({ key: 'target', alpha: 0.75 });
    expect(leaving.stub.alphas()).toContain(0.75);
    const arriving = morphFrame(noTarget, A, 0.25);
    expect(byKey(arriving.frame, 'target')).toMatchObject({ alpha: 0.25 });
    expect(byKey(arriving.frame, 'target').rect.x).toBeCloseTo(byKey(arriving.to, 'target').rect.x);
  });

  it('collapses the marks on screen when the value goes missing, and grows them back in', () => {
    const missing: BulletSpec = { type: 'bullet', label: 'Revenue', data: [], value: { field: 'revenue' } };
    expect(marks(draw(missing).surface)).toEqual([]);
    const out = morphFrame(A, missing, 0.5);
    expect(out.frame.map((mark) => mark.key)).toEqual(['range:0', 'range:1', 'range:2', 'value', 'target']);
    expect(out.frame.every((mark) => mark.alpha === 0.5)).toBe(true);
    expect(byKey(out.frame, 'value').rect.width).toBeCloseTo(byKey(out.from, 'value').rect.width / 2);

    const back = morphFrame([], A, 0.5);
    const bar = byKey(back.frame, 'value');
    expect(bar.alpha).toBe(0.5);
    expect(bar.rect.x).toBeCloseTo(byKey(back.to, 'value').rect.x);
    expect(bar.rect.width).toBeCloseTo(byKey(back.to, 'value').rect.width / 2);
    const label = back.labels.find((el) => el.textContent === '40');
    expect(label?.style.opacity).toBe('0.5');
  });
});
