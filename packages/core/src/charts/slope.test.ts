// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartSpec, SlopeSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { boxesOverlap, LabelLedger } from '../render/labelLedger';
import { buildSlopeModel } from '../runtime/slope';
import { drawSlope } from './slope';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as typeof HTMLCanvasElement.prototype.getContext;
});

const rows = [
  { year: '2019', team: 'A', wins: 12 },
  { year: '2024', team: 'A', wins: 18 },
  { year: '2019', team: 'B', wins: 22 },
  { year: '2024', team: 'B', wins: 16 },
];

const slopeSpec = (over: Partial<SlopeSpec> = {}): SlopeSpec => ({
  type: 'slope',
  data: rows,
  encoding: {
    x: { field: 'year' },
    y: { field: 'wins' },
    series: { field: 'team' },
  },
  ...over,
});

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

// --- Validation -----------------------------------------------------------

describe('validateSpec — slope', () => {
  it('accepts a basic slope', () => {
    expect(validateSpec(slopeSpec()).errors).toEqual([]);
  });

  it('requires the series channel', () => {
    const spec = { ...slopeSpec(), encoding: {} } as unknown as ChartSpec;
    const paths = errPaths(spec);
    expect(paths).toContain('encoding.series');
  });
});

// --- Model geometry -------------------------------------------------------

const build = (spec: SlopeSpec, w = 640, h = 400) =>
  buildSlopeModel(spec, resolveTheme('light'), { width: w, height: h });

describe('buildSlopeModel', () => {
  it('groups rows into series with points at the right categories and spans the y data', () => {
    const m = build(slopeSpec());
    expect(m.categories).toEqual(['2019', '2024']);
    expect(m.series).toHaveLength(2);
    expect(m.series.map((s) => s.points.map((p) => p.catKey))).toEqual([
      ['2019', '2024'],
      ['2019', '2024'],
    ]);
    expect(m.series[0].points.map((p) => p.value)).toEqual([12, 18]);
    expect(m.base.y.scale.map(22)).toBeLessThan(m.base.y.scale.map(12));
  });

  it('colors rising and falling series by change when requested', () => {
    const tokens = resolveTheme('light');
    const m = buildSlopeModel(slopeSpec({ colorByChange: true }), tokens, { width: 640, height: 400 });
    expect(m.series.find((s) => s.key === 'A')?.color).toBe(tokens.color.positive);
    expect(m.series.find((s) => s.key === 'B')?.color).toBe(tokens.color.negative);
  });

  it('reserves a measure-title gutter separately from hidden numeric tick labels', () => {
    const plain = build(slopeSpec());
    const titled = build(slopeSpec({
      encoding: { ...slopeSpec().encoding, y: { field: 'wins', title: 'Measure units' } },
      axes: { y: { labels: false } },
    }));
    expect(titled.plot.x).toBeGreaterThan(plain.plot.x);
    expect(titled.base.spec.axes?.y).toMatchObject({ show: true, labels: false });
    expect(titled.base.spec.encoding.y.title).toBe('Measure units');
  });
});

// --- End-to-end draw smoke ------------------------------------------------

