// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { validateSpec } from '../spec/validate';
import { lintSpec } from '../spec/lint';
import type { ChartSpec, ComboSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { buildComboModel } from '../runtime/combo';
import { renderToContext } from '../runtime/headless';
import { drawCombo } from './combo';
import { LabelLedger } from '../render/labelLedger';
import * as comboRuntime from '../runtime/combo';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const DATA = [
  { month: 'Jan', revenue: 100, units: 5 },
  { month: 'Feb', revenue: 200, units: 9 },
  { month: 'Mar', revenue: 150, units: 7 },
];

const comboSpec = (over: Partial<ComboSpec> = {}): ComboSpec => ({
  type: 'combo',
  data: DATA,
  encoding: { x: { field: 'month' } },
  layers: [
    { mark: 'bar', encoding: { y: { field: 'revenue' } } },
    { mark: 'line', axis: 'right', encoding: { y: { field: 'units' } } },
  ],
  ...over,
});

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

// --- Validation -----------------------------------------------------------

describe('validateSpec — combo', () => {
  it('accepts a bar + line dual-axis combo', () => {
    expect(validateSpec(comboSpec()).errors).toEqual([]);
  });

  it('requires a layers array', () => {
    const { layers, ...rest } = comboSpec();
    void layers;
    expect(errPaths(rest as ChartSpec)).toContain('layers');
  });

  it('rejects an empty layers array', () => {
    expect(errPaths(comboSpec({ layers: [] }))).toContain('layers');
  });

  it('requires encoding.x', () => {
    const spec = { ...comboSpec(), encoding: {} } as unknown as ChartSpec;
    expect(errPaths(spec)).toContain('encoding.x');
  });

  it('annotates a misspelled mark with a fix', () => {
    const spec = comboSpec({ layers: [{ mark: 'lien', encoding: { y: { field: 'units' } } }] as never });
    const e = validateSpec(spec).errors.find((x) => x.path === 'layers[0].mark');
    expect(e?.fix).toEqual([{ op: 'replace', path: '/layers/0/mark', value: 'line' }]);
  });

  it('requires encoding.y on each layer', () => {
    const spec = comboSpec({ layers: [{ mark: 'line' }] as never });
    expect(errPaths(spec)).toContain('layers[0].encoding.y');
  });

  it('annotates a bad axis with a fix', () => {
    const spec = comboSpec({
      layers: [{ mark: 'line', axis: 'rihgt', encoding: { y: { field: 'units' } } }] as never,
    });
    const e = validateSpec(spec).errors.find((x) => x.path === 'layers[0].axis');
    expect(e?.fix).toEqual([{ op: 'replace', path: '/layers/0/axis', value: 'right' }]);
  });

  it('warns when a bar layer is paired with a quantitative x', () => {
    const spec = comboSpec({ encoding: { x: { field: 'month', type: 'quantitative' } } });
    expect(validateSpec(spec).warnings.some((w) => w.path === 'encoding.x')).toBe(true);
  });
});

// --- Lint -----------------------------------------------------------------

describe('lintSpec — combo dual-axis', () => {
  it('flags a dual-axis combo (info)', () => {
    const f = lintSpec(comboSpec()).find((x) => x.rule === 'combo-dual-axis');
    expect(f?.severity).toBe('info');
  });

  it('does not flag a single-axis combo', () => {
    const spec = comboSpec({
      layers: [
        { mark: 'bar', encoding: { y: { field: 'revenue' } } },
        { mark: 'line', encoding: { y: { field: 'units' } } },
      ],
    });
    expect(lintSpec(spec).some((x) => x.rule === 'combo-dual-axis')).toBe(false);
  });
});

// --- Model geometry -------------------------------------------------------

const build = (spec: ComboSpec, w = 600, h = 400) => buildComboModel(spec, resolveTheme('light'), { width: w, height: h });

describe('buildComboModel', () => {
  it('produces one model per layer sharing the plot + x scale', () => {
    const m = build(comboSpec());
    expect(m.layers).toHaveLength(2);
    expect(m.layers[0].model.plot).toBe(m.plot);
    expect(m.layers[1].model.plot).toBe(m.plot);
    // Single bar layer ⇒ no grouping offset ⇒ shares the combo x model.
    expect(m.layers[0].model.x).toBe(m.x);
    expect(m.layers[1].model.x).toBe(m.x);
  });

  it('gives left and right layers independent y-scales', () => {
    const m = build(comboSpec());
    expect(m.right).toBeDefined();
    // The same numeric value maps to different pixels on the two scales.
    const left = m.layers[0].model.y.pixel(8);
    const right = m.layers[1].model.y.pixel(8);
    expect(left).not.toBe(right);
  });

  it('reserves a right gutter, shrinking the plot vs a single-axis combo', () => {
    const withRight = build(comboSpec());
    const singleAxis = build(
      comboSpec({
        layers: [
          { mark: 'bar', encoding: { y: { field: 'revenue' } } },
          { mark: 'line', encoding: { y: { field: 'units' } } },
        ],
      }),
    );
    expect(withRight.plot.width).toBeLessThan(singleAxis.plot.width);
    expect(singleAxis.right).toBeUndefined();
  });

  it('emits one legend item per layer with a mark-appropriate symbol', () => {
    const m = build(comboSpec());
    expect(m.legendItems.map((l) => l.label)).toEqual(['revenue', 'units']);
    expect(m.legendItems.map((l) => l.symbol)).toEqual(['square', 'line']);
  });

  it('narrows and offsets multiple bar layers so they group side by side', () => {
    const m = build(
      comboSpec({
        layers: [
          { mark: 'bar', encoding: { y: { field: 'revenue' } } },
          { mark: 'bar', encoding: { y: { field: 'units' } } },
        ],
      }),
    );
    expect(m.layers[0].model.x.bandwidth).toBeCloseTo(m.x.bandwidth / 2);
    const a = m.layers[0].model.x.pixel('Feb');
    const b = m.layers[1].model.x.pixel('Feb');
    expect(a).not.toBe(b); // offset to either side of the category center
  });
});

describe('buildComboModel — axes', () => {
  const lines = (data: ComboSpec['data'], x: ComboSpec['encoding']['x']): ComboSpec => ({
    type: 'combo', data, encoding: { x },
    layers: [{ mark: 'line', encoding: { y: { field: 'a' } } }, { mark: 'line', encoding: { y: { field: 'b' } } }],
  });
  const inside = (m: ReturnType<typeof build>) => m.xTicks.every((t) => t.pos >= m.plot.x - 1e-6 && t.pos <= m.plot.x + m.plot.width + 1e-6);

  it('places ISO date strings on a time axis with date ticks', () => {
    const data = ['2024-01-03', '2024-02-10', '2024-03-28'].map((d, i) => ({ d, a: i, b: 2 - i }));
    const m = build(lines(data, { field: 'd', type: 'temporal' }));
    expect(m.x.pixel('2024-01-03')).toBeCloseTo(m.plot.x);
    expect(m.x.pixel('2024-03-28')).toBeCloseTo(m.plot.x + m.plot.width);
    expect(m.xTicks.length).toBeGreaterThan(1);
    expect(m.xTicks.every((t) => /^[A-Z][a-z]{2} \d+$/.test(t.label))).toBe(true);
    expect(inside(m)).toBe(true);
  });

  it('keeps ticks inside an explicit x domain and uses log ticks on a log axis', () => {
    const data = [1, 30, 1000].map((v, i) => ({ v, a: i, b: 2 - i }));
    expect(inside(build(lines(data, { field: 'v', scale: { domain: [3, 47] } })))).toBe(true);
    const log = build(lines(data, { field: 'v', scale: { type: 'log' } }));
    expect(log.xTicks.map((t) => t.value)).toEqual([1, 10, 100, 1000]);
  });

  it('orders numeric and temporal categories under bars, whatever the row order', () => {
    const data = ['2024-03', '2024-01', '2024-02'].map((month, i) => ({ month, revenue: i, units: i }));
    expect(build(comboSpec({ data, encoding: { x: { field: 'month' } } })).x.categories).toEqual(['2024-01', '2024-02', '2024-03']);
    expect(build(comboSpec({ data, encoding: { x: { field: 'month', type: 'nominal' } } })).x.categories).toEqual(['2024-03', '2024-01', '2024-02']);
  });

  it('labels dates under bars like those on a time axis', () => {
    const data = ['2024-01-01', '2024-02-01', '2024-03-01'].map((month) => ({ month, revenue: 1, units: 1 }));
    const labels = (x: ComboSpec['encoding']['x']): string[] => build(comboSpec({ data, encoding: { x } })).xTicks.map((tick) => tick.label);
    expect(labels({ field: 'month', type: 'temporal' })).toEqual(['Jan 2024', 'Feb 2024', 'Mar 2024']);
    expect(labels({ field: 'month' })).toEqual(data.map(({ month }) => month));
  });

  it('stands bars on the floor of a log axis', () => {
    const m = build(comboSpec({ layers: [{ mark: 'bar', encoding: { y: { field: 'revenue', scale: { type: 'log' } } } }] }));
    expect(m.layers[0].model.y.baseline).toBe(m.plot.y + m.plot.height);
  });

  it('configures the right axis through axes.y2', () => {
    const m = build(comboSpec({ axes: { y: { tickValues: [0, 100, 200] }, y2: { title: 'Units sold', format: '.1f', tickValues: [0, 5, 10] } } }));
    expect(m.left.ticks.map((t) => t.value)).toEqual([0, 100, 200]);
    expect(m.right).toMatchObject({ title: 'Units sold', grid: false });
    expect(m.right!.ticks.map((t) => t.label)).toEqual(['0.0', '5.0', '10.0']);
  });
});

describe('buildComboModel — split layers', () => {
  const split = (stack: boolean): ComboSpec => comboSpec({
    data: ['Jan', 'Feb'].flatMap((month) => ['A', 'B'].map((product, i) => ({ month, product, revenue: 60 + i * 20, units: 5 }))),
    layers: [
      { mark: 'bar', stack, encoding: { y: { field: 'revenue' }, series: { field: 'product' } } },
      { mark: 'line', axis: 'right', encoding: { y: { field: 'units' } } },
    ],
  });

  it('stacks a bar layer and scales its axis to the stack', () => {
    expect(build(split(true)).left.ticks.map((t) => t.value as number).pop()).toBeGreaterThanOrEqual(140);
    expect(build(split(false)).left.ticks.map((t) => t.value as number).pop()).toBeLessThan(140);
    expect(build(split(true)).legendItems.map((item) => item.label)).toEqual(['A', 'B', 'units']);
    expect(new Set(build(split(true)).legendItems.map((item) => item.color)).size).toBe(3);
  });

  it('keeps series colors when one is filtered away', () => {
    const spec = split(true);
    const filtered = { ...spec, data: spec.data!.filter((row) => row.product === 'B') };
    const color = (m: ReturnType<typeof build>) => m.legendItems.find((item) => item.label === 'B')!.color;
    const m = buildComboModel(filtered, resolveTheme('light'), { width: 600, height: 400 }, spec.data);
    expect(color(m)).toBe(color(build(spec)));
  });
});

// --- End-to-end draw smoke ------------------------------------------------

/** A no-op Canvas2D context that records that draw calls happened. */
function fakeContext(): { ctx: CanvasRenderingContext2D; calls: () => number } {
  const stub = createCanvasStub({ width: 600, height: 400, measure: (text) => String(text).length * 6 });
  return {
    ctx: stub.ctx,
    calls: () => stub.calls.length
  };
}

describe('drawCombo — smoke', () => {
  it('uses the frame right-axis budget rather than borrowing the axis-title band', () => {
    const spec = comboSpec();
    const model = build(spec);
    const { ctx } = fakeContext();
    const labels = new LabelLedger();
    const surface = { headless: true, marks: { ctx }, width: 600, height: 400, labels } as unknown as Surface;
    drawCombo(surface, spec, resolveTheme('light'), { width: 600, height: 400 });
    const right = labels.records.filter((label) => label.role === 'axis-label' && label.path === '/layers/1/encoding/y');
    expect(model.frame.y2LabelMaxWidth).toBeGreaterThan(0);
    expect(right.length).toBeGreaterThan(0);
    for (const label of right) expect(label.budget).toBeLessThanOrEqual(model.frame.y2LabelMaxWidth!);
  });

  it('reports right-axis identifying text that cannot fit a zero text budget', () => {
    const spec = comboSpec();
    const model = build(spec);
    model.frame.y2LabelMaxWidth = 0;
    const builder = vi.spyOn(comboRuntime, 'buildComboModel').mockReturnValue(model);
    const { ctx } = fakeContext();
    const labels = new LabelLedger();
    const surface = { headless: true, marks: { ctx }, width: 600, height: 400, labels } as unknown as Surface;
    try {
      drawCombo(surface, spec, resolveTheme('light'), { width: 600, height: 400 });
      expect(labels.records.some((label) => label.role === 'axis-label' && label.path === '/layers/1/encoding/y')).toBe(false);
      expect(labels.suppressed).toContainEqual(expect.objectContaining({
        role: 'axis-label', reason: 'unreadable', required: true,
        count: model.right!.ticks.length, path: '/layers/1/encoding/y',
      }));
    } finally {
      builder.mockRestore();
    }
  });

  it('retains the legacy available-width fallback for frames without a secondary budget', () => {
    const spec = comboSpec();
    const model = build(spec);
    delete model.frame.y2LabelMaxWidth;
    const expected = Math.max(0, model.frame.originX + model.frame.width - (model.plot.x + model.plot.width + 10) - 2);
    const builder = vi.spyOn(comboRuntime, 'buildComboModel').mockReturnValue(model);
    const { ctx } = fakeContext();
    const labels = new LabelLedger();
    const surface = { headless: true, marks: { ctx }, width: 600, height: 400, labels } as unknown as Surface;
    try {
      drawCombo(surface, spec, resolveTheme('light'), { width: 600, height: 400 });
      const right = labels.records.filter((label) => label.role === 'axis-label' && label.path === '/layers/1/encoding/y');
      expect(right.length).toBeGreaterThan(0);
      expect(right.every((label) => label.budget === expected)).toBe(true);
    } finally {
      builder.mockRestore();
    }
  });

  it('renders without throwing and emits axis + legend text', () => {
    const { ctx, calls } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 600,
      height: 400,
    } as unknown as Surface;

    const result = drawCombo(surface, comboSpec(), resolveTheme('light'), { width: 600, height: 400 });

    expect(calls()).toBeGreaterThan(0);
    expect(result).toBeTruthy(); // an interaction model is returned
    const text = surface.overlay.textContent ?? '';
    expect(text).toContain('revenue'); // left legend
    expect(text).toContain('units'); // right legend
  });

  it('combines hover rows from every layer', () => {
    const { ctx } = fakeContext();
    const surface = {
      marks: { ctx },
      overlay: document.createElement('div'),
      width: 600,
      height: 400,
    } as unknown as Surface;
    const result = drawCombo(surface, comboSpec(), resolveTheme('light'), { width: 600, height: 400 })!;
    const hover = result.hitTest(result.region.x + result.region.width / 2, result.region.y + result.region.height / 2);
    const labels = hover?.content.rows.map((row) => row.label) ?? [];

    expect(labels).toContain('revenue');
    expect(labels).toContain('units');
  });

  const interact = (spec: ComboSpec) => {
    const surface = { headless: true, marks: { ctx: fakeContext().ctx }, width: 600, height: 400, labels: new LabelLedger() } as unknown as Surface;
    return drawCombo(surface, spec, resolveTheme('light'), { width: 600, height: 400 })!;
  };

  it('resolves one category for every layer when bars sit side by side', () => {
    const spec = comboSpec({
      layers: [
        { mark: 'bar', name: 'Revenue', encoding: { y: { field: 'revenue' } } },
        { mark: 'bar', name: 'Units', encoding: { y: { field: 'units' } } },
      ],
      tooltip: false,
    });
    const { x, plot } = build(spec);
    const model = interact(spec);
    for (let px = plot.x + 1; px < plot.x + plot.width; px += 3) {
      const row = [...DATA].sort((a, b) => Math.abs(x.pixel(a.month)! - px) - Math.abs(x.pixel(b.month)! - px))[0];
      const { content } = model.hitTest(px, plot.y + plot.height - 2)!;
      expect(content).toEqual({ title: row.month, rows: [
        expect.objectContaining({ label: 'Revenue', value: String(row.revenue) }),
        expect.objectContaining({ label: 'Units', value: String(row.units) }),
      ] });
      expect(model.pick!(px, plot.y + plot.height - 2)).toEqual({ kind: 'point', fields: ['month'], tuples: [[row.month]] });
    }
  });

  it('selects the stacked segment under the pointer, and the category elsewhere', () => {
    const spec = comboSpec({
      data: ['A', 'B'].map((product, i) => ({ month: 'Jan', product, revenue: 100 - i * 50 })),
      layers: [{ mark: 'bar', stack: true, encoding: { y: { field: 'revenue' }, series: { field: 'product' } } }],
    });
    const { layers: [{ model: { y } }], x, plot } = build(spec);
    const model = interact(spec);
    const at = (level: number) => model.pick!(x.pixel('Jan')!, y.pixel(level));
    expect(at(90)).toEqual({ kind: 'point', fields: ['month', 'product'], tuples: [['Jan', 'A']] });
    expect(at(110)).toEqual({ kind: 'point', fields: ['month', 'product'], tuples: [['Jan', 'B']] });
    expect(model.pick!(plot.x + 1, plot.y + 1)).toEqual({ kind: 'point', fields: ['month'], tuples: [['Jan']] });
  });

  it('focuses the hovered bars and marks the line in the same frame', () => {
    const spec = comboSpec();
    const { x, plot } = build(spec);
    const hover = interact(spec).hitTest(x.pixel('Feb')!, plot.y + plot.height - 2)!;
    const ctx = createCanvasStub();
    hover.paint!(ctx.ctx, { focus: 1, glide: 1 });
    expect(ctx.methodCalls('fillRect')).toBe(1); // one veil, however many layers
    expect(ctx.methodCalls('arc')).toBe(2); // the line's dot and its halo
  });

  it('measures annotations on the left axis unless they ask for the right one', () => {
    const at = (scale?: 'right') => {
      let y = NaN;
      const { ctx } = createCanvasStub({
        width: 600, height: 400, measure: (text) => String(text).length * 6,
        onCall(name, args, state) { if (name === 'moveTo' && state.strokeStyle === '#abcdef') y = args[1] as number; },
      });
      const spec = comboSpec({ annotations: [{ type: 'line', value: 8, scale, color: '#abcdef' }] });
      const surface = { headless: true, marks: { ctx }, width: 600, height: 400, labels: new LabelLedger() } as unknown as Surface;
      drawCombo(surface, spec, resolveTheme('light'), { width: 600, height: 400 });
      return { y, model: build(spec) };
    };
    const left = at();
    const right = at('right');
    expect(Math.abs(left.y - left.model.layers[0].model.y.pixel(8))).toBeLessThanOrEqual(1);
    expect(Math.abs(right.y - right.model.layers[1].model.y.pixel(8))).toBeLessThanOrEqual(1);
    expect(right.y).not.toBe(left.y);
  });

  it('budgets crowded x and dual-axis labels in compact charts', () => {
    const { ctx } = fakeContext();
    const report = renderToContext({
      marks: ctx,
      width: 240,
      height: 160,
    }, comboSpec({
      data: DATA.map((d, i) => ({
        month: `Enterprise Customer Success Operations — Western Region Division ${d.month}`,
        revenue: d.revenue * 1.23456789e9,
        units: (i + 1) * 0.123456789,
      })),
      title: 'compact combo',
    }));
    const codes = report.diagnostics.filter((d) => d.severity === 'warning').map((d) => d.code);
    expect(codes).not.toContain('label-collision');
    expect(codes).not.toContain('text-clipped');
  });
});
