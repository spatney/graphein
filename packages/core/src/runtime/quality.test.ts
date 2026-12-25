import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnySpec, DashboardSpec } from '../spec/dashboard';
import type { BarSpec } from '../spec/types';
import type { JsonPatchOp } from '../spec/jsonpatch';
import * as validation from '../spec/validate';
import { runQualityLoop } from './quality';
import type { DashboardRenderReport, RenderDiagnostic, RenderEvidence, RenderReport } from './report';

const bar: BarSpec = {
  type: 'bar',
  data: [{ category: 'North', value: 2 }, { category: 'South', value: 5 }],
  encoding: { x: { field: 'category' }, y: { field: 'value' } },
};
const angle: JsonPatchOp = { op: 'add', path: '/axes', value: { x: { labelAngle: 45 } } };
const legend: JsonPatchOp = { op: 'add', path: '/legend', value: { position: 'bottom' } };
const warning = (fix: JsonPatchOp[] = [angle], extra: Partial<RenderDiagnostic> = {}): RenderDiagnostic => ({
  code: 'axis-label-overlap', severity: 'warning', message: 'Labels overlap.', fix, ...extra,
});
const report = (diagnostics: RenderDiagnostic[] = [], extra: Partial<RenderReport> = {}): RenderReport => ({
  type: 'bar', size: { width: 640, height: 400 }, plot: { x: 40, y: 20, width: 560, height: 330 },
  markCount: 2, seriesCount: 1, colorCount: 1, diagnostics,
  ok: !diagnostics.some((d) => d.severity !== 'info'), ...extra,
});
const dashboardReport = (
  diagnostics: RenderDiagnostic[] = [],
  views: DashboardRenderReport['views'] = [],
): DashboardRenderReport => ({ ...report(diagnostics), type: 'dashboard', views });
const evidence = (): RenderEvidence => ({
  marks: { drawn: 2, visible: 2, byKind: { bar: { drawn: 2, visible: 2 } }, segments: 0 },
  data: { inputRows: 2, representedRows: 2, omittedRows: 0, reducedRows: 0, deferredRows: 0, representation: 'rows' },
  geometry: { method: 'primitive-bounds', nonFinite: 0, clipped: 0 },
  colors: { samples: [], truncated: false },
  coverage: { marks: 'complete', data: 'complete', geometry: 'complete', colors: 'complete', text: 'complete', textContrast: 'complete' },
  labels: { drawn: 4, suppressed: 0, requiredSuppressed: 0, contrastChecked: 4 },
});

afterEach(() => vi.restoreAllMocks());

