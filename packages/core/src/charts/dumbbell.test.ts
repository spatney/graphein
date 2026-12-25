// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartSpec, DumbbellSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { boxesOverlap, LabelLedger } from '../render/labelLedger';
import { buildDumbbellModel } from '../runtime/dumbbell';
import { drawDumbbell } from './dumbbell';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const rows = [
  { country: 'US', year: '2000', life: 76 },
  { country: 'US', year: '2020', life: 79 },
  { country: 'FR', year: '2000', life: 79 },
  { country: 'FR', year: '2020', life: 83 },
  { country: 'JP', year: '2000', life: 81 },
  { country: 'JP', year: '2020', life: 84 },
];

const dumbbellSpec = (over: Partial<DumbbellSpec> = {}): DumbbellSpec => ({
  type: 'dumbbell',
  data: rows,
  encoding: {
    category: { field: 'country' },
    value: { field: 'life' },
    group: { field: 'year' },
  },
  ...over,
});

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);
const build = (spec: DumbbellSpec, w = 640, h = 400) => buildDumbbellModel(spec, resolveTheme('light'), { width: w, height: h });

// --- Validation -----------------------------------------------------------

describe('validateSpec — dumbbell', () => {
  it('accepts a basic dumbbell', () => {
    expect(validateSpec(dumbbellSpec()).errors).toEqual([]);
  });

  it('requires the group channel', () => {
    const spec = { ...dumbbellSpec(), encoding: {} } as unknown as ChartSpec;
    expect(errPaths(spec)).toContain('encoding.group');
  });

  it('rejects an invalid sort', () => {
    expect(errPaths(dumbbellSpec({ sort: 'bogus' as never }))).toContain('sort');
  });
});

// --- Model ----------------------------------------------------------------

describe('buildDumbbellModel', () => {
  it('builds one row per category with group dots and min/max values', () => {
    const model = build(dumbbellSpec());
    expect(model.rows).toHaveLength(3);
    expect(model.groups.map((g) => g.label)).toEqual(['2000', '2020']);
    expect(model.rows.every((row) => row.dots.length === 2)).toBe(true);
    const fr = model.rows.find((row) => row.catLabel === 'FR');
    expect(fr?.min).toBe(79);
    expect(fr?.max).toBe(83);
  });

  it('sorts by gap with the widest gap first', () => {
    const model = build(dumbbellSpec({ sort: 'gap' }));
    expect(model.rows[0].catLabel).toBe('FR');
  });

  it('sorts ascending by the first group value', () => {
    const model = build(dumbbellSpec({ sort: 'ascending' }));
    expect(model.rows.map((row) => row.catLabel)).toEqual(['US', 'FR', 'JP']);
  });

  it('labels Date categories by local day or their format, surviving an invalid one', () => {
    const data = [new Date(2024, 2, 1), new Date(2024, 3, 1), new Date(NaN)].map((country, i) => ({ country, year: 'a', life: i + 1 }));
    const labels = (format?: string) =>
      build(dumbbellSpec({ data, encoding: { ...dumbbellSpec().encoding, category: { field: 'country', format } } })).rows.map((row) => row.catLabel);
    expect(labels()).toEqual(['Mar 2024', 'Apr 2024', 'Invalid Date']);
    expect(labels('%b %Y').slice(0, 2)).toEqual(['Mar 2024', 'Apr 2024']);
  });

  it('honors the value scale and the value axis options', () => {
    const scaled = (scale: object, x?: object) =>
      build(dumbbellSpec({ encoding: { ...dumbbellSpec().encoding, value: { field: 'life', scale } }, axes: { x } }));
    expect(scaled({ zero: true }).valueDomain[0]).toBe(0);
    expect(scaled({ domain: [50, 90] }).valueDomain).toEqual([50, 90]);
    expect(scaled({ type: 'log' }).valueDomain).toEqual([76, 84]);
    expect(scaled({}, { tickValues: [75, 80, 85], format: '.1f' }).valueTicks.map((tick) => tick.label)).toEqual(['75.0', '80.0', '85.0']);
  });
});

// --- End-to-end draw smoke ------------------------------------------------

