// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartSpec, ScatterSpec } from '../spec/types';
import { buildCartesianModel } from '../runtime/cartesian';
import { renderToContext } from '../runtime/headless';
import { resolveTheme } from '../theme';
import { contrastRatio, parseColor } from '../color';
import { crisp } from '../util/math';
import type { Surface } from '../render/surface';
import { LabelLedger, labelsOverlap } from '../render/labelLedger';
import { drawTrendlines, drawTrendlineLabels } from './trendline';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

// --- Validation -----------------------------------------------------------

const scatterBase = {
  type: 'scatter' as const,
  data: [
    { x: 0, y: 1 },
    { x: 1, y: 3 },
    { x: 2, y: 5 },
    { x: 3, y: 7 },
  ],
  encoding: {
    x: { field: 'x', type: 'quantitative' as const },
    y: { field: 'y', type: 'quantitative' as const },
  },
};

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

describe('validateSpec — trendline', () => {
  it('accepts trendline: true on a scatter', () => {
    expect(validateSpec({ ...scatterBase, trendline: true } as ChartSpec).errors).toEqual([]);
  });

  it('accepts a trendline config object', () => {
    const spec = {
      ...scatterBase,
      trendline: { method: 'linear', groupBy: false, label: true, color: '#f00', strokeWidth: 3, strokeDash: [4, 4] },
    } as ChartSpec;
    expect(validateSpec(spec).errors).toEqual([]);
  });

  it('errors when trendline is not a boolean or object', () => {
    expect(errPaths({ ...scatterBase, trendline: 'yes' } as unknown as ChartSpec)).toContain('trendline');
  });

  it('annotates a bad method with a fix', () => {
    const res = validateSpec({ ...scatterBase, trendline: { method: 'lienar' } } as unknown as ChartSpec);
    const e = res.errors.find((x) => x.path === 'trendline.method');
    expect(e?.fix).toEqual([{ op: 'replace', path: '/trendline/method', value: 'linear' }]);
  });

  it('checks tuning options and says when a method ignores one', () => {
    const { errors, warnings } = validateSpec({
      ...scatterBase, trendline: { method: 'loess', span: 3, window: 1, degree: 3, forecast: 2 },
    } as unknown as ChartSpec);
    expect(errors.map((e) => e.path)).toEqual(['trendline.span', 'trendline.window']);
    expect(warnings.map((w) => w.path)).toEqual(expect.arrayContaining(['trendline.degree', 'trendline.forecast']));
    expect(validateSpec({ ...scatterBase, trendline: { method: 'polynomial', degree: 3, confidence: 0.9, forecast: 2 } } as ChartSpec).errors).toEqual([]);
  });

  it('errors on a non-numeric strokeWidth and bad strokeDash', () => {
    const paths = errPaths({
      ...scatterBase,
      trendline: { strokeWidth: 'thick', strokeDash: ['a'] },
    } as unknown as ChartSpec);
    expect(paths).toContain('trendline.strokeWidth');
    expect(paths).toContain('trendline.strokeDash');
  });

  it('warns (not errors) when used on a band-axis chart (bar)', () => {
    const spec = {
      type: 'bar',
      data: [{ cat: 'a', val: 1 }],
      encoding: { x: { field: 'cat', type: 'nominal' }, y: { field: 'val' } },
      trendline: true,
    } as unknown as ChartSpec;
    const res = validateSpec(spec);
    expect(res.errors).toEqual([]);
    expect(res.warnings.some((w) => w.path === 'trendline')).toBe(true);
  });
});

// --- Geometry -------------------------------------------------------------

interface Recorder {
  moves: Array<[number, number]>;
  lines: Array<[number, number]>;
  strokes: number;
  lineCap: string;
  dash: number[];
  lineWidth: number;
  alpha: number;
  strokeStyle: string;
}

function mockSurface(labels?: LabelLedger): { surface: Surface; rec: Recorder } {
  const rec: Recorder = { moves: [], lines: [], strokes: 0, lineCap: '', dash: [], lineWidth: 0, alpha: 1, strokeStyle: '' };
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    clip() {},
    rect() {},
    setLineDash(d: number[]) {
      rec.dash = d;
    },
    moveTo(x: number, y: number) {
      rec.moves.push([x, y]);
    },
    lineTo(x: number, y: number) {
      rec.lines.push([x, y]);
    },
    stroke() {
      rec.strokes++;
      rec.lineWidth = ctx.lineWidth;
      rec.alpha = ctx.globalAlpha;
      rec.strokeStyle = ctx.strokeStyle;
    },
    fill() {},
    arc() {},
    fillRect() {},
    set lineCap(v: string) {
      rec.lineCap = v;
    },
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  };
  const surface = {
    marks: { ctx },
    overlay: document.createElement('div'),
    labels,
    width: 400,
    height: 300,
  } as unknown as Surface;
  return { surface, rec };
}

