// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartSpec, WaterfallSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import type { Surface } from '../render/surface';
import { boxesOverlap, LabelLedger } from '../render/labelLedger';
import { contrastRatio, parseColor } from '../color';
import { buildWaterfallModel } from '../runtime/waterfall';
import { drawWaterfall } from './waterfall';
import { createCanvasStub, installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

beforeAll(() => {
  installCanvasStub({ nullContext: true });
});
afterAll(() => {
  restoreCanvasStub();
});

const steps = [
  { stage: 'Start', delta: 100 },
  { stage: 'Q1', delta: 50 },
  { stage: 'Q2', delta: -30 },
  { stage: 'Q3', delta: 20 },
];

const wfSpec = (over: Partial<WaterfallSpec> = {}): WaterfallSpec => ({
  type: 'waterfall',
  data: steps,
  encoding: { stage: { field: 'stage' }, value: { field: 'delta' } },
  ...over,
});

const errPaths = (spec: ChartSpec) => validateSpec(spec).errors.map((e) => e.path);

// --- Validation -----------------------------------------------------------

describe('validateSpec — waterfall', () => {
  it('accepts a basic waterfall', () => {
    expect(validateSpec(wfSpec()).errors).toEqual([]);
  });

  it('requires the stage and value channels', () => {
    const spec = { ...wfSpec(), encoding: {} } as unknown as ChartSpec;
    const paths = errPaths(spec);
    expect(paths).toContain('encoding.stage');
    expect(paths).toContain('encoding.value');
  });

  it('rejects a non-array totals', () => {
    expect(errPaths(wfSpec({ totals: 'Q2' as never }))).toContain('totals');
  });

  it('rejects non-string totals entries', () => {
    expect(errPaths(wfSpec({ totals: [2 as never] }))).toContain('totals[0]');
  });

  it('rejects a non-boolean showTotal', () => {
    expect(errPaths(wfSpec({ showTotal: 'yes' as never }))).toContain('showTotal');
  });

  it('rejects a negative cornerRadius', () => {
    expect(errPaths(wfSpec({ cornerRadius: -3 }))).toContain('cornerRadius');
  });
});

// --- Model geometry -------------------------------------------------------

const build = (spec: WaterfallSpec, w = 640, h = 400) =>
  buildWaterfallModel(spec, resolveTheme('light'), { width: w, height: h });

describe('buildWaterfallModel', () => {
  it('floats each bar from the running total to its new level', () => {
    const m = build(wfSpec());
    expect(m.bars.map((b) => b.cumulative)).toEqual([100, 150, 120, 140]);
    expect(m.bars.map((b) => [b.base, b.top])).toEqual([
      [0, 100],
      [100, 150],
      [150, 120],
      [120, 140],
    ]);
  });

  it('colors steps by direction (increase vs decrease)', () => {
    const m = build(wfSpec());
    expect(m.bars.map((b) => b.kind)).toEqual(['increase', 'increase', 'decrease', 'increase']);
  });

  it('labels steps with the signed delta', () => {
    const m = build(wfSpec());
    expect(m.bars.map((b) => b.displayValue)).toEqual([100, 50, -30, 20]);
  });

  it('draws a stage named in `totals` as an absolute bar from the baseline', () => {
    const m = build(
      wfSpec({
        data: [
          { stage: 'A', delta: 100 },
          { stage: 'B', delta: 50 },
          { stage: 'Subtotal', delta: 0 },
        ],
        totals: ['Subtotal'],
      }),
    );
    const sub = m.bars[2];
    expect(sub.kind).toBe('total');
    expect(sub.base).toBe(0);
    expect(sub.top).toBe(150);
    expect(sub.displayValue).toBe(150);
  });

  it('starts from the value of a total that comes first', () => {
    const spec = wfSpec({ data: [{ stage: 'Opening', delta: 80 }, { stage: 'Sales', delta: 50 }, { stage: 'Closing', delta: 130 }], totals: ['Opening', 'Closing'] });
    expect(build(spec).bars.map(({ kind, base, top }) => [kind, base, top])).toEqual([['total', 0, 80], ['increase', 80, 130], ['total', 0, 130]]);
    expect(validateSpec(spec).warnings).toEqual([]);
    const off = { ...spec, data: [...spec.data!.slice(0, 2), { stage: 'Closing', delta: 140 }] };
    expect(validateSpec(off).warnings).toEqual([expect.objectContaining({ rule: 'waterfall-total-differs', message: expect.stringContaining('has the value 140, but the steps before it add up to 130') })]);
  });

  it('appends a grand-total bar when showTotal is set', () => {
    const m = build(wfSpec({ showTotal: true, totalLabel: 'End' }));
    expect(m.bars).toHaveLength(5);
    const total = m.bars[4];
    expect(total.kind).toBe('total');
    expect(total.label).toBe('End');
    expect(total.base).toBe(0);
    expect(total.top).toBe(140);
    expect(total.stageValue).toBeUndefined(); // synthetic — not selectable
  });

  it('covers the zero baseline in the y domain and places it in the plot', () => {
    const m = build(wfSpec());
    const baseline = m.base.y.scale.map(0);
    expect(baseline).toBeGreaterThanOrEqual(m.plot.y - 0.5);
    expect(baseline).toBeLessThanOrEqual(m.plot.y + m.plot.height + 0.5);
    // A positive level sits above (smaller pixel y than) the baseline.
    expect(m.base.y.scale.map(140)).toBeLessThan(baseline);
  });

  it('joins consecutive bars with a connector at the running level', () => {
    const m = build(wfSpec());
    expect(m.connectors).toHaveLength(m.bars.length - 1);
    expect(m.connectors[0].y).toBeCloseTo(m.base.y.scale.map(m.bars[0].cumulative));
    expect(m.connectors[0].x1).toBeLessThanOrEqual(m.connectors[0].x2);
  });

  it('does not invent zero changes or totals from missing cumulative inputs', () => {
    const model = build(
      wfSpec({
        data: [
          { stage: 'Start', delta: 100 },
          { stage: 'Unknown', delta: null },
          { stage: 'Later', delta: 20 },
        ],
        showTotal: true,
      }),
    );
    expect(model.bars.map((bar) => bar.cumulative)).toEqual([100]);
    expect(model.base.xTicks.map((tick) => tick.label)).toEqual(['Start', 'Unknown', 'Later']);
    expect(model.connectors).toEqual([]);
    expect(model.bars[0].sourceIndex).toBe(0);
  });

  it('does not treat a wholly unbound record as an unknown stage', () => {
    const model = build(
      wfSpec({
        data: [
          { unrelated: true },
          { stage: 'Start', delta: 100 },
          { stage: 'Change', delta: -20 },
        ],
        showTotal: true,
      }),
    );
    expect(model.bars.map((bar) => bar.cumulative)).toEqual([100, 80, 80]);
    expect(model.bars.filter((bar) => bar.sourceIndex !== undefined)).toHaveLength(2);
  });

  it('renders no bars for entirely unusable changes, even with showTotal', () => {
    const model = build(
      wfSpec({
        data: [
          { stage: 'A', delta: 'not-a-number' },
          { stage: 'B', delta: Infinity },
        ],
        showTotal: true,
      }),
    );
    expect(model.bars).toEqual([]);
    expect(model.connectors).toEqual([]);
  });

  it('keeps explicitly declared totals valid without a supplied delta', () => {
    const model = build(
      wfSpec({
        data: [{ stage: 'Start', delta: 100 }, { stage: 'Subtotal' }],
        totals: ['Subtotal'],
      }),
    );
    expect(model.bars.map((bar) => bar.displayValue)).toEqual([100, 100]);
  });

  it('lays repeated stage names out in data order instead of overlapping them', () => {
    const model = build(
      wfSpec({
        data: [
          { stage: 'Change', delta: 100 },
          { stage: 'Change', delta: -20 },
        ],
      }),
    );
    expect(model.bars[0].rect.x + model.bars[0].rect.width).toBeLessThan(model.bars[1].rect.x);
    expect(model.bars[0].key).not.toBe(model.bars[1].key);
    expect(model.bars.map((bar) => bar.cumulative)).toEqual([100, 80]);
  });

  it('does not generate infinite geometry when a cumulative sum overflows', () => {
    const model = build(
      wfSpec({
        data: [
          { stage: 'A', delta: 1e308 },
          { stage: 'B', delta: 1e308 },
        ],
        showTotal: true,
      }),
    );
    expect(model.bars).toHaveLength(1);
    expect(Object.values(model.bars[0].rect).every(Number.isFinite)).toBe(true);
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

describe('drawWaterfall — smoke', () => {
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

  it('renders without throwing and emits signed value labels', () => {
    const { surface, calls } = makeSurface();
    drawWaterfall(surface, wfSpec(), resolveTheme('light'), { width: 640, height: 400 });
    expect(calls()).toBeGreaterThan(0);
    const text = surface.overlay.textContent ?? '';
    expect(text).toContain('+100');
    expect(text).toContain('-30');
  });

  it('hit-tests a bar and reports its running total', () => {
    const { surface } = makeSurface();
    const model = drawWaterfall(surface, wfSpec(), resolveTheme('light'), {
      width: 640,
      height: 400,
    });
    expect(model).toBeTruthy();
    const geo = build(wfSpec());
    const r = geo.bars[1].rect;
    const hover =
      model && 'hitTest' in model ? model.hitTest(r.x + r.width / 2, r.y + r.height / 2) : null;
    expect(hover?.content.title).toBe('Q1');
    expect(hover?.content.rows.some((row) => row.label === 'Running total')).toBe(true);
  });

  it('hides value labels when labels:false', () => {
    const { surface } = makeSurface();
    drawWaterfall(surface, wfSpec({ labels: false }), resolveTheme('light'), {
      width: 640,
      height: 400,
    });
    const text = surface.overlay.textContent ?? '';
    expect(text).not.toContain('+100');
  });

  it('dims non-matching bars under emphasis', () => {
    const { surface, alphas } = makeSurface();
    drawWaterfall(
      surface,
      wfSpec(),
      resolveTheme('light'),
      { width: 640, height: 400 },
      {
        emphasis: { match: (row) => row.stage === 'Q1', dim: 0.3 },
      },
    );

    expect(alphas).toContain(0.3);
    expect(alphas).toContain(1);
  });

  it('keeps a label legible when only the bar itself has room for it', () => {
    const { surface } = makeSurface();
    // The bar reaches the top of its axis, so nothing fits above it.
    drawWaterfall(surface, wfSpec({ data: [{ stage: 'Start', delta: 100 }], increaseColor: '#f87171' }), resolveTheme('dark'), { width: 640, height: 400 });
    const [label] = surface.labels.byRole('data-label');
    expect(contrastRatio(parseColor(label.color!)!, parseColor(label.background!)!)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps dense value labels within the canvas and drops colliding labels', () => {
    const { surface } = makeSurface();
    drawWaterfall(
      surface,
      wfSpec({
        data: Array.from({ length: 24 }, (_v, i) => ({
          stage: `Stage ${i}`,
          delta: i % 2 === 0 ? 20 : -18,
        })),
      }),
      resolveTheme('light'),
      { width: 640, height: 400 },
    );
    const labels = surface.labels.records.filter((r) => r.role === 'data-label');
    for (const label of labels) {
      expect(label.box.x).toBeGreaterThanOrEqual(-1);
      expect(label.box.y).toBeGreaterThanOrEqual(-1);
      expect(label.box.x + label.box.width).toBeLessThanOrEqual(641);
      expect(label.box.y + label.box.height).toBeLessThanOrEqual(401);
    }
    for (let i = 0; i < labels.length; i += 1) {
      for (let j = i + 1; j < labels.length; j += 1) {
        expect(boxesOverlap(labels[i].box, labels[j].box, 2)).toBe(false);
      }
    }
  });
});

describe('buildWaterfallModel — axis options', () => {
  it('zooms to an explicit value domain, clipping bars and dropping what lies outside it', () => {
    const spec = wfSpec({
      data: [{ stage: 'Opening', delta: 1000 }, { stage: 'Refund', delta: -990 }, { stage: 'Recovery', delta: 995 }, { stage: 'Growth', delta: 40 }],
      encoding: { stage: { field: 'stage' }, value: { field: 'delta', scale: { domain: [900, 1100] } } },
    });
    const { base, bars, plot, connectors } = build(spec);
    expect(base.y.scale.domain).toEqual([900, 1100]);
    for (const { rect } of bars) {
      expect(rect.y).toBeGreaterThanOrEqual(plot.y - 1e-6);
      expect(rect.y + rect.height).toBeLessThanOrEqual(plot.y + plot.height + 1e-6);
    }
    expect(bars[3].rect.height).toBeCloseTo((plot.height * 40) / 200, 6);
    // The level after the refund (10) is off the axis, so no connector is drawn there.
    expect(connectors.map((connector) => connector.y)).toEqual([base.y.scale.map(1000), base.y.scale.map(1005)]);
  });

  it('draws the ticks and the label angle it is asked for', () => {
    const { base, frame } = build(wfSpec({ axes: { x: { labelAngle: 90 }, y: { tickValues: [0, 75, 150] } } }));
    expect(base.yTicks.map((tick) => tick.value)).toEqual([0, 75, 150]);
    expect(frame.xLabelAngle).toBe(90);
  });

  it('shows only the baseline when no level leaves zero', () => {
    expect(build(wfSpec({ data: [{ stage: 'A', delta: 0 }] })).base.yTicks.map((tick) => tick.value)).toEqual([0]);
  });

  it('names a Date stage by its local day', () => {
    const { bars } = build(wfSpec({ data: [{ stage: new Date(2024, 0, 1), delta: 5 }] }));
    expect(bars[0].label).toBe('Jan 1, 2024');
  });
});
