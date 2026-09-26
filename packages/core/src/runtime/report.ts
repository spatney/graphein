/**
 * Render report / introspection API.
 *
 * After a chart draws, `buildRenderReport` derives a machine-readable set of
 * diagnostics from the *resolved* model (scales, plot rect, ticks, legend,
 * theme colors) — no pixels are read back. This lets an agent verify a chart
 * "looks right" without vision: it can see the mark count, whether axis labels
 * collide, whether the legend was truncated, whether marks fall outside the
 * plot, and whether colors clear contrast thresholds.
 *
 * The builder is pure and dependency-free so it runs identically in the browser
 * and headless (the server-side critique loop consumes the same report).
 */

import type { ChartSpec } from '../spec/types';
import { applyPatch, type JsonPatchOp } from '../spec/jsonpatch';
import type { RenderReport } from './report/types';

export type {
  AnyRenderReport,
  DashboardRenderReport,
  RenderDiagnostic,
  RenderReport,
  ReportInput,
  ReportSeverity,
} from './report/types';
export type {
  RenderEvidence,
  EvidenceCoverage,
  MarkKind,
  DataRepresentation,
  LogicalMarkCount,
  PaintEvidence,
  MarkBoundary,
} from './report/types';
export { buildRenderReport } from './report/build';
export { aggregateDashboardReports, scopeViewDiagnostic } from './report/dashboard';
export { mergeRenderEvidence } from './report/evidence';

/** Apply safe render-report JSON Patch fixes to a clone of the spec. Pure: no rendering. */
export function repairReport(spec: ChartSpec, report: RenderReport): { spec: ChartSpec; applied: JsonPatchOp[] } {
  const applied = report.diagnostics.flatMap((d) => d.fix ?? []);
  if (applied.length === 0) return { spec, applied: [] };
  return { spec: applyPatch(spec, applied), applied };
}