function modelFrom(extra: Partial<ScatterSpec>) {
  const spec = { ...scatterBase, ...extra } as ScatterSpec;
  return buildCartesianModel(spec, resolveTheme('light'), { width: 400, height: 300 });
}

describe('drawTrendlines — geometry', () => {
  it('strokes the fitted line across the x-extent (y = 2x + 1)', () => {
    const model = modelFrom({ trendline: true });
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);

    const x0 = model.x.pixel(0)!;
    const x3 = model.x.pixel(3)!;
    // Perfect fit → predict(0) = 1, predict(3) = 7.
    expect(rec.moves).toContainEqual([x0, crisp(model.y.pixel(1))]);
    expect(rec.lines).toContainEqual([x3, crisp(model.y.pixel(7))]);
    expect(rec.strokes).toBe(1);
  });

  it('defaults to a light, dashed, slightly translucent overlay stroke', () => {
    const model = modelFrom({ trendline: true });
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);

    expect(rec.dash).toEqual([6, 4]);
    expect(rec.lineCap).toBe('butt');
    expect(rec.lineWidth).toBe(1.5);
    expect(rec.alpha).toBeGreaterThan(0.5);
    expect(rec.alpha).toBeLessThan(1);
  });

  it('lets explicit strokeWidth, strokeDash and color win', () => {
    const model = modelFrom({ trendline: { strokeWidth: 3, strokeDash: [], color: '#ff0000' } });
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);

    expect(rec.dash).toEqual([]);
    expect(rec.lineCap).toBe('round');
    expect(rec.lineWidth).toBe(3);
    expect(rec.strokeStyle).toBe('#ff0000');
    expect(rec.alpha).toBe(1);
  });

  it('applies a custom strokeDash', () => {
    const model = modelFrom({ trendline: { strokeDash: [6, 3] } });
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);
    expect(rec.dash).toEqual([6, 3]);
  });

  it('fits one line per series group when grouped', () => {
    const model = buildCartesianModel(
      {
        type: 'scatter',
        data: [
          { x: 0, y: 0, g: 'a' },
          { x: 1, y: 2, g: 'a' },
          { x: 0, y: 10, g: 'b' },
          { x: 1, y: 8, g: 'b' },
        ],
        encoding: {
          x: { field: 'x', type: 'quantitative' },
          y: { field: 'y', type: 'quantitative' },
          color: { field: 'g', type: 'nominal' },
        },
        trendline: true,
      } as ChartSpec,
      resolveTheme('light'),
      { width: 400, height: 300 },
    );
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);
    expect(rec.strokes).toBe(2);
  });

  it('extends a forecast past the data and gives it room on both axes', () => {
    const plain = modelFrom({ trendline: true });
    const model = modelFrom({ trendline: { forecast: 4 } });
    expect(plain.x.continuous!.domain[1]).toBe(3);
    // Rows sit 1 apart, so four steps past x = 3 is x = 7, where y = 2x + 1 = 15.
    expect(model.x.continuous!.domain[1]).toBeGreaterThanOrEqual(7);
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);
    const [x, y] = rec.lines[rec.lines.length - 1];
    expect(x).toBeCloseTo(model.x.pixel(7)!, 6);
    expect(y).toBeGreaterThanOrEqual(model.plot.y);
  });

  it('never lets an explosive forecast flatten the data', () => {
    const data = [0, 1, 2, 3, 4, 5].map((x) => ({ x, y: Math.exp(x) }));
    const model = modelFrom({ data, trendline: { method: 'exponential', forecast: 20 } });
    const [lo, hi] = model.y.scale.domain;
    expect(hi - lo).toBeLessThan(Math.exp(5) * 4);
  });

  it('bends a straight fit on a log axis', () => {
    const data = [1, 2, 3, 4, 5, 6].map((x) => ({ x, y: x * 10 }));
    const model = modelFrom({ data, encoding: { ...scatterBase.encoding, y: { field: 'y', scale: { type: 'log' } } }, trendline: true });
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);
    expect(rec.lines.length).toBeGreaterThan(10);
    for (const [px, py] of rec.lines) expect(py).toBeCloseTo(model.y.pixel(model.x.continuous!.invert(px) * 10), 6);
  });

  it('refits what is left when a series is hidden', () => {
    const data = [
      { x: 0, y: 0, g: 'a' }, { x: 1, y: 1, g: 'a' }, { x: 2, y: 2, g: 'a' },
      { x: 0, y: 50, g: 'b' }, { x: 1, y: 50, g: 'b' }, { x: 2, y: 50, g: 'b' },
    ];
    const encoding = { ...scatterBase.encoding, color: { field: 'g' } };
    const model = modelFrom({ data, encoding, trendline: { groupBy: false } });
    model.series = model.series.slice(0, 1);
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);
    expect(rec.lines[0][1]).toBe(crisp(model.y.pixel(2)));
  });

  it('fits more rows than an argument list can hold', () => {
    const data = Array.from({ length: 150_000 }, (_, i) => ({ x: i, y: i * 2 }));
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, modelFrom({ data, trendline: true }));
    expect(rec.strokes).toBe(1);
  });

  it('does nothing without a trendline', () => {
    const model = modelFrom({});
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);
    expect(rec.strokes).toBe(0);
  });

  it('skips a band x-axis (no continuous regression)', () => {
    const model = buildCartesianModel(
      {
        type: 'bar',
        data: [
          { cat: 'a', val: 1 },
          { cat: 'b', val: 2 },
        ],
        encoding: { x: { field: 'cat', type: 'nominal' }, y: { field: 'val' } },
        trendline: true,
      } as unknown as ChartSpec,
      resolveTheme('light'),
      { width: 400, height: 300 },
    );
    const { surface, rec } = mockSurface();
    drawTrendlines(surface, model);
    expect(rec.strokes).toBe(0);
  });
});