describe('bounded presentation controller', () => {
  it('stops after a single already-satisfied render', () => {
    const paint = vi.fn(() => report());
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(1);
    expect(selected.quality).toMatchObject({
      evaluated: true, renderPasses: 1, selectedPass: 1, stopReason: 'satisfied', applied: [],
    });
    expect(selected.spec).toBe(bar);
  });

  it('batches eligible defaults into one candidate and preserves input data and explicit settings', () => {
    const original: BarSpec = {
      ...bar, data: [{ category: 'North', value: 2, date: new Date('2024-01-01') }],
      axes: { x: { ticks: 3, format: '.2f' }, y: { grid: false } },
      encoding: { ...bar.encoding, y: { field: 'value', scale: { domain: [0, 6] } } },
    };
    const before = structuredClone(original);
    const fixes = [warning([{ op: 'add', path: '/axes/x/labelAngle', value: 45 }]), warning([legend], { code: 'legend-overflow' })];
    const paint = vi.fn().mockReturnValueOnce(report(fixes)).mockReturnValueOnce(report());
    const selected = runQualityLoop(original, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(2);
    expect(selected.spec).toMatchObject({
      axes: { x: { ticks: 3, format: '.2f', labelAngle: 45 }, y: { grid: false } },
      legend: { position: 'bottom' }, encoding: original.encoding, data: original.data,
    });
    expect(original).toEqual(before);
    expect(selected.spec.data).toBe(original.data);
    expect(selected.spec.type === 'bar' && selected.spec.encoding).toBe(original.encoding);
    expect(selected.quality.applied).toHaveLength(2);
    expect(selected.quality.stopReason).toBe('satisfied');
    expect(selected.report).toBe(selected.quality.iterations[1].report);
  });

  it.each([
    { op: 'remove', path: '/encoding/y/scale/domain' },
    { op: 'replace', path: '/palette', value: 'colorblind' },
    { op: 'add', path: '/data', value: [] },
    { op: 'add', path: '/transform', value: [{ aggregate: [{ op: 'sum', field: 'value', as: 'value' }] }] },
    { op: 'add', path: '/encoding/x/type', value: 'quantitative' },
    { op: 'add', path: '/type', value: 'pie' },
    { op: 'add', path: '/axes', value: { x: { labels: false } } },
    { op: 'add', path: '/legend', value: false },
    { op: 'add', path: '/padding', value: { bottom: 200 } },
    { op: 'add', path: '/__proto__/palette', value: 'colorblind' },
  ] satisfies JsonPatchOp[])('blocks semantic or unapproved changes: $path', (fix) => {
    const paint = vi.fn(() => report([warning([fix])]));
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(1);
    expect(selected.spec).toBe(bar);
    expect(selected.report?.ok).toBe(false);
    expect(selected.quality.stopReason).toBe('blocked');
    expect(selected.quality.rejected).toHaveLength(1);
  });

  it.each([
    { ...bar, palette: ['#123456', '#abcdef'] },
    { ...bar, palette: 'bright' },
    { ...bar, theme: 'my-brand' },
    { ...bar, theme: { base: 'my-brand' } },
    { ...bar, theme: { color: { palette: ['#123456', '#abcdef'] } } },
  ])('never overrides an explicit palette, including a custom theme', (input) => {
    // Validation is not needed to establish the provenance of a partial theme.
    const paint = vi.fn(() => report([warning([{ op: 'add', path: '/palette', value: 'colorblind' }])]));
    const selected = runQualityLoop(input as BarSpec, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(1);
    expect(selected.spec).toBe(input);
    expect(selected.quality.stopReason).toBe('blocked');
  });

  it('allows an absent default palette without granting permission to replace an explicit one', () => {
    const paint = vi.fn().mockReturnValueOnce(report([warning([
      { op: 'add', path: '/palette', value: 'colorblind' },
    ], { code: 'low-contrast-mark' })])).mockReturnValueOnce(report());
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(selected.spec).toMatchObject({ palette: 'colorblind' });
    expect(paint).toHaveBeenCalledTimes(2);
  });

  it.each(['semantic', 'presentation'] as const)('respects review-required %s classifications', (kind) => {
    const paint = vi.fn(() => report([warning([angle], {
      action: { kind, safety: 'requires-review', paths: ['/axes'] },
    })]));
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(1);
    expect(selected.quality.rejected[0].reason).toMatch(/explicit caller decision/);
  });

  it.each([
    { ...bar, axes: { x: { labelAngle: 0 } } },
    { ...bar, axes: { x: { show: false } } },
    { ...bar, axes: { x: { labels: false } } },
  ])('preserves explicit axis settings rather than suppressing diagnostics', (input) => {
    const paint = vi.fn(() => report([warning([{ op: 'add', path: '/axes/x/labelAngle', value: 45 }])]));
    const selected = runQualityLoop(input, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(1);
    expect(selected.spec).toBe(input);
    expect(selected.quality.applied).toEqual([]);
  });

  it.each([false, true, { show: false }, { position: 'right' }] as const)(
    'preserves explicit legend values: %j', (value) => {
      const input: BarSpec = { ...bar, legend: value };
      const fix: JsonPatchOp = typeof value === 'object'
        ? { op: 'add', path: '/legend/position', value: 'bottom' } : legend;
      const paint = vi.fn(() => report([warning([fix])]));
      const selected = runQualityLoop(input, paint, true, vi.fn());
      expect(paint).toHaveBeenCalledTimes(1);
      expect(selected.spec).toBe(input);
    },
  );

  it('rolls back a non-improving candidate and returns the report for the final frame', () => {
    let frame: AnySpec | undefined;
    const reports = [report([warning()]), report([warning()]), report([warning()], { summary: 'Restored frame' })];
    const paint = vi.fn((spec: AnySpec) => {
      frame = spec;
      return reports[paint.mock.calls.length - 1];
    });
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(3);
    expect(frame).toBe(selected.spec);
    expect(selected.spec).toBe(bar);
    expect(selected.report).toBe(reports[2]);
    expect(selected.quality).toMatchObject({ renderPasses: 3, selectedPass: 3, stopReason: 'no-progress', applied: [] });
    expect(selected.quality.iterations.map((i) => i.phase)).toEqual(['initial', 'candidate', 'restore']);
    expect(selected.quality.rejected[0].reason).toMatch(/restored/);
  });

  it.each([
    report([], { markCount: 0 }),
    report([], { seriesCount: 0 }),
    report([], { colorCount: 0 }),
    report([], { plot: { x: 40, y: 20, width: 10, height: 10 } }),
    report([warning([], { code: 'new-problem' })]),
    report([warning([], { details: { collisions: 10 } })]),
  ])('rejects warning-count improvements that lose content or introduce regressions', (worse) => {
    const initial = report([warning([angle], { details: { collisions: 4 } })]);
    const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(worse).mockReturnValueOnce(initial);
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(selected.quality.stopReason).toBe('candidate-regressed');
    expect(selected.quality.renderPasses).toBe(3);
    expect(selected.spec).toBe(bar);
  });

  it('accepts the little room a fix costs', () => {
    const paint = vi.fn()
      .mockReturnValueOnce(report([warning([legend], { code: 'legend-overflow' })]))
      .mockReturnValueOnce(report([], { plot: { x: 40, y: 20, width: 560, height: 290 } }));
    expect(runQualityLoop(bar, paint, true, vi.fn()).quality).toMatchObject({ stopReason: 'satisfied', renderPasses: 2 });
  });

  it('judges the fix for a warning apart from optional tweaks', () => {
    const optional = warning([legend], { code: 'text-clipped', severity: 'info' });
    const fixed = vi.fn().mockReturnValueOnce(report([optional, warning()])).mockReturnValueOnce(report([]));
    const selected = runQualityLoop(bar, fixed, true, vi.fn());
    expect(selected.spec).toMatchObject({ axes: { x: { labelAngle: 45 } } });
    expect(selected.spec).not.toHaveProperty('legend');

    const failed = vi.fn().mockReturnValue(report([warning(), optional]));
    const { quality } = runQualityLoop(bar, failed, true, vi.fn());
    expect(quality.iterations[1].patches).toEqual([angle]);
    expect(quality.rejected.map((action) => action.diagnostic)).toEqual(['axis-label-overlap', 'text-clipped']);
  });

  it('recognizes measured improvement without hiding a remaining warning', () => {
    const paint = vi.fn()
      .mockReturnValueOnce(report([warning([angle], { details: { collisions: 10 } })]))
      .mockReturnValueOnce(report([warning([angle], { details: { collisions: 4 } })]));
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(selected.report?.ok).toBe(false);
    expect(selected.report?.diagnostics[0].details?.collisions).toBe(4);
    expect(selected.quality.applied).toHaveLength(1);
    expect(selected.quality.stopReason).toBe('no-progress');
    expect(paint).toHaveBeenCalledTimes(2);
  });

  it('does not mistake a smaller inexact collision lower bound for an improvement', () => {
    const initial = report([warning([angle], {
      code: 'label-collision', details: { collisions: 100, exact: false },
    })]);
    const candidate = report([warning([], {
      code: 'label-collision', details: { collisions: 40, exact: false },
    })]);
    const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(candidate).mockReturnValueOnce(initial);
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(3);
    expect(selected.spec).toBe(bar);
    expect(selected.report).toBe(initial);
    expect(selected.quality.stopReason).toBe('no-progress');
    expect(selected.quality.applied).toEqual([]);
    expect(selected.quality.rejected[0].reason).toMatch(/reliable improvement/);
  });

  it('rejects newly inexact diagnostics even if their reported counts decrease', () => {
    const initial = report([warning([angle], {
      code: 'label-collision', details: { collisions: 100, exact: true },
    })]);
    const candidate = report([warning([], {
      code: 'label-collision', details: { collisions: 40, exact: false },
    })]);
    const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(candidate).mockReturnValueOnce(initial);
    expect(runQualityLoop(bar, paint, true, vi.fn()).quality.stopReason).toBe('candidate-regressed');
    expect(paint).toHaveBeenCalledTimes(3);
  });

  it.each([
    (e: RenderEvidence) => { e.marks.visible = 0; },
    (e: RenderEvidence) => { e.marks.byKind.bar = { drawn: 1, visible: 1 }; },
    (e: RenderEvidence) => { e.data.representedRows = 1; },
    (e: RenderEvidence) => { e.data.omittedRows = 1; },
    (e: RenderEvidence) => { e.data.reducedRows = 1; },
    (e: RenderEvidence) => { e.geometry.nonFinite = 1; },
    (e: RenderEvidence) => { e.geometry.clipped = 1; },
    (e: RenderEvidence) => { e.coverage.text = 'none'; },
    (e: RenderEvidence) => { e.coverage.marks = 'partial'; },
    (e: RenderEvidence) => { e.labels = { drawn: 3, suppressed: 0, requiredSuppressed: 0, contrastChecked: 3 }; },
    (e: RenderEvidence) => { e.labels = { drawn: 4, suppressed: 1, requiredSuppressed: 1, contrastChecked: 4 }; },
    (e: RenderEvidence) => { e.labels = undefined; },
    (e: RenderEvidence) => { e.colors.truncated = true; },
  ])('does not optimize warning counts at the expense of measured evidence', (regress) => {
    const worseEvidence = evidence();
    regress(worseEvidence);
    const initial = report([warning()], { evidence: evidence() });
    const paint = vi.fn().mockReturnValueOnce(initial)
      .mockReturnValueOnce(report([], { evidence: worseEvidence })).mockReturnValueOnce(initial);
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(selected.quality.stopReason).toBe('candidate-regressed');
    expect(selected.spec).toBe(bar);
    expect(selected.report).toBe(initial);
  });

  it('rejects loss of evidence rather than falling back to positive legacy counts', () => {
    const initial = report([warning()], { evidence: evidence() });
    const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(report()).mockReturnValueOnce(initial);
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(selected.quality.stopReason).toBe('candidate-regressed');
  });

  it('does not treat newly known row accounting as a visual improvement from zero', () => {
    const before = evidence();
    before.coverage.data = 'none';
    delete before.data.representedRows;
    delete before.data.omittedRows;
    const initial = report([warning()], { evidence: before });
    const candidate = report([warning()], { evidence: evidence() });
    const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(candidate).mockReturnValueOnce(initial);
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(selected.quality.stopReason).toBe('no-progress');
    expect(selected.quality.applied).toEqual([]);
    expect(selected.spec).toBe(bar);
    expect(paint).toHaveBeenCalledTimes(3);
  });

  it.each(['omittedRows', 'reducedRows', 'deferredRows'] as const)(
    'does not silently replace known %s with an unknown count', (key) => {
      const before = evidence();
      before.coverage.data = 'partial';
      before.data[key] = 1;
      if (key !== 'reducedRows') before.data.representedRows = 1;
      const after = structuredClone(before);
      delete after.data[key];
      const initial = report([warning([angle], { details: { collisions: 10 } })], { evidence: before });
      const candidate = report([warning([], { details: { collisions: 4 } })], { evidence: after });
      const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(candidate).mockReturnValueOnce(initial);
      const selected = runQualityLoop(bar, paint, true, vi.fn());
      expect(selected.quality.stopReason).toBe('candidate-regressed');
      expect(selected.spec).toBe(bar);
      expect(paint).toHaveBeenCalledTimes(3);
    },
  );

  it('does not infer zero omissions from an unknown count when other exact findings improve', () => {
    const before = evidence();
    before.coverage.data = 'partial';
    before.data.representedRows = 1;
    delete before.data.omittedRows;
    const after = structuredClone(before);
    after.data.omittedRows = 1;
    const omitted: RenderDiagnostic = { code: 'unrepresented-data', severity: 'warning', message: 'Some source rows are omitted.' };
    const initial = report([warning([angle], { details: { collisions: 10 } }), omitted], { evidence: before });
    const candidate = report([warning([], { details: { collisions: 4 } }), omitted], { evidence: after });
    const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(candidate);
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(selected.quality.applied).toHaveLength(1);
    expect(selected.report?.evidence?.data.omittedRows).toBe(1);
    expect(paint).toHaveBeenCalledTimes(2);
  });

  it('compares observed contrast ratios, not just unchanged warning totals', () => {
    const initial = report([warning([angle], {
      code: 'low-contrast-text', details: { count: 1, min: 4.5, example: { ratio: 3 } },
    })]);
    const worse = report([warning([], {
      code: 'low-contrast-text', details: { count: 1, min: 4.5, example: { ratio: 2 } },
    })]);
    const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(worse).mockReturnValueOnce(initial);
    expect(runQualityLoop(bar, paint, true, vi.fn()).quality.stopReason).toBe('candidate-regressed');
    expect(paint).toHaveBeenCalledTimes(3);
  });

  it('does not grant per-diagnostic retries or spend the reserved rollback pass', () => {
    const paint = vi.fn()
      .mockReturnValueOnce(report([warning()]))
      .mockReturnValueOnce(report([warning([legend], { severity: 'info' })]));
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(2);
    expect(selected.quality.stopReason).toBe('pass-limit');
    expect(selected.quality.rejected[0].reason).toMatch(/restoration/);
  });

  it.each([1, 2] as const)('respects a smaller %s-pass budget without risking an unrestorable frame', (maxPasses) => {
    const paint = vi.fn(() => report([warning()]));
    const selected = runQualityLoop(bar, paint, { maxPasses }, vi.fn());
    expect(paint).toHaveBeenCalledTimes(1);
    expect(selected.quality.stopReason).toBe('pass-limit');
  });

  it('enforces the hard ceiling for JavaScript callers requesting a larger budget', () => {
    const paint = vi.fn(() => report([warning()]));
    const selected = runQualityLoop(bar, paint, JSON.parse('{"maxPasses":99}'), vi.fn());
    expect(selected.quality.maxPasses).toBe(3);
    expect(paint).toHaveBeenCalledTimes(3);
  });

  it('stops empty/no-op and unresolved patches before they render', () => {
    const paint = vi.fn(() => report([warning([]), warning([
      { op: 'add', path: '/axes/x/labelAngle', value: 45 },
    ])]));
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(1);
    expect(selected.quality.stopReason).toBe('no-progress');
    expect(selected.quality.rejected).toHaveLength(2);
  });

  it('deduplicates proposed actions and prevents a later oscillation', () => {
    const paint = vi.fn()
      .mockReturnValueOnce(report([warning(), warning()]))
      .mockReturnValueOnce(report([warning([
        { op: 'add', path: '/axes/x/labelAngle', value: 0 },
      ], { severity: 'info' })]));
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(2);
    expect(selected.spec).toMatchObject({ axes: { x: { labelAngle: 45 } } });
    expect(selected.quality.applied).toHaveLength(1);
    expect(selected.quality.rejected.map((a) => a.reason)).toEqual([
      'Repeated or no-op action.', 'Conflicts with an earlier action.',
    ]);
  });

  it('validates every proposed candidate before spending a render pass', () => {
    const validate = vi.spyOn(validation, 'validateSpec').mockReturnValue({
      valid: false, errors: [{ path: 'axes', message: 'Candidate not supported.' }], warnings: [],
    });
    const paint = vi.fn(() => report([warning()]));
    const selected = runQualityLoop(bar, paint, true, vi.fn());
    expect(validate).toHaveBeenCalledTimes(1);
    expect(paint).toHaveBeenCalledTimes(1);
    expect(selected.quality.stopReason).toBe('candidate-invalid');
    expect(selected.quality.rejected[0].reason).toMatch(/Candidate not supported/);
  });

  it('reports a failed initial render and calls cleanup', () => {
    const cleanup = vi.fn();
    const selected = runQualityLoop(bar, () => { throw new Error('Cannot draw'); }, true, cleanup);
    expect(selected.quality).toMatchObject({ evaluated: false, renderPasses: 1, stopReason: 'render-failed' });
    expect(selected.report).toBeUndefined();
    expect(selected.renderError).toBe('Cannot draw');
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('restores after a throwing candidate within three attempts', () => {
    const initial = report([warning()]);
    const paint = vi.fn().mockReturnValueOnce(initial).mockImplementationOnce(() => {
      throw new Error('Candidate failed mid-draw');
    }).mockReturnValueOnce(initial);
    const cleanup = vi.fn();
    const selected = runQualityLoop(bar, paint, true, cleanup);
    expect(selected.quality.stopReason).toBe('candidate-failed');
    expect(selected.quality.renderPasses).toBe(3);
    expect(selected.report).toBe(initial);
    expect(selected.quality.iterations[1].error).toBe('Candidate failed mid-draw');
    expect(cleanup).not.toHaveBeenCalled();
  });

  it('does not claim a matching report if restoration also fails', () => {
    const paint = vi.fn().mockReturnValueOnce(report([warning()])).mockImplementation(() => {
      throw new Error('Target unavailable');
    });
    const cleanup = vi.fn();
    const selected = runQualityLoop(bar, paint, true, cleanup);
    expect(selected.quality.stopReason).toBe('restore-failed');
    expect(selected.quality.renderPasses).toBe(3);
    expect(selected.quality.selectedPass).toBeUndefined();
    expect(selected.report).toBeUndefined();
    expect(selected.renderError).toBe('Target unavailable');
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('treats all dashboard child fixes as one whole-visual candidate', () => {
    const dash: DashboardSpec = {
      type: 'dashboard', data: bar.data,
      views: [{ id: 'a', spec: bar }, { id: 'b', spec: { ...bar, palette: 'bright' } }],
    };
    const fixes = [
      warning([{ ...angle, path: '/views/0/spec/axes' }]),
      warning([{ op: 'add', path: '/views/1/spec/palette', value: 'colorblind' }]),
    ];
    const paint = vi.fn().mockReturnValueOnce(dashboardReport(fixes))
      .mockReturnValueOnce(dashboardReport());
    const selected = runQualityLoop(dash, paint, true, vi.fn());
    expect(paint).toHaveBeenCalledTimes(2);
    expect(selected.quality.applied).toHaveLength(1);
    expect(selected.quality.rejected).toHaveLength(1);
    expect(selected.spec).toMatchObject({
      views: [{ spec: { axes: { x: { labelAngle: 45 } } } }, { spec: { palette: 'bright' } }],
    });
    expect(dash.views[0].spec.axes).toBeUndefined();
    expect(selected.spec.data).toBe(dash.data);
    if (selected.spec.type !== 'dashboard') throw new Error('Expected a dashboard.');
    expect(selected.spec.views[0].spec.data).toBe(dash.views[0].spec.data);
    expect(selected.spec.views[1]).toBe(dash.views[1]);
  });

  it('does not hide child regressions behind improved aggregate diagnostics', () => {
    const dash: DashboardSpec = { type: 'dashboard', views: [{ id: 'a', spec: bar }] };
    const initial = dashboardReport([warning([{ ...angle, path: '/views/0/spec/axes' }])], [
      { id: 'a', index: 0, report: report([], { evidence: evidence() }) },
    ]);
    const worseEvidence = evidence();
    worseEvidence.marks.visible = 0;
    const next = dashboardReport([], [
      { id: 'a', index: 0, report: report([], { evidence: worseEvidence }) },
    ]);
    const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(next).mockReturnValueOnce(initial);
    const selected = runQualityLoop(dash, paint, true, vi.fn());
    expect(selected.quality.stopReason).toBe('candidate-regressed');
    expect(paint).toHaveBeenCalledTimes(3);
    expect(selected.spec).toBe(dash);
  });

  it('retains child uncertainty even when the aggregate omits that diagnostic', () => {
    const dash: DashboardSpec = { type: 'dashboard', views: [{ id: 'a', spec: bar }] };
    const child = report([warning([], {
      code: 'label-collision', details: { collisions: 40, exact: false },
    })]);
    const views = [{ id: 'a', index: 0, report: child }];
    const initial = dashboardReport([warning([{ ...angle, path: '/views/0/spec/axes' }])], views);
    const candidate = dashboardReport([], views);
    const paint = vi.fn().mockReturnValueOnce(initial).mockReturnValueOnce(candidate).mockReturnValueOnce(initial);
    const selected = runQualityLoop(dash, paint, true, vi.fn());
    expect(selected.quality.stopReason).toBe('no-progress');
    expect(selected.spec).toBe(dash);
    expect(paint).toHaveBeenCalledTimes(3);
  });
});
