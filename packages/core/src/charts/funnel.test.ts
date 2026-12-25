// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { FunnelSpec } from '../spec/types';
import { renderToContext } from '../runtime/headless';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { boxesOverlap, LabelLedger } from '../render/labelLedger';
import { buildStages, drawFunnel, funnelPercents } from './funnel';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const funnelSpec = (over: Partial<FunnelSpec> = {}): FunnelSpec => ({
  type: 'funnel',
  data: [
    { stage: 'Visited', users: 100 },
    { stage: 'Signed up', users: 50 },
    { stage: 'Purchased', users: 10 },
  ],
  encoding: { stage: { field: 'stage' }, value: { field: 'users' } },
  ...over,
});

describe('validateSpec — funnel', () => {
  it('accepts a basic funnel', () => {
    expect(validateSpec(funnelSpec()).errors).toEqual([]);
  });
});

describe('buildStages', () => {
  it('drops stages that aggregate to non-positive values', () => {
    const stages = buildStages(
      funnelSpec({
        data: [
          { stage: 'Zero', users: 0 },
          { stage: 'Negative', users: -4 },
          { stage: 'Positive', users: 10 },
          { stage: 'Cancelled', users: 3 },
          { stage: 'Cancelled', users: -3 },
        ],
      }),
      resolveTheme('light'),
    );

    expect(stages.map((stage) => [stage.label, stage.value])).toEqual([['Positive', 10]]);
  });
});

describe('funnelPercents', () => {
  it('returns finite first-mode percentages when the first stage is zero', () => {
    const percents = funnelPercents([{ value: 0 }, { value: 25 }], 'first');
    expect(percents).toEqual([0, 0]);
    expect(percents.every(Number.isFinite)).toBe(true);
  });

  it('returns finite previous-mode percentages when a predecessor is zero', () => {
    const percents = funnelPercents([{ value: 100 }, { value: 0 }, { value: 25 }], 'previous');
    expect(percents).toEqual([1, 0, 0]);
    expect(percents.every(Number.isFinite)).toBe(true);
  });
});

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number } {
  const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length
  };
}

describe('drawFunnel — smoke', () => {
  const makeSurface = () => {
    const { ctx, calls } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 640,
      height: 400,
    } as unknown as Surface;
    return { surface, calls };
  };

  it('renders after dropping a leading zero stage without emitting Infinity%', () => {
    const { surface, calls } = makeSurface();
    drawFunnel(
      surface,
      funnelSpec({
        data: [
          { stage: 'Zero', users: 0 },
          { stage: 'Later', users: 25 },
        ],
      }),
      resolveTheme('light'),
      { width: 640, height: 400 },
    );

    expect(calls()).toBeGreaterThan(0);
    const text = surface.overlay.textContent ?? '';
    expect(text).not.toContain('Infinity%');
    expect(text).not.toContain('NaN%');
    expect(text).toContain('100%');
  });

  it('keeps stages right side up when there are more of them than pixels', () => {
    const { ctx } = fakeContext();
    const report = renderToContext({ marks: ctx, width: 400, height: 50 }, funnelSpec({
      data: Array.from({ length: 60 }, (_, i) => ({ stage: `S${i}`, users: 100 - i })),
    }));
    expect(report.evidence?.geometry.nonFinite).toBe(0);
    expect(report.evidence?.marks.visible).toBe(60);
  });

  it('hit-tests the remaining positive stage', () => {
    const { surface } = makeSurface();
    const model = drawFunnel(
      surface,
      funnelSpec({
        data: [
          { stage: 'Zero', users: 0 },
          { stage: 'Later', users: 25 },
        ],
      }),
      resolveTheme('light'),
      { width: 640, height: 400 },
    );

    const hover = model && 'hitTest' in model ? model.hitTest(320, 200) : null;
    expect(hover?.content.title).toBe('Later');
  });

  it('keeps dense stage labels inside the canvas without collisions', () => {
    const { ctx } = fakeContext();
    const labels = new LabelLedger();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      labels,
      width: 240,
      height: 160,
    } as unknown as Surface;

    drawFunnel(
      surface,
      funnelSpec({
        data: Array.from({ length: 24 }, (_, i) => ({
          stage: i % 6 === 0 ? `S${i}` : `Long conversion stage name ${i}`,
          users: 100 - i,
        })),
      }),
      resolveTheme('light'),
      { width: 240, height: 160 },
    );

    const records = labels.byRole('data-label');
    expect(records.length).toBeGreaterThan(0);
    expect(records.length).toBeLessThan(24 * 3);
    for (const record of records) {
      expect(record.box.x).toBeGreaterThanOrEqual(-1e-6);
      expect(record.box.x + record.box.width).toBeLessThanOrEqual(240 + 1e-6);
      expect(record.box.y).toBeGreaterThanOrEqual(-1e-6);
      expect(record.box.y + record.box.height).toBeLessThanOrEqual(160 + 1e-6);
    }
    for (let i = 1; i < records.length; i += 1) {
      for (let j = 0; j < i; j += 1) {
        expect(boxesOverlap(records[i].box, records[j].box, 1)).toBe(false);
      }
    }
  });
});
