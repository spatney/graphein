// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ChartSpec, PieSpec } from '../spec/types';
import { listChartTypes, starterSpec } from '../spec/templates';
import { validateSpec } from '../spec/validate';
import { renderToContext } from './headless';

function recordingContext() {
  const texts: string[] = [];
  let fills = 0;
  const state: Record<string, unknown> = {
    globalAlpha: 1, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1,
    measureText: (text: string) => ({ width: String(text).length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    fill: () => { fills++; },
    fillText: (text: string) => { texts.push(String(text)); },
  };
  const ctx = new Proxy(state, {
    get(target, key: string) { return key in target ? target[key] : () => {}; },
    set(target, key: string, value) { target[key] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, texts, fills: () => fills };
}

function draw(spec: ChartSpec, width = 820, height = 460) {
  expect(validateSpec(spec).valid).toBe(true);
  const recording = recordingContext();
  const report = renderToContext({ marks: recording.ctx, width, height }, spec);
  return { ...recording, report };
}

describe('renderer-supplied evidence coverage', () => {
  it.each(listChartTypes().map((info) => [info.type]))('%s records actual logical marks', (type) => {
    const spec = starterSpec(type);
    expect(validateSpec(spec).valid).toBe(true);
    const { report } = draw(spec);
    expect(report.evidence?.coverage.marks).toBe('complete');
    expect(report.evidence?.marks.drawn).toBeGreaterThan(0);
    expect(report.evidence?.marks.visible).toBeGreaterThan(0);
    expect(report.evidence?.geometry.nonFinite).toBe(0);
    expect(report.diagnostics.map((d) => d.code)).not.toContain('render-evidence-incomplete');
  });

  it('does not treat invalid values as painted bars or successful input-row counts', () => {
    const spec = { type: 'bar', data: [{ x: 'A', y: null }, { x: 'B', y: 'bad' }],
      encoding: { x: { field: 'x' }, y: { field: 'y' } } } as ChartSpec;
    const { report, fills } = draw(spec);
    expect(fills()).toBe(0);
    expect(report.markCount).toBe(2);
    expect(report.evidence?.marks).toMatchObject({ drawn: 0, visible: 0 });
    expect(report.diagnostics.map((d) => d.code)).toContain('no-visible-marks');
    expect(report.ok).toBe(false);
    expect(validateSpec({ type: 'bar', data: spec.data }).valid).toBe(false);
  });

  it.each(['kpi', 'gauge', 'bullet'] as const)('%s supports a literal value with no data rows', (type) => {
    const { report, texts } = draw({ type, value: 10, max: 100, data: [] } as ChartSpec);
    expect(report.markCount).toBe(0);
    expect(report.evidence?.marks.byKind.value).toEqual({ drawn: 1, visible: 1 });
    expect(report.evidence?.data).toMatchObject({ representation: 'literal', inputRows: 0, omittedRows: 0 });
    expect(report.diagnostics.map((d) => d.code)).not.toContain('empty-data');
    expect(report.diagnostics.map((d) => d.code)).not.toContain('no-visible-marks');
    expect(texts.some((text) => text.includes('10'))).toBe(true);
  });

  it('counts aggregated pie slices independently from source rows', () => {
    const spec: PieSpec = { type: 'pie', labels: false, legend: false,
      data: [{ k: 'A', v: 2 }, { k: 'A', v: 3 }, { k: 'B', v: 5 }],
      encoding: { theta: { field: 'v' }, color: { field: 'k' } } };
    const { report, fills } = draw(spec);
    expect(fills()).toBe(2);
    expect(report.markCount).toBe(3);
    expect(report.evidence?.marks.byKind.slice).toEqual({ drawn: 2, visible: 2 });
    expect(report.evidence?.data).toMatchObject({ representedRows: 3, omittedRows: 0, representation: 'aggregate' });
    expect(report.evidence?.labels?.suppressed).toBe(0);
  });

  it('records required heatmap labels rejected by readableWithin', () => {
    const { report } = draw({ type: 'heatmap', data: [{ x: 'Long name '.repeat(15), y: 'Another long label '.repeat(8), v: 2 }],
      encoding: { x: { field: 'x' }, y: { field: 'y' }, color: { field: 'v' } } }, 240, 160);
    expect(report.evidence?.marks.visible).toBe(1);
    expect(report.diagnostics.some((d) => d.code === 'labels-suppressed' && d.details?.required === true)).toBe(true);
    expect(report.ok).toBe(false);
  });

  it('does not report intentionally hidden axes as suppressed labels', () => {
    const { report } = draw({ type: 'bar', axes: { x: { show: false, labels: false }, y: { show: false, labels: false } },
      legend: false, data: Array.from({ length: 50 }, (_, i) => ({ x: `Long category ${i}`, y: i + 1 })),
      encoding: { x: { field: 'x' }, y: { field: 'y' } } }, 240, 160);
    expect(report.diagnostics.some((d) => d.code === 'labels-suppressed' && d.details?.role === 'axis-label')).toBe(false);
    expect(report.diagnostics.map((d) => d.code)).not.toContain('axis-label-overlap');
  });

  it('counts line runs, segments and singleton points distinctly', () => {
    const spec: ChartSpec = { type: 'line', data: [{ x: 1, y: 2 }, { x: 2, y: 4 }, { x: 3, y: 3 }],
      encoding: { x: { field: 'x', type: 'quantitative' }, y: { field: 'y' } } };
    const { report } = draw(spec);
    expect(report.evidence?.marks).toMatchObject({ drawn: 1, segments: 2, byKind: { 'line-run': { drawn: 1 } } });
    const singleton = draw({ ...spec, data: [{ x: 1, y: 2 }] });
    expect(singleton.report.evidence?.marks.byKind.point?.drawn).toBe(1);
    expect(singleton.report.evidence?.marks.segments).toBe(0);
  });

  it('records derived combo layers and histogram bins without source-row assertions', () => {
    const combo = draw({ type: 'combo', data: [{ x: 'A', a: 1, b: 2 }, { x: 'B', a: 2, b: 3 }],
      encoding: { x: { field: 'x' } }, layers: [{ mark: 'bar', encoding: { y: { field: 'a' } } }, { mark: 'line', encoding: { y: { field: 'b' } } }] });
    expect(combo.report.evidence?.marks.byKind.bar?.drawn).toBe(2);
    expect(combo.report.evidence?.marks.byKind['line-run']?.drawn).toBe(1);
    expect(combo.report.evidence?.data.representation).toBe('derived');
    expect(combo.report.evidence?.data.representedRows).toBeUndefined();
    const histogram = draw({ type: 'histogram', data: [{ x: 1 }, { x: 1 }, { x: 2 }, { x: 2 }],
      bin: { extent: [0, 3], step: 1 }, encoding: { x: { field: 'x', type: 'quantitative' } } });
    expect(histogram.report.evidence?.marks.byKind.bar?.drawn).toBe(2);
    expect(histogram.report.evidence?.data.representedRows).toBe(4);
  });

  it('counts table body cells and reports static omissions, not fake row marks', () => {
    const spec: ChartSpec = { type: 'table', columns: [{ field: 'x' }, { field: 'v' }],
      data: [{ x: 'A', v: 1 }, { x: 'B', v: 2 }] };
    const table = draw(spec);
    expect(table.report.evidence?.marks.byKind.cell?.drawn).toBe(4);
    const small = draw({ ...spec, data: Array.from({ length: 20 }, (_, i) => ({ x: String(i), v: i })) }, 240, 160);
    expect(small.report.evidence?.data.omittedRows).toBeGreaterThan(0);
    expect(small.report.diagnostics.some((d) => d.code === 'labels-suppressed' && d.details?.reason === 'static-viewport')).toBe(true);
  });

  it('does not turn dropdown source rows into visible options', () => {
    const { report } = draw({ type: 'dropdown', field: 'x', data: Array.from({ length: 100 }, (_, i) => ({ x: `Option ${i}` })) });
    expect(report.markCount).toBe(100);
    expect(report.evidence?.marks.byKind.control?.drawn).toBe(1);
    expect(report.evidence?.data.representation).toBe('control');
    expect(report.evidence?.data.representedRows).toBeUndefined();
  });

  it('applies literal filters and distinguishes filtered-empty input from unusable observations', () => {
    const { report } = draw({ type: 'bar', data: [{ x: 'A', y: 2 }], filter: [{ field: 'x', oneOf: ['missing'] }],
      encoding: { x: { field: 'x' }, y: { field: 'y' } } });
    expect(report.markCount).toBe(0);
    expect(report.evidence?.data.inputRows).toBe(0);
    expect(report.evidence?.marks.visible).toBe(0);
    expect(report.diagnostics.map((d) => d.code)).toContain('empty-data');
  });

  it('does not count matrix row headers or missing placeholders as aggregate values', () => {
    const { report } = draw({ type: 'matrix', data: [{ group: 'A', v: 'bad' }, { group: 'B', v: null }],
      rows: ['group'], values: [{ field: 'v', op: 'sum' }] });
    expect(report.evidence?.marks.visible).toBe(0);
    expect(report.diagnostics.map((d) => d.code)).toContain('no-visible-marks');
  });

  it('diagnoses unusable waterfall source rows even if its legacy model paints zero placeholders', () => {
    const { report } = draw({ type: 'waterfall', data: [{ stage: 'A', v: 'bad' }, { stage: 'B', v: null }],
      encoding: { stage: { field: 'stage' }, value: { field: 'v' } } });
    expect(report.evidence?.data).toMatchObject({ inputRows: 2, representedRows: 0, omittedRows: 2 });
    expect(report.diagnostics.map((d) => d.code)).toContain('unrepresented-data');
    expect(report.ok).toBe(false);
  });

  it('combines facet evidence and drawn labels without model-only fallback', () => {
    const { report } = draw({ type: 'bar', facet: { field: 'group' },
      data: [{ x: 'A', y: 1, group: 'one' }, { x: 'B', y: 2, group: 'two' }],
      encoding: { x: { field: 'x' }, y: { field: 'y' } } });
    expect(report.markCount).toBe(2);
    expect(report.evidence?.marks.byKind.bar?.drawn).toBe(2);
    expect(report.evidence?.coverage.marks).toBe('complete');
    expect(report.evidence?.labels?.drawn).toBeGreaterThan(0);
  });
});
