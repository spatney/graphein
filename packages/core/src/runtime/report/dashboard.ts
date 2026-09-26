import type { Size } from '../../types';
import type { DashboardSpec } from '../../spec/dashboard';
import { EvidenceLedger } from '../../render/evidence';
import type { LabelRecord, SuppressedLabel } from '../../render/labelLedger';
import { SEVERITY_RANK } from './constants';
import { mergeRenderEvidence } from './evidence';
import { checkLabels, checkRecordedContrast, checkSuppressedLabels } from './text';
import type { DashboardRenderReport, RenderDiagnostic, RenderReport } from './types';
import { withAction } from './utils';

/** Scope child pointers/patches to their original view index, never display order. */
export function scopeViewDiagnostic(
  diagnostic: RenderDiagnostic, id: string, index: number, type: string,
): RenderDiagnostic {
  const prefix = `/views/${index}/spec`;
  const scope = (path: string): string => prefix + (path === '' ? '' : path);
  return {
    ...diagnostic,
    message: `View "${id}": ${diagnostic.message}`,
    viewId: id,
    path: scope(diagnostic.path ?? ''),
    details: { ...diagnostic.details, viewId: id, viewType: type },
    ...(diagnostic.fix ? { fix: diagnostic.fix.map((patch) => ({ ...patch, path: scope(patch.path) })) } : {}),
    ...(diagnostic.action ? { action: { ...diagnostic.action, paths: diagnostic.action.paths.map(scope) } } : {}),
  };
}

/** Browser and headless dashboard reports use identical aggregation and patch scoping. */
export function aggregateDashboardReports(input: {
  spec: DashboardSpec;
  size: Size;
  views: NonNullable<RenderReport['views']>;
  labels?: LabelRecord[];
  suppressedLabels?: SuppressedLabel[];
  chromeMeasured?: boolean;
  diagnostics?: RenderDiagnostic[];
}): DashboardRenderReport {
  const { spec, size, views } = input;
  const diagnostics = [...(input.diagnostics ?? [])];
  if (spec.views.length === 0) diagnostics.push({
    code: 'empty-dashboard', severity: 'warning', path: '/views',
    message: 'The dashboard has no views to render.',
  });
  for (const child of views) {
    diagnostics.push(...child.report.diagnostics.map((d) => scopeViewDiagnostic(d, child.id, child.index, child.report.type)));
  }
  const chromeLedger = new EvidenceLedger();
  chromeLedger.reset(size);
  chromeLedger.begin('literal');
  chromeLedger.data(0, 'literal');
  const chromeEvidence = chromeLedger.snapshot();
  const labels = input.labels ?? [];
  const omitted = input.suppressedLabels ?? [];
  const addChrome = (d: RenderDiagnostic): void => {
    const viewIndex = d.path?.match(/^\/views\/(\d+)(?:\/|$)/)?.[1];
    const viewId = viewIndex == null ? undefined : spec.views[Number(viewIndex)]?.id;
    diagnostics.push(withAction({
      ...d, ...(viewId ? { viewId } : {}), message: `Dashboard chrome: ${d.message}`,
      details: { ...d.details, scope: 'dashboard-chrome', ...(viewId ? { viewId } : {}) },
    }));
  };
  const completeTextScan = !labels.length || checkLabels(labels, size, addChrome);
  checkSuppressedLabels(omitted, addChrome);
  const checked = checkRecordedContrast(chromeEvidence, labels, addChrome);
  chromeEvidence.labels = { drawn: labels.length, suppressed: omitted.reduce((n, l) => n + l.count, 0),
    requiredSuppressed: omitted.reduce((n, l) => n + (l.required ? l.count : 0), 0), contrastChecked: checked };
  chromeEvidence.coverage.text = input.chromeMeasured === false || !completeTextScan ? 'partial' : 'complete';
  chromeEvidence.coverage.textContrast = labels.length === checked ? 'complete' : checked ? 'partial' : 'none';
  const evidence = mergeRenderEvidence([...views.flatMap((v) => v.report.evidence ? [v.report.evidence] : []), chromeEvidence], spec.data?.length ?? 0);
  if (views.some((v) => !v.report.evidence) || diagnostics.some((d) => d.code === 'view-render-error' || d.code === 'empty-view')) {
    evidence.coverage.marks = 'partial';
  }
  diagnostics.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  return {
    type: 'dashboard', size,
    markCount: views.reduce((n, v) => n + v.report.markCount, 0),
    seriesCount: views.length, colorCount: 1,
    ok: views.every((v) => v.report.ok) && !diagnostics.some((d) => d.severity !== 'info'),
    diagnostics, evidence, views,
    summary: `Dashboard of ${views.length} view${views.length === 1 ? '' : 's'}.`,
  };
}
