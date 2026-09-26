// @vitest-environment jsdom
import { beforeAll, describe, expect, it } from 'vitest';
import { validateSpec } from '../spec/validate';
import type { ChartSpec, KpiSpec, KpiComparison } from '../spec/types';
import { render } from '../runtime/render';
import { renderToContext } from '../runtime/headless';
import type { Surface } from '../render/surface';
import { resolveTheme } from '../theme';
import { drawKpi, formatDelta, kpiSparklineSeries } from './kpi';

beforeAll(() => {
  HTMLCanvasElement.prototype.getContext = (() =>
    fakeContext()) as typeof HTMLCanvasElement.prototype.getContext;
});

const kpiSpec = (over: Partial<KpiSpec> = {}): KpiSpec => ({
  type: 'kpi',
  value: 10,
  delta: 0.5,
  ...over,
});

function fakeContext(): CanvasRenderingContext2D {
  const grad = { addColorStop() {} };
  const data: Record<string, unknown> = {
    canvas: { width: 640, height: 400 },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (t: string) => ({ width: String(t).length * 6 }),
    setLineDash() {},
  };
  return new Proxy(data, {
    get(t, prop: string) {
      if (prop in t) return t[prop];
      return (...args: unknown[]) => {
        void args;
        return undefined;
      };
    },
    set() {
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function makeSurface(): Surface {
  return {
    marks: { ctx: fakeContext() },
    overlay: document.createElement('div'),
    width: 640,
    height: 400,
  } as unknown as Surface;
}

describe('validateSpec — kpi', () => {
  it('accepts a basic kpi', () => {
    expect(validateSpec(kpiSpec()).errors).toEqual([]);
  });

  it('requires a value', () => {
    expect(validateSpec({ type: 'kpi' } as unknown as ChartSpec).errors.map((e) => e.path)).toContain('value');
  });
});

describe('formatDelta', () => {
  it('honors an explicit currency format for small deltas', () => {
    expect(formatDelta(0.5, '$,.2f')).toBe('+$0.50');
    expect(formatDelta(-0.5, '$,.2f')).toBe('-$0.50');
  });

  it('preserves automatic percent formatting when no format is supplied', () => {
    expect(formatDelta(0.5)).toBe('+50.0%');
    expect(formatDelta(-0.5)).toBe('-50.0%');
    expect(formatDelta(5)).toBe('+5');
  });
});

describe('drawKpi — smoke', () => {
  it('renders a formatted positive delta with the up arrow', () => {
    const surface = makeSurface();

    drawKpi(surface, kpiSpec({ format: '$,.2f' }), resolveTheme('light'), { width: 640, height: 400 });

    const text = surface.overlay.textContent ?? '';
    expect(text).toContain('$10.00');
    expect(text).toContain('▲ +$0.50');
    expect(text).not.toContain('%');
  });

  it('renders an auto-percent negative delta with the down arrow', () => {
    const surface = makeSurface();

    drawKpi(surface, kpiSpec({ delta: -0.5 }), resolveTheme('light'), { width: 640, height: 400 });

    expect(surface.overlay.textContent ?? '').toContain('▼ -50.0%');
  });

  it('rolls the number from 0 toward the value during the entrance (valueProgress)', () => {
    const surface = makeSurface();
    drawKpi(
      surface,
      kpiSpec({ value: 100, delta: undefined, format: ',.0f' }),
      resolveTheme('light'),
      { width: 640, height: 400 },
      { valueProgress: 0.5 },
    );
    expect(surface.overlay.textContent ?? '').toContain('50');
  });

  it('rolls a no-format integer target without flashing decimals (mirrors final precision)', () => {
    const surface = makeSurface();
    // Tween from 78 → 47 with no explicit format: a mid-frame like 62.5 would
    // otherwise render as "62.5"; it should show a clean integer instead.
    drawKpi(
      surface,
      kpiSpec({ value: 47, delta: undefined }),
      resolveTheme('light'),
      { width: 640, height: 400 },
      { valueProgress: 0.5, valueFrom: 78 },
    );
    const text = surface.overlay.textContent ?? '';
    expect(text).toContain('63');
    expect(text).not.toMatch(/\d\.\d/);
  });
});

describe('render — kpi DOM', () => {
  function mount(spec: KpiSpec) {
    expect(validateSpec(spec).errors).toEqual([]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const inst = render(container, spec);
    return { container, inst };
  }

  it('renders a literal value, label, target delta, and updates/destroys cleanly', () => {
    const { container, inst } = mount(kpiSpec({ value: 1234.5, label: 'Revenue', delta: 0.125, format: '$,.1f' }));

    expect(container.textContent).toContain('Revenue');
    expect(container.textContent).toContain('$1,234.5');
    expect(container.textContent).toContain('▲ +$0.1');

    inst.update(kpiSpec({ value: 98, label: 'Churn', delta: -0.08 }));
    expect(container.textContent).toContain('Churn');
    expect(container.textContent).toContain('98');
    expect(container.textContent).toContain('▼ -8.0%');

    inst.destroy();
    expect(container.querySelector('.graphein-root')).toBeNull();
  });

  it('aggregates value and delta fields and renders an SVG sparkline', () => {
    const spec = kpiSpec({
      data: [
        { month: 'Jan', sales: 10, delta: 0.1 },
        { month: 'Feb', sales: 15, delta: 0.2 },
        { month: 'Mar', sales: 25, delta: -0.1 },
      ],
      value: { field: 'sales', aggregate: 'sum' },
      delta: { field: 'delta', aggregate: 'mean' },
      sparkline: { field: 'sales' },
      label: 'Bookings',
      dimensions: { width: 420, height: 260 },
    });

    const { container, inst } = mount(spec);

    expect(container.textContent).toContain('Bookings');
    expect(container.textContent).toContain('50');
    expect(container.textContent).toContain('▲ +6.7%');
    expect(container.querySelector('svg path[stroke]')).not.toBeNull();
    expect(inst.report().ok).toBe(true);
  });


  it('keeps headless KPI value, label, and delta labels legible without collisions', () => {
    const spec = kpiSpec({
      value: 82395,
      label: 'Annual recurring revenue',
      delta: 0.124,
      format: '$,.0f',
      title: 'ARR momentum',
    });

    const report = renderToContext({ marks: fakeContext(), width: 820, height: 460 }, spec);

    expect(report.ok).toBe(true);
    expect(report.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain('label-collision');
    expect(report.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain('low-contrast-text');
  });

  it('shows an em dash for non-finite aggregate results and supports implicit sparkline fields', () => {
    const { container } = mount(
      kpiSpec({
        data: [{ v: 'n/a' }, { v: null }],
        value: { field: 'v', aggregate: 'sum' },
        delta: { field: 'missing', aggregate: 'sum' },
        sparkline: true,
      }),
    );

    expect(container.textContent).toContain('—');
    expect(container.querySelector('svg')).toBeNull();
  });

  it('filters non-finite sparkline values and renders one-point/all-equal sparklines', () => {
    const single = kpiSpec({
      data: [{ v: 'n/a' }, { v: 5 }, { v: NaN }],
      value: { field: 'v', aggregate: 'sum' },
      delta: undefined,
      sparkline: { field: 'v' },
    });
    expect(kpiSparklineSeries(single, single.data ?? [])).toEqual([5]);
    const { container } = mount(single);
    expect(container.querySelector('svg circle')).not.toBeNull();

    const equal = mount(
      kpiSpec({
        data: [{ v: 2 }, { v: 2 }, { v: 2 }],
        value: { field: 'v', aggregate: 'sum' },
        delta: undefined,
        sparkline: { field: 'v' },
      }),
    );
    expect(equal.container.querySelector('svg path[stroke]')).not.toBeNull();
  });
});

describe('drawKpi — comparisons + card degradation', () => {
  it('renders comparison rows with labels and signed, colored values', () => {
    const surface = makeSurface();
    drawKpi(
      surface,
      kpiSpec({
        value: 12585,
        delta: undefined,
        format: ',.0f',
        comparisons: [
          { label: 'BU', delta: -0.02, amount: -268 },
          { label: 'PY', delta: 0.02, amount: 295 },
        ],
      }),
      resolveTheme('light'),
      { width: 360, height: 320 },
    );

    const text = surface.overlay.textContent ?? '';
    expect(text).toContain('12,585');
    expect(text).toContain('BU');
    expect(text).toContain('▼ -2% : -268');
    expect(text).toContain('PY');
    expect(text).toContain('▲ 2% : 295');
  });

  it('degrades to a plain card with only a value + label (no arrows, no sparkline)', () => {
    const surface = makeSurface();
    drawKpi(
      surface,
      kpiSpec({ value: 42, delta: undefined, label: 'Active users', format: ',.0f' }),
      resolveTheme('light'),
      { width: 320, height: 200 },
    );

    const text = surface.overlay.textContent ?? '';
    expect(text).toContain('42');
    expect(text).toContain('Active users');
    expect(text).not.toContain('▲');
    expect(text).not.toContain('▼');
    expect(surface.overlay.querySelector('svg')).toBeNull();
  });

  it('renders a unit suffix after the value', () => {
    const surface = makeSurface();
    drawKpi(
      surface,
      kpiSpec({ value: 77.7, delta: undefined, format: ',.1f', unit: 'B' }),
      resolveTheme('light'),
      { width: 320, height: 200 },
    );
    expect(surface.overlay.textContent ?? '').toContain('B');
  });

  it('does not draw its own background or border (consistent with other visuals)', () => {
    const surface = makeSurface();
    drawKpi(surface, kpiSpec({ value: 10, delta: undefined }), resolveTheme('light'), { width: 320, height: 200 });
    const tile = surface.overlay.firstElementChild as HTMLElement;
    expect(tile).toBeTruthy();
    expect(tile.style.background).toBe('');
    expect(tile.style.border).toBe('');
  });
});

describe('drawKpi — sparkline markers', () => {
  const sparkSpec = (markers: boolean) =>
    kpiSpec({
      value: { field: 'v', aggregate: 'sum' },
      delta: undefined,
      data: [{ v: 3 }, { v: 1 }, { v: 5 }, { v: 2 }],
      sparkline: { field: 'v', markers },
    });

  it('draws min/max/last marker circles by default', () => {
    const surface = makeSurface();
    drawKpi(surface, sparkSpec(true), resolveTheme('light'), { width: 360, height: 260 });
    expect(surface.overlay.querySelectorAll('svg circle').length).toBeGreaterThanOrEqual(2);
  });

  it('omits markers when markers:false but keeps the line', () => {
    const surface = makeSurface();
    drawKpi(surface, sparkSpec(false), resolveTheme('light'), { width: 360, height: 260 });
    expect(surface.overlay.querySelectorAll('svg circle').length).toBe(0);
    expect(surface.overlay.querySelector('svg path[stroke]')).not.toBeNull();
  });
});

describe('drawKpi — headless canvas', () => {
  it('paints a rich scorecard without creating any DOM overlay', () => {
    const surface = {
      headless: true,
      marks: { ctx: fakeContext() },
      overlay: document.createElement('div'),
      width: 400,
      height: 300,
    } as unknown as Surface;

    expect(() =>
      drawKpi(
        surface,
        kpiSpec({
          value: { field: 'v', aggregate: 'sum' },
          format: ',.0f',
          data: [{ v: 1 }, { v: 3 }, { v: 2 }],
          sparkline: { field: 'v' },
          comparisons: [{ label: 'PY', delta: 0.02, amount: 295 }],
        }),
        resolveTheme('dark'),
        { width: 400, height: 300 },
      ),
    ).not.toThrow();
    expect(surface.overlay.childElementCount).toBe(0);
  });
});

describe('validateSpec — kpi (rich fields)', () => {
  it('accepts comparisons, a sparkline object, align, labelPosition, unit, and color', () => {
    expect(
      validateSpec(
        kpiSpec({
          comparisons: [{ label: 'BU', delta: -0.02, amount: -268 }],
          sparkline: { field: 'v', markers: false },
          align: 'start',
          labelPosition: 'above',
          unit: 'B',
          color: '#333',
        }),
      ).errors,
    ).toEqual([]);
  });

  it('rejects a bad align and a malformed comparison', () => {
    const errs = validateSpec(
      kpiSpec({
        align: 'middle' as unknown as KpiSpec['align'],
        comparisons: [{ label: '', delta: undefined } as unknown as KpiComparison],
      }),
    ).errors.map((e) => e.path);
    expect(errs).toContain('align');
    expect(errs.some((p) => p.startsWith('comparisons[0]'))).toBe(true);
  });
});
