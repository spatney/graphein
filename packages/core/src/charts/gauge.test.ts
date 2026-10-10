// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { ChartSpec, GaugeSpec } from '../spec/types';
import { validateSpec } from '../spec/validate';
import type { Surface } from '../render/surface';
import { resolveTheme } from '../theme';
import { drawGauge } from './gauge';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number } {
  const stub = createCanvasStub({ width: 600, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length
  };
}

function makeSurface(ctx: CanvasRenderingContext2D): Surface {
  return {
    marks: { ctx },
    overlay: document.createElement('div'),
    width: 600,
    height: 400,
  } as unknown as Surface;
}

describe('validateSpec — gauge', () => {
  it('accepts a literal-value gauge', () => {
    expect(validateSpec({ type: 'gauge', value: 72, max: 100 }).errors).toEqual([]);
  });

  it('requires max', () => {
    expect(errPaths({ type: 'gauge', value: 72 } as unknown as ChartSpec)).toContain('max');
  });

  it('requires value', () => {
    expect(errPaths({ type: 'gauge', max: 100 } as unknown as ChartSpec)).toContain('value');
  });

  it('accepts compare, legend, and label overrides', () => {
    expect(
      validateSpec({
        type: 'gauge',
        value: 0.63,
        max: 1,
        compare: 0.58,
        legend: true,
        valueLabel: 'Actual',
        compareLabel: 'Prior period',
        trackLabel: 'Target',
      }).errors,
    ).toEqual([]);
  });

  it('rejects a non-boolean legend', () => {
    expect(errPaths({ type: 'gauge', value: 1, max: 2, legend: 'yes' } as unknown as ChartSpec)).toContain('legend');
  });

  it('rejects a malformed compare value', () => {
    expect(errPaths({ type: 'gauge', value: 1, max: 2, compare: {} } as unknown as ChartSpec)).toContain(
      'compare.field',
    );
  });
});

describe('drawGauge — smoke', () => {
  it('renders a literal value and emits formatted overlay text', () => {
    const { ctx, calls } = fakeContext();
    const surface = makeSurface(ctx);
    const spec: GaugeSpec = { type: 'gauge', value: 72, max: 100, format: ',.0f', title: 'Health score' };

    drawGauge(surface, spec, resolveTheme('light'), { width: 600, height: 400 });

    expect(calls()).toBeGreaterThan(0);
    expect(surface.overlay.textContent ?? '').toContain('72');
  });

  it('renders an aggregated field value with bands and supports hover', () => {
    const { ctx } = fakeContext();
    const surface = makeSurface(ctx);
    const spec: GaugeSpec = {
      type: 'gauge',
      data: [{ score: 70 }, { score: 80 }, { score: 90 }],
      value: { field: 'score', aggregate: 'mean' },
      max: 100,
      target: 85,
      bands: [{ to: 60 }, { to: 80 }, { to: 100 }],
      label: 'Average score',
    };

    const model = drawGauge(surface, spec, resolveTheme('light'), { width: 600, height: 400 });

    expect(model).toBeTruthy();
    expect(model?.hitTest(300, 190)).not.toBeNull();
  });

  it('sweeps the readout from min toward the value (sweepProgress)', () => {
    const { ctx } = fakeContext();
    const surface = makeSurface(ctx);
    const spec: GaugeSpec = { type: 'gauge', value: 80, max: 100, format: ',.0f' };

    drawGauge(surface, spec, resolveTheme('light'), { width: 600, height: 400 }, { sweepProgress: 0.5 });

    // value 80 from min 0 at half progress → readout shows 40.
    expect(surface.overlay.textContent ?? '').toContain('40');
  });

  it('draws a comparison arc and a legend naming the arcs', () => {
    const { ctx } = fakeContext();
    const surface = makeSurface(ctx);
    const spec: GaugeSpec = {
      type: 'gauge',
      value: 0.63,
      compare: 0.58,
      max: 1,
      format: '.0%',
      label: 'Percent to target',
      valueLabel: 'Actual',
      compareLabel: 'Prior period',
      trackLabel: 'Target',
    };

    drawGauge(surface, spec, resolveTheme('light'), { width: 600, height: 360 });

    const text = surface.overlay.textContent ?? '';
    expect(text).toContain('63%');
    expect(text).toContain('Actual');
    expect(text).toContain('Prior period');
    expect(text).toContain('Target');
  });

  it('omits the legend by default when there is no comparison', () => {
    const { ctx } = fakeContext();
    const surface = makeSurface(ctx);

    drawGauge(surface, { type: 'gauge', value: 42, max: 100 }, resolveTheme('light'), { width: 600, height: 360 });

    expect(surface.overlay.textContent ?? '').not.toContain('Actual');
  });
});

interface DialStroke {
  arc: number[];
  width: number;
  cap: unknown;
}

/** Records each dial `arc` call with the stroke width/cap it was painted with. */
function recordDial(spec: GaugeSpec, sweepProgress?: number) {
  const strokes: DialStroke[] = [];
  const dots: number[][] = [];
  let pending: number[] | null = null;
  const stub = createCanvasStub({
    width: 600,
    height: 400,
    measure: (text) => String(text).length * 6,
    onCall(name, args, state) {
      if (name === 'beginPath') pending = null;
      if (name === 'arc') pending = args as number[];
      if (name === 'stroke' && pending) strokes.push({ arc: pending, width: Number(state.lineWidth), cap: state.lineCap });
      if (name === 'fill' && pending) dots.push(pending);
    },
  });
  drawGauge(makeSurface(stub.ctx), spec, resolveTheme('light'), { width: 600, height: 400 },
    sweepProgress == null ? undefined : { sweepProgress });
  return { strokes, dots, calls: stub.calls };
}

describe('drawGauge — dial geometry', () => {
  it('strokes true circular arcs with round caps instead of faceted polylines', () => {
    const { strokes, calls } = recordDial({ type: 'gauge', value: 72, max: 100 });

    expect(strokes).toHaveLength(2);
    expect(strokes.every((s) => s.cap === 'round')).toBe(true);
    expect(calls.filter((c) => c.name === 'lineTo')).toHaveLength(0);
  });

  it('insets the round caps so the value arc ends exactly at the value angle', () => {
    const { strokes } = recordDial({ type: 'gauge', value: 80, max: 100 });
    const [track, value] = strokes;
    const [cx, cy, r, start, end] = value.arc;
    const capAngle = Math.asin(value.width / 2 / r);
    // Canvas angles are the dial angle negated: π (left) → 0 (right).
    expect(-start + capAngle).toBeCloseTo(Math.PI, 9);
    expect(-end - capAngle).toBeCloseTo(Math.PI * 0.2, 9);
    expect(track.arc.slice(0, 3)).toEqual([cx, cy, r]);
    expect(-track.arc[4] - capAngle).toBeCloseTo(0, 9);
    // The cap's outermost point is tangent to the radial line at the value angle.
    const capCentre = { x: cx + r * Math.cos(end), y: cy + r * Math.sin(end) };
    const radial = { x: Math.cos(-Math.PI * 0.2), y: Math.sin(-Math.PI * 0.2) };
    const distance = Math.abs((capCentre.x - cx) * radial.y - (capCentre.y - cy) * radial.x);
    expect(distance).toBeCloseTo(value.width / 2, 9);
  });

  it('draws a start-aligned dot rather than an inverted arc for a tiny value', () => {
    const { strokes, dots } = recordDial({ type: 'gauge', value: 0.1, max: 100 });

    expect(strokes).toHaveLength(1);
    expect(dots).toHaveLength(1);
    const [, , radius, from, to] = dots[0];
    expect(radius).toBeCloseTo(strokes[0].width / 2, 9);
    expect([from, to]).toEqual([0, Math.PI * 2]);
  });

  it('separates the comparison ring from the value ring with a clean gap', () => {
    const { strokes } = recordDial({ type: 'gauge', value: 63, compare: 58, max: 100 });
    const [outer, , inner] = strokes;
    const gap = (outer.arc[2] - outer.width / 2) - (inner.arc[2] + inner.width / 2);
    expect(gap).toBeGreaterThanOrEqual(3);
  });

  it('keeps sketch mode on the hand-drawn polyline path', () => {
    const { calls } = recordDial({ type: 'gauge', value: 72, max: 100, sketch: true });

    expect(calls.filter((c) => c.name === 'arc')).toHaveLength(0);
    expect(calls.filter((c) => c.name === 'bezierCurveTo' || c.name === 'quadraticCurveTo').length).toBeGreaterThan(0);
  });

  it('paints the final sweep frame exactly like a static draw', () => {
    const spec: GaugeSpec = { type: 'gauge', value: 63, compare: 58, target: 70, max: 100 };
    expect(recordDial(spec, 1).calls).toEqual(recordDial(spec).calls);
  });
});