function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number; alphas: number[] } {
  const stub = createCanvasStub({ width: 640, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length,
    alphas: stub.alphas()
  };
}

describe('drawDumbbell — smoke', () => {
  const makeSurface = () => {
    const { ctx, calls, alphas } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 640,
      height: 400,
      labels: new LabelLedger(),
    } as unknown as Surface;
    return { surface, calls, alphas };
  };

  it('renders without throwing and emits category labels', () => {
    const { surface, calls } = makeSurface();
    drawDumbbell(surface, dumbbellSpec(), resolveTheme('light'), { width: 640, height: 400 });
    expect(calls()).toBeGreaterThan(0);
    expect(surface.overlay.textContent ?? '').toContain('US');
  });

  it('emits value labels when labels are enabled', () => {
    const { surface } = makeSurface();
    drawDumbbell(surface, dumbbellSpec({ labels: true, format: ',d' }), resolveTheme('light'), { width: 640, height: 400 });
    expect(surface.overlay.textContent ?? '').toContain('76');
  });

  it('dims non-matching category rows under emphasis', () => {
    const { surface, alphas } = makeSurface();
    drawDumbbell(surface, dumbbellSpec(), resolveTheme('light'), { width: 640, height: 400 }, {
      emphasis: { match: (row) => row.country === 'FR', dim: 0.3 },
    });

    expect(alphas).toContain(0.3);
    expect(alphas).toContain(1);
  });

  /** Pixel x of the value gridlines: the first path drawn. */
  const gridlines = (calls: { name: string; args: unknown[] }[]): number[] =>
    calls.slice(0, calls.findIndex((call) => call.name === 'stroke')).filter((call) => call.name === 'moveTo').map((call) => call.args[0] as number);

  it('centers the outer tick labels on their gridlines', () => {
    const { ctx, calls } = createCanvasStub({ measure: (text) => text.length * 6 });
    const surface = { ...makeSurface().surface, marks: { ctx } } as unknown as Surface;
    const data = rows.map((row) => ({ ...row, life: row.life * 1e6 }));
    drawDumbbell(surface, dumbbellSpec({ data }), resolveTheme('light'), { width: 640, height: 400 });
    const ticks = surface.labels.records.filter((label) => label.axis === 'x');
    const lines = gridlines(calls);
    expect(ticks).toHaveLength(lines.length);
    ticks.forEach((tick, i) => expect(Math.abs(tick.box.x + tick.box.width / 2 - lines[i])).toBeLessThan(1.5));
  });

  it('insets everything by the padding', () => {
    const { surface } = makeSurface();
    const spec = dumbbellSpec({ title: 'Gap', padding: { left: 40, right: 30, top: 25, bottom: 20 } });
    drawDumbbell(surface, spec, resolveTheme('light'), { width: 640, height: 400 });
    const boxes = surface.labels.records.map((label) => label.box);
    expect(surface.labels.records.find((label) => label.role === 'title')?.box).toMatchObject({ x: 40, y: 25 });
    expect(Math.min(...boxes.map((b) => b.x))).toBeGreaterThanOrEqual(40);
    expect(Math.max(...boxes.map((b) => b.x + b.width))).toBeLessThanOrEqual(610);
    expect(Math.max(...boxes.map((b) => b.y + b.height))).toBeLessThanOrEqual(380);
  });

  it('lights single dots under a highlight on another column and hovers anywhere on a large dot', () => {
    const arcs: { x: number; y: number; r: number; alpha: unknown }[] = [];
    const { ctx } = createCanvasStub({
      measure: (text) => text.length * 6,
      onCall: (name, args, state) => {
        if (name === 'arc') arcs.push({ x: args[0] as number, y: args[1] as number, r: args[2] as number, alpha: state.globalAlpha });
      },
    });
    const surface = { ...makeSurface().surface, marks: { ctx } } as unknown as Surface;
    const spec = dumbbellSpec({ data: rows.slice(0, 2) });
    const model = drawDumbbell(surface, spec, resolveTheme('light'), { width: 640, height: 400 }, {
      emphasis: { match: (row) => row.year === '2020', dim: 0.3 },
    });
    expect(arcs.map((arc) => arc.alpha)).toEqual([0.3, 1]);
    const [dot] = arcs;
    expect(dot.r).toBeGreaterThan(9);
    expect(model?.pick?.(dot.x, dot.y - dot.r)).toEqual({ kind: 'point', fields: ['country'], tuples: [['US']] });
  });

  it('flips or drops edge value labels so they stay inside without collisions', () => {
    const { surface } = makeSurface();
    drawDumbbell(
      surface,
      dumbbellSpec({
        labels: true,
        data: [
          { country: 'Only', year: 'A', life: 1 },
          { country: 'Only', year: 'B', life: 100 },
        ],
      }),
      resolveTheme('light'),
      { width: 640, height: 400 },
    );
    const labels = surface.labels.records.filter((r) => r.role === 'data-label' && /^\d/.test(r.fullText));
    for (const label of labels) {
      expect(label.box.x).toBeGreaterThanOrEqual(-1);
      expect(label.box.x + label.box.width).toBeLessThanOrEqual(641);
    }
    for (let i = 0; i < labels.length; i += 1) {
      for (let j = i + 1; j < labels.length; j += 1) {
        expect(boxesOverlap(labels[i].box, labels[j].box, 2)).toBe(false);
      }
    }
  });
});
