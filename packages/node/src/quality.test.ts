import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import * as core from 'graphein';
import * as internal from 'graphein/internal';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { NodeRenderError, renderChart, type NodeRenderResult } from './index';

vi.mock('graphein', async (importOriginal) => {
  const actual = await importOriginal<typeof import('graphein')>();
  return {
    ...actual,
    draft: vi.fn(actual.draft),
  };
});

vi.mock('graphein/internal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('graphein/internal')>();
  return {
    ...actual,
    renderToContext: vi.fn(actual.renderToContext),
    setMeasureContext: vi.fn(actual.setMeasureContext),
  };
});

vi.mock('@napi-rs/canvas', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@napi-rs/canvas')>();
  return {
    ...actual,
    createCanvas: vi.fn((width: number, height: number) => {
      const canvas = actual.createCanvas(width, height);
      vi.spyOn(canvas, 'toBuffer');
      return canvas;
    }),
  };
});

const bar: core.BarSpec = {
  type: 'bar', data: [{ category: 'A', value: 2 }, { category: 'B', value: 5 }],
  encoding: { x: { field: 'category' }, y: { field: 'value' } },
};

afterEach(() => vi.clearAllMocks());

describe('Node presentation-quality adapter', () => {
  it('preserves chart-only typing and distinguishes dashboard/unknown-spec reports', () => {
    const chartDraft = (spec: core.ChartSpec) => core.draft(spec);
    const dashboardDraft = (spec: core.DashboardSpec) => core.draft(spec);
    const anyDraft = (spec: core.AnySpec) => core.draft(spec);
    const anyImage = (spec: core.AnySpec) => renderChart(spec);
    expectTypeOf(chartDraft).returns.toEqualTypeOf<core.DraftResult<core.RenderReport>>();
    expectTypeOf(dashboardDraft).returns.toEqualTypeOf<core.DraftResult<core.DashboardRenderReport>>();
    expectTypeOf(anyDraft).returns.toEqualTypeOf<core.DraftResult>();
    expectTypeOf(anyImage).returns.toEqualTypeOf<NodeRenderResult<core.AnyRenderReport>>();
  });

  it('retains one direct render by default and when explicitly disabled', () => {
    for (const options of [{}, { quality: false }]) {
      const rendered = renderChart(bar, { width: 480, height: 300, dpr: 1, ...options });
      expect(rendered.quality).toBeUndefined();
      expect(rendered.warnings).toBeUndefined();
      expect(rendered.spec).toBe(bar);
      expectTypeOf(rendered.report).toEqualTypeOf<core.RenderReport>();
    }
    expect(core.draft).not.toHaveBeenCalled();
    expect(internal.renderToContext).toHaveBeenCalledTimes(2);
    expect(vi.mocked(internal.setMeasureContext).mock.results.every((r) => typeof r.value === 'function')).toBe(true);
  });

  it('uses core draft exactly once and only encodes the selected final frame', () => {
    const input: core.BarSpec = {
      ...bar,
      data: Array.from({ length: 24 }, (_, i) => ({
        category: 'Total', value: i + 1, series: `A long series name ${i}`,
      })),
      encoding: { ...bar.encoding, series: { field: 'series' } },
    };
    const before = structuredClone(input);
    const result = renderChart(input, { width: 380, height: 260, dpr: 1, quality: true });
    expect(core.draft).toHaveBeenCalledTimes(1);
    expect(result.quality?.renderPasses).toBeGreaterThanOrEqual(2);
    expect(result.quality?.renderPasses).toBeLessThanOrEqual(3);
    const canvas = vi.mocked(createCanvas).mock.results[0].value;
    expect(canvas.toBuffer).toHaveBeenCalledTimes(1);
    const selectedPass = result.quality?.iterations.find((i) => i.pass === result.quality?.selectedPass);
    expect(result.report).toBe(selectedPass?.report);
    expect(input).toEqual(before);
    const direct = renderChart(result.spec, { width: 380, height: 260, dpr: 1 });
    expect(result.png.equals(direct.png)).toBe(true);
    expect(result.report).toEqual(direct.report);
    expect(vi.mocked(internal.setMeasureContext).mock.results.every((r) => typeof r.value === 'function')).toBe(true);
  });

  it('preserves explicit palette and domain decisions in opt-in mode', () => {
    const input: core.BarSpec = {
      ...bar, palette: ['#223344', '#667788'],
      encoding: { ...bar.encoding, y: { field: 'value', scale: { domain: [2, 4] } } },
    };
    const result = renderChart(input, { quality: true, width: 480, height: 300, dpr: 1 });
    expect(result.spec).toEqual(input);
    expect(result.report.diagnostics.some((d) => d.code === 'truncated-baseline')).toBe(true);
    expect(result.quality?.applied).toEqual([]);
  });

  it.each([['A', 1], ['missing', 0]] as const)(
    'keeps seeded filters (%s) consistent with selected pixels/report and untouched input',
    (category, expectedRows) => {
      const input: core.BarSpec = {
        ...bar,
        params: [{
          name: 'category',
          select: { type: 'point', fields: ['category'] },
          value: { kind: 'set', field: 'category', values: [category] },
        }],
        filter: [{ param: 'category' }],
      };
      const result = renderChart(input, { quality: true, width: 480, height: 300, dpr: 1 });
      expect(result.report.markCount).toBe(expectedRows);
      expect(result.report.evidence?.data.inputRows).toBe(expectedRows);
      expect(result.spec.data).toBe(input.data);
      expect(result.spec.data).toHaveLength(2);
      expect(result.quality?.renderPasses).toBeLessThanOrEqual(3);
      if (expectedRows === 0) {
        expect(result.report.evidence?.marks.visible).toBe(0);
        expect(result.report.diagnostics.some((d) => d.code === 'empty-data')).toBe(true);
      }
      expect(result.png.equals(renderChart(result.spec, { width: 480, height: 300, dpr: 1 }).png)).toBe(true);
    },
  );

  it('retains the explicit empty-theme fallback decision as a validation warning', () => {
    const input: core.BarSpec = {
      ...bar,
      theme: { ...core.lightTheme, color: { ...core.lightTheme.color, palette: [] } },
    };
    const result = renderChart(input, { quality: true, width: 480, height: 300, dpr: 1 });
    expect(result.warnings).toContainEqual(expect.objectContaining({
      rule: 'empty-theme-palette', path: 'theme.color.palette',
      severity: 'warning', requiresDecision: true,
    }));
    expect(result.spec).toEqual(input);
    expect(result.quality?.applied).toEqual([]);
  });

  it('rejects an empty explicit palette rather than automatically replacing it', () => {
    let caught: unknown;
    try {
      renderChart({ ...bar, palette: [] }, { quality: true });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NodeRenderError);
    if (!(caught instanceof NodeRenderError)) throw new Error('Expected a structured rendering error.');
    expect(caught.result.errors).toContainEqual(expect.objectContaining({
      path: 'palette', requiresDecision: true,
    }));
    expect(caught.result.patches).toEqual([]);
    expect(caught.result.quality).toMatchObject({ renderPasses: 0, stopReason: 'invalid-spec' });
    expect(vi.mocked(createCanvas).mock.results[0].value.toBuffer).not.toHaveBeenCalled();
  });

  it('supports a typed dashboard without per-view quality loops', () => {
    const dash: core.DashboardSpec = {
      type: 'dashboard',
      views: [
        { id: 'a', spec: { type: 'kpi', value: 5 } },
        { id: 'b', spec: bar },
      ],
    };
    const result = renderChart(dash, { quality: true, width: 640, height: 360, dpr: 1 });
    expect(core.draft).toHaveBeenCalledTimes(1);
    expect(result.report.type).toBe('dashboard');
    expectTypeOf(result.report).toEqualTypeOf<core.DashboardRenderReport>();
    expect(result.quality?.renderPasses).toBeLessThanOrEqual(3);
    expect(result.spec).toEqual(dash);
    expect(result.png.equals(renderChart(result.spec, { width: 640, height: 360, dpr: 1 }).png)).toBe(true);
  });

  it('returns transparent invalid-input failure and releases the measurement context', () => {
    let caught: unknown;
    try {
      renderChart(JSON.parse('{"type":"line"}'), { quality: true });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NodeRenderError);
    if (!(caught instanceof NodeRenderError)) throw new Error('Expected a structured rendering error.');
    expect(caught.result.quality).toMatchObject({ evaluated: false, renderPasses: 0, stopReason: 'invalid-spec' });
    expect(vi.mocked(createCanvas).mock.results[0].value.toBuffer).not.toHaveBeenCalled();
    expect(vi.mocked(internal.setMeasureContext).mock.results.every((r) => typeof r.value === 'function')).toBe(true);
  });

  it('does not encode a partial frame when the shared controller throws', () => {
    vi.mocked(core.draft).mockImplementationOnce(() => { throw new Error('Render target failed'); });
    expect(() => renderChart(bar, { quality: true })).toThrow('Render target failed');
    expect(vi.mocked(createCanvas).mock.results[0].value.toBuffer).not.toHaveBeenCalled();
    expect(vi.mocked(internal.setMeasureContext).mock.results.every((r) => typeof r.value === 'function')).toBe(true);
  });

  it('makes font registration failures visible in both report and iteration history', () => {
    const register = vi.spyOn(GlobalFonts, 'registerFromPath').mockReturnValueOnce(null);
    const result = renderChart(bar, {
      quality: true, width: 480, height: 300, dpr: 1,
      fonts: [{ path: 'C:\\missing-graphein-test-font.ttf', family: 'Test Font' }],
    });
    expect(register).toHaveBeenCalledTimes(1);
    expect(result.fontRegistrations).toEqual([{
      family: 'Test Font', path: 'C:\\missing-graphein-test-font.ttf',
      registered: false, message: 'Font registration returned no font.',
    }]);
    expect(result.report.ok).toBe(false);
    expect(result.report.diagnostics.some((d) => d.code === 'font-fallback')).toBe(true);
    expect(result.quality?.stopReason).not.toBe('satisfied');
    expect(result.quality?.iterations.every((i) =>
      !i.report || i.report.diagnostics.some((d) => d.code === 'font-fallback'))).toBe(true);
    register.mockRestore();
  });
});
