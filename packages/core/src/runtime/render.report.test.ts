// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { render } from './render';
import { repairReport, type RenderReport } from './report';
import type { BarSpec, ChartSpec, LineSpec } from '../spec/types';
import { installCanvasStub, restoreCanvasStub } from '../test/canvasStub';

// A permissive Canvas2D stub so render() can mount a real Surface in jsdom.
let prevAnim: boolean | undefined;
beforeAll(() => {
  installCanvasStub({ measure: (text) => String(text).length * 6 });
  prevAnim = globalThis.__GRAPHEIN_DISABLE_ANIM;
  globalThis.__GRAPHEIN_DISABLE_ANIM = true; // report computed synchronously
});
afterAll(() => {
  restoreCanvasStub();
  globalThis.__GRAPHEIN_DISABLE_ANIM = prevAnim;
});

const mount = (): HTMLElement => {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
};

const diagnostic = (spec: ChartSpec, code: string) => {
  const chart = render(mount(), spec);
  const report = chart.report();
  chart.destroy();
  const d = report.diagnostics.find((x) => x.code === code);
  expect(d).toBeDefined();
  return { report, d: d! };
};

function expectIdempotentRepair(spec: ChartSpec, report: RenderReport) {
  const once = repairReport(spec, report);
  const twice = repairReport(once.spec, report);
  expect(twice.spec).toEqual(once.spec);
  expect(once.applied.length).toBeGreaterThan(0);
  return once;
}