function fakeContext(): {
  ctx: CanvasRenderingContext2D;
  calls: () => number;
  alphas: number[];
  lineWidths: number[];
  arcRadii: number[];
} {
  let count = 0;
  const alphas: number[] = [];
  const lineWidths: number[] = [];
  const arcRadii: number[] = [];
  const grad = { addColorStop() {} };
  const data: Record<string, unknown> = {
    canvas: { width: 640, height: 400 },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (t: string) => ({ width: String(t).length * 6 }),
    setLineDash() {},
  };
  const ctx = new Proxy(data, {
    get(t, prop: string) {
      if (prop in t) return t[prop];
      return (...args: unknown[]) => {
        if (prop === 'arc') arcRadii.push(args[2] as number);
        void args;
        count++;
        return undefined;
      };
    },
    set(t, prop: string, value) {
      if (prop === 'globalAlpha') alphas.push(value as number);
      if (prop === 'lineWidth') lineWidths.push(value as number);
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls: () => count, alphas, lineWidths, arcRadii };
}

describe('drawSlope — smoke', () => {
  const makeSurface = (width = 640, height = 400) => {
    const { ctx, calls, alphas, lineWidths, arcRadii } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width,
      height,
      labels: new LabelLedger(),
    } as unknown as Surface;
    return { surface, calls, alphas, lineWidths, arcRadii };
  };

  it('renders without throwing and emits direct series labels', () => {
    const { surface, calls } = makeSurface();
    drawSlope(surface, slopeSpec(), resolveTheme('light'), { width: 640, height: 400 });
    expect(calls()).toBeGreaterThan(0);
    const text = surface.overlay.textContent ?? '';
    expect(text).toContain('A');
  });

  it.each([
    [undefined, 'Measure units', false],
    [{ labels: false }, 'Measure units', false],
    [{ show: true }, 'Measure units', true],
    [{ labels: true }, 'Measure units', true],
    [{ show: true, labels: false, title: 'Axis override' }, 'Axis override', false],
    [{ show: false }, undefined, false],
    [{ show: false, labels: true, title: 'Axis override' }, undefined, false],
  ] as const)('keeps measure title and tick controls independent for %j', (y, expectedTitle, expectedTicks) => {
    const { surface } = makeSurface(820, 460);
    const spec = slopeSpec({
      encoding: { ...slopeSpec().encoding, y: { field: 'wins', title: 'Measure units' } },
      ...(y ? { axes: { y } } : {}),
    });
    const original = JSON.stringify(spec);
    drawSlope(surface, spec, resolveTheme('light'), { width: 820, height: 460 });
    const title = surface.labels.records.find((label) => label.role === 'axis-title' && label.axis === 'y');
    expect(title?.fullText).toBe(expectedTitle);
    expect(surface.labels.records.some((label) => label.role === 'axis-label' && label.axis === 'y')).toBe(expectedTicks);
    expect(surface.labels.suppressed.some((label) => label.axis === 'y')).toBe(false);
    expect(JSON.stringify(spec)).toBe(original);
  });

  it('hides direct labels when labels:false', () => {
    const { surface } = makeSurface();
    drawSlope(surface, slopeSpec({ labels: false }), resolveTheme('light'), {
      width: 640,
      height: 400,
    });
    const text = surface.overlay.textContent ?? '';
    expect(text).not.toContain('A');
  });

  it('dims non-matching series under emphasis', () => {
    const { surface, alphas } = makeSurface();
    drawSlope(surface, slopeSpec(), resolveTheme('light'), { width: 640, height: 400 }, {
      emphasis: { match: (row) => row.team === 'A', dim: 0.3 },
    });

    expect(alphas).toContain(0.3);
    expect(alphas).toContain(1);
  });

  it('uses thicker adaptive strokes and larger endpoint dots on large plots', () => {
    const tiny = makeSurface(220, 150);
    drawSlope(tiny.surface, slopeSpec(), resolveTheme('light'), { width: 220, height: 150 });
    const large = makeSurface(1400, 900);
    drawSlope(large.surface, slopeSpec(), resolveTheme('light'), { width: 1400, height: 900 });

    expect(Math.max(...large.lineWidths)).toBeGreaterThan(Math.max(...tiny.lineWidths));
    expect(Math.max(...large.arcRadii)).toBeGreaterThan(Math.max(...tiny.arcRadii));
  });

  it('stacks crowded direct labels inside the canvas without overlap', () => {
    const crowded = Array.from({ length: 12 }, (_v, i) => [
      { year: 'Before', team: `Team ${i}`, wins: 50 + (i % 2) },
      { year: 'After', team: `Team ${i}`, wins: 50 + (i % 2) },
    ]).flat();
    const { surface } = makeSurface(260, 180);
    drawSlope(surface, slopeSpec({ data: crowded }), resolveTheme('light'), { width: 260, height: 180 });
    const labels = surface.labels.records.filter((r) => r.role === 'data-label');

    for (const label of labels) {
      expect(label.box.x).toBeGreaterThanOrEqual(-1);
      expect(label.box.y).toBeGreaterThanOrEqual(-1);
      expect(label.box.x + label.box.width).toBeLessThanOrEqual(261);
      expect(label.box.y + label.box.height).toBeLessThanOrEqual(181);
    }
    for (let i = 0; i < labels.length; i += 1) {
      for (let j = i + 1; j < labels.length; j += 1) {
        expect(boxesOverlap(labels[i].box, labels[j].box, 2)).toBe(false);
      }
    }
  });
});