describe('drawTrendlineLabels', () => {
  it('appends an R² overlay label when label is set', () => {
    const model = modelFrom({ trendline: { label: true } });
    const { surface } = mockSurface();
    drawTrendlineLabels(surface, model);
    const texts = Array.from(surface.overlay.children).map((c) => c.textContent);
    expect(texts).toContain('R\u00B2=1.00');
  });

  it('draws no label by default', () => {
    const model = modelFrom({ trendline: true });
    const { surface } = mockSurface();
    drawTrendlineLabels(surface, model);
    expect(surface.overlay.children.length).toBe(0);
  });

  it('de-collides badges for coincident line ends, keeps them in the plot and records them legibly', () => {
    const rows = [0, 1, 2, 3].flatMap((x) => [
      { x, y: 2 * x, g: 'a' },
      { x, y: 2 * x + 0.05 * (x % 2), g: 'b' },
      { x, y: 2 * x - 0.05 * (x % 2), g: 'c' },
    ]);
    const model = buildCartesianModel(
      {
        type: 'scatter',
        data: rows,
        encoding: {
          x: { field: 'x', type: 'quantitative' },
          y: { field: 'y', type: 'quantitative' },
          color: { field: 'g', type: 'nominal' },
        },
        trendline: { label: true },
      } as ChartSpec,
      resolveTheme('light'),
      { width: 400, height: 300 },
    );
    const ledger = new LabelLedger();
    const { surface } = mockSurface(ledger);
    drawTrendlineLabels(surface, model);

    const records = ledger.byRole('annotation');
    expect(records).toHaveLength(3);
    const { plot } = model;
    for (const r of records) {
      expect(r.box.x).toBeGreaterThanOrEqual(plot.x - 1e-6);
      expect(r.box.x + r.box.width).toBeLessThanOrEqual(plot.x + plot.width + 1e-6);
      expect(r.box.y).toBeGreaterThanOrEqual(plot.y - 1e-6);
      expect(r.box.y + r.box.height).toBeLessThanOrEqual(plot.y + plot.height + 1e-6);
      // Text sits on an opaque knockout pill and clears WCAG AA against it.
      expect(contrastRatio(parseColor(r.color!)!, parseColor(r.background!)!)).toBeGreaterThanOrEqual(4.5);
    }
    for (let i = 1; i < records.length; i += 1) {
      for (let j = 0; j < i; j += 1) expect(labelsOverlap(records[i], records[j], 0)).toBe(false);
    }
  });

  it('keeps a full report free of label collisions for a labelled multi-series line', () => {
    const months = Array.from({ length: 12 }, (_, i) => `2024-${String(i + 1).padStart(2, '0')}`);
    const data = months.flatMap((month, i) => [
      { month, region: 'West', revenue: 200 + i * 10 },
      { month, region: 'East', revenue: 205 + i * 10 },
      { month, region: 'North', revenue: 195 + i * 10 },
    ]);
    const report = renderToContext(
      { marks: createCanvasStub({ width: 640, height: 360 }).ctx, width: 640, height: 360 },
      {
        type: 'line',
        data,
        encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'revenue' }, series: { field: 'region' } },
        trendline: { label: true },
      } as ChartSpec,
    );
    const codes = report.diagnostics.map((d) => d.code);
    expect(codes).not.toContain('label-collision');
    expect(codes).not.toContain('low-contrast-text');
    expect(codes).not.toContain('text-occluded');
  });
});