describe('render().report() — end to end', () => {
  it('keeps dense rotated category labels within the canvas without hiding data marks', () => {
    const host = mount();
    const chart = render(host, {
      type: 'bar',
      dimensions: { width: 240, height: 160 },
      data: Array.from({ length: 44 }, (_, index) => ({
        category: `Category ${index}`,
        value: index + 1,
      })),
      encoding: { x: { field: 'category' }, y: { field: 'value' } },
    });
    try {
      const report = chart.report();
      expect(report.evidence?.marks.drawn).toBe(44);
      expect(report.diagnostics.some((item) => item.code === 'labels-suppressed')).toBe(true);
      expect(
        report.diagnostics.filter((item) =>
          ['label-collision', 'text-occluded'].includes(item.code),
        ),
      ).toEqual([]);
    } finally {
      chart.destroy();
      host.remove();
    }
  });

  it('exposes a populated report after the first draw', () => {
    const spec: BarSpec = {
      type: 'bar',
      dimensions: { width: 640, height: 400 },
      data: [
        { cat: 'A', v: 3 },
        { cat: 'B', v: 5 },
        { cat: 'C', v: 8 },
      ],
      encoding: { x: { field: 'cat' }, y: { field: 'v' } },
    };
    const chart = render(mount(), spec);
    const report = chart.report();
    expect(report.type).toBe('bar');
    expect(report.markCount).toBe(3);
    expect(report.plot).toBeDefined();
    expect(report.ok).toBe(true);
    expect(report.diagnostics.every((d) => d.fix === undefined)).toBe(true);
    expect(report.summary).toBe(
      'C is the largest at 8 (50% of the 16 total), A the smallest at 3.',
    );
    chart.destroy();
  });

  it('reports diagnostics for an empty dataset', () => {
    const spec: BarSpec = {
      type: 'bar',
      dimensions: { width: 640, height: 400 },
      data: [],
      encoding: { x: { field: 'cat' }, y: { field: 'v' } },
    };
    const chart = render(mount(), spec);
    const report = chart.report();
    expect(report.diagnostics.map((d) => d.code)).toContain('empty-data');
    expect(report.ok).toBe(false);
    chart.destroy();
  });

  it('refreshes the report on update()', () => {
    const el = mount();
    const chart = render(el, {
      type: 'bar',
      dimensions: { width: 640, height: 400 },
      data: [{ cat: 'A', v: 1 }],
      encoding: { x: { field: 'cat' }, y: { field: 'v' } },
    } as BarSpec);
    expect(chart.report().markCount).toBe(1);
    chart.update({
      type: 'bar',
      dimensions: { width: 640, height: 400 },
      data: [
        { cat: 'A', v: 1 },
        { cat: 'B', v: 2 },
      ],
      encoding: { x: { field: 'cat' }, y: { field: 'v' } },
    } as BarSpec);
    expect(chart.report().markCount).toBe(2);
    chart.destroy();
  });

  it('does not accumulate DOM value evidence when reports refresh measurements', () => {
    const host = mount();
    const chart = render(host, { type: 'kpi', value: 10 });
    for (let i = 0; i < 3; i++) expect(chart.report().evidence?.marks.byKind.value?.drawn).toBe(1);
    chart.update({ type: 'kpi', value: 20 });
    expect(chart.report().evidence?.marks.byKind.value?.drawn).toBe(1);
    const last = chart.report();
    chart.destroy();
    expect(chart.report()).toEqual(last);
    host.remove();
  });
  it('renders transform output (not raw rows) when there is no cross-filter', () => {
    const spec: BarSpec = {
      type: 'bar',
      dimensions: { width: 640, height: 400 },
      data: [
        { region: 'West', amount: 120 },
        { region: 'West', amount: 95 },
        { region: 'East', amount: 80 },
        { region: 'North', amount: 0 },
      ],
      transform: [
        { filter: { field: 'amount', gt: 0 } },
        { aggregate: [{ op: 'sum', field: 'amount', as: 'revenue' }], groupby: ['region'] },
      ],
      encoding: { x: { field: 'region' }, y: { field: 'revenue' } },
    };
    const chart = render(mount(), spec);
    // Filter drops North(0), then sum-by-region → 2 bars; the model must reflect
    // the transformed rows, not the 4 raw ones.
    expect(chart.report().markCount).toBe(2);
    chart.destroy();
  });

  it('attaches an x label rotation fix for axis label overlap', () => {
    const cats = Array.from({ length: 14 }, (_, i) => `Category label ${i + 1}`);
    const spec: BarSpec = {
      type: 'bar',
      dimensions: { width: 320, height: 240 },
      data: cats.map((cat, i) => ({ cat, v: i + 1 })),
      encoding: { x: { field: 'cat' }, y: { field: 'v' } },
      axes: { x: { labelAngle: 0 } },
    };
    const { report, d } = diagnostic(spec, 'axis-label-overlap');
    expect(d.fix).toEqual([{ op: 'replace', path: '/axes/x/labelAngle', value: 45 }]);
    expect(d.action?.safety).toBe('requires-review');
    const repaired = expectIdempotentRepair(spec, report);
    expect((repaired.spec as BarSpec).axes?.x?.labelAngle).toBe(45);
  });

  it('attaches a bottom legend-position fix for legend overflow', () => {
    const data = Array.from({ length: 12 }, (_, i) => i).flatMap((i) =>
      ['A', 'B', 'C'].map((x) => ({ x, y: i + 1, k: `series ${i + 1}` })),
    );
    const spec: LineSpec = {
      type: 'line',
      dimensions: { width: 520, height: 150 },
      data,
      encoding: { x: { field: 'x', type: 'nominal' }, y: { field: 'y' }, series: { field: 'k' } },
    };
    const { report, d } = diagnostic(spec, 'legend-overflow');
    expect(d.fix).toEqual([{ op: 'add', path: '/legend', value: { position: 'bottom' } }]);
    const repaired = expectIdempotentRepair(spec, report);
    expect((repaired.spec as LineSpec).legend).toEqual({ position: 'bottom' });
  });

  it('offers a palette change for too many colors only when it adds distinct ones', () => {
    const data = Array.from({ length: 10 }, (_, i) => i).flatMap((i) =>
      ['A', 'B', 'C'].map((x) => ({ x, y: i + 1, k: `series ${i + 1}` })),
    );
    const spec: LineSpec = {
      type: 'line',
      dimensions: { width: 900, height: 600 },
      data,
      encoding: { x: { field: 'x', type: 'nominal' }, y: { field: 'y' }, series: { field: 'k' } },
    };
    const distinct = diagnostic(spec, 'too-many-colors').d;
    expect(distinct.details).toMatchObject({ seriesCount: 10, colorCount: 10 });
    expect(distinct.fix).toBeUndefined();
    expect(distinct.hint).toContain('"top" transform');

    const repeating: LineSpec = { ...spec, palette: ['#1d4ed8', '#b91c1c', '#15803d'] };
    const { report, d } = diagnostic(repeating, 'too-many-colors');
    expect(d.details).toMatchObject({ seriesCount: 10, colorCount: 3 });
    expect(d.fix).toEqual([{ op: 'remove', path: '/palette' }]);
    const repaired = expectIdempotentRepair(repeating, report).spec as LineSpec;
    expect(diagnostic(repaired, 'too-many-colors').d.details).toMatchObject({ colorCount: 10 });
  });

  it('removes a manual y domain when marks are clipped', () => {
    const spec: LineSpec = {
      type: 'line',
      dimensions: { width: 640, height: 400 },
      data: [
        { x: 'A', v: 0 },
        { x: 'B', v: 150 },
      ],
      encoding: {
        x: { field: 'x', type: 'nominal' },
        y: { field: 'v', scale: { domain: [0, 120] } },
      },
    };
    const { report, d } = diagnostic(spec, 'marks-clipped');
    expect(d.fix).toEqual([{ op: 'remove', path: '/encoding/y/scale/domain' }]);
    const repaired = expectIdempotentRepair(spec, report);
    expect((repaired.spec as LineSpec).encoding.y.scale?.domain).toBeUndefined();
  });
});
