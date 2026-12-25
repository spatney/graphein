import type { Datum, Rect, Size } from '../../types';
import type { ChartSpec, ChartType } from '../../spec/types';
import type { JsonPatchOp } from '../../spec/jsonpatch';
import type { ThemeTokens } from '../../theme';
import type { LabelRecord, SuppressedLabel } from '../../render/labelLedger';
import type { RenderEvidence } from '../../render/evidence';
import type { CartesianModel } from '../cartesian';

export type ReportSeverity = 'error' | 'warning' | 'info';
export type { RenderEvidence, EvidenceCoverage, MarkKind, DataRepresentation, LogicalMarkCount, PaintEvidence, MarkBoundary } from '../../render/evidence';

/** One machine-readable finding about the rendered chart. */
export interface RenderDiagnostic {
  /** Stable identifier an agent can match/suppress on (e.g. `axis-label-overlap`). */
  code: string;
  severity: ReportSeverity;
  /** Human- and agent-readable explanation. */
  message: string;
  /** The axis a layout diagnostic refers to, when applicable. */
  axis?: 'x' | 'y';
  /** Structured extras (counts, ratios) for programmatic consumers. */
  details?: Record<string, unknown>;
  /** Safe JSON Patch operations an agent may apply to address this finding. */
  fix?: JsonPatchOp[];
  /** One-line advisory when there is no unambiguous safe patch. */
  hint?: string;
  /** JSON Pointer into the effective spec (dashboard findings are view-scoped). */
  path?: string;
  viewId?: string;
  /** Eligibility guidance only; fixes are never automatically applied by reporting. */
  action?: {
    kind: 'presentation' | 'semantic';
    safety: 'default-only' | 'requires-review';
    paths: string[];
  };
}

/** A post-render, vision-free description of what was drawn. */
export interface RenderReport {
  type: ChartType;
  /** Surface size in CSS pixels. */
  size: Size;
  /** Plot rectangle (cartesian-derived reports only). */
  plot?: Rect;
  /** Legacy bound-row count (or effective data.length); NOT evidence of drawing. */
  markCount: number;
  /** Number of distinct series. */
  seriesCount: number;
  /** Number of distinct colors used for series. */
  colorCount: number;
  /** True when no `error` or `warning` diagnostics were raised. */
  ok: boolean;
  /** All findings, ordered most-severe first. */
  diagnostics: RenderDiagnostic[];
  /**
   * Deterministic plain-English summary of what the data shows (alt-text without
   * an LLM). Absent for chart types that carry no summarizable trend.
   */
  summary?: string;
  /** Observed logical marks and explicit diagnostic coverage, when available. */
  evidence?: RenderEvidence;
  /** Child reports retain their own sizes, evidence and local diagnostic paths. */
  views?: Array<{ id: string; index: number; report: RenderReport }>;
}

/** A dashboard has the same facts as a chart report, with its own discriminant. */
export interface DashboardRenderReport extends Omit<RenderReport, 'type' | 'views'> {
  type: 'dashboard';
  views: NonNullable<RenderReport['views']>;
}

/** Common report type for APIs that accept either a chart or a dashboard. */
export type AnyRenderReport = RenderReport | DashboardRenderReport;

/** Inputs for {@link buildRenderReport}. */
export interface ReportInput {
  type: ChartType;
  spec: ChartSpec;
  /** Effective (post-transform, post-filter) data that was rendered. */
  data: Datum[];
  tokens: ThemeTokens;
  size: Size;
  /** The resolved cartesian model, when the chart type is cartesian. */
  model?: CartesianModel;
  /**
   * Every label the chart drew, from the surface's label ledger. Supplying it
   * enables the text diagnostics (clipping, collision, occlusion) for *any*
   * chart type, including the non-cartesian ones that have no model.
   */
  labels?: LabelRecord[];
  suppressedLabels?: SuppressedLabel[];
  evidence?: RenderEvidence;
  /** The plain-English summary of `data`, when the caller already derived it (`''` for none). */
  summary?: string;
}
