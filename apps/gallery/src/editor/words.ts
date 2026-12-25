/** Says in plain words what a render report holds. */
import type { AnyRenderReport, MarkKind, RenderDiagnostic } from 'graphein';
import { plural } from '../lib/plural';

const MARKS: Record<MarkKind, [string, string?]> = {
  point: ['point'],
  'line-run': ['line'],
  'area-region': ['area'],
  bar: ['bar'],
  box: ['box', 'boxes'],
  violin: ['violin'],
  slice: ['slice'],
  cell: ['cell'],
  region: ['region'],
  node: ['node'],
  link: ['flow'],
  stage: ['stage'],
  tile: ['tile'],
  comparison: ['pair'],
  value: ['value'],
  control: ['option'],
};

/** `16 bars`. What links two circles of a network is a link, and what flows through a sankey is a flow. */
export const markName = (kind: string, count: number, type?: string) => (type === 'network' && kind === 'link' ? plural(count, 'link') : plural(count, ...(MARKS[kind as MarkKind] ?? [kind])));

function whatIsDrawn(report: AnyRenderReport): string {
  if (report.type === 'dashboard') return plural(report.views?.length ?? 0, 'view');
  const kinds = Object.entries(report.evidence?.marks.byKind ?? {}).filter(([, count]) => count.visible > 0);
  if (kinds.length === 0) return 'Nothing';
  return kinds
    .sort(([, a], [, b]) => b.visible - a.visible)
    .slice(0, 2)
    .map(([kind, { visible }]) => markName(kind, visible, report.type))
    .join(' and ');
}

export const toCheck = (report: AnyRenderReport): RenderDiagnostic[] => report.diagnostics.filter(({ severity }) => severity !== 'info');

/** One line for under the chart: "16 bars drawn, nothing clipped" or "2 things to check". */
export function headline(report: AnyRenderReport): string {
  const issues = toCheck(report).length;
  if (issues > 0) return `${plural(issues, 'thing')} to check`;
  const shortened = report.diagnostics.find(({ code }) => code === 'text-clipped');
  const drawn = whatIsDrawn(report);
  return `${drawn} drawn, ${shortened ? `${plural(Number(shortened.details?.count) || 1, 'label')} shortened` : 'nothing clipped'}`;
}
