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

import type { Datum, RGBA, Rect, Size } from '../types';
import type { Annotation, ChartSpec, ChartType } from '../spec/types';
import { chartTypesWhere } from '../spec/chartDefinitions';
import { applyPatch, type JsonPatchOp } from '../spec/jsonpatch';
import type { ThemeTokens } from '../theme';
import { accessor, extentOf, toNumber } from '../util/data';
import { parseColor, contrastRatio } from '../color';
import { measureText, fontString } from '../render/text';
import { labelsOverlap, type LabelRecord, type SuppressedLabel } from '../render/labelLedger';
import { EvidenceLedger, finiteRect, type RenderEvidence } from '../render/evidence';
import { summarize } from '../analyze/summarize';
import { autoInsightAnnotations } from '../analyze/autoInsights';
import type { CartesianModel } from './cartesian';
import type { DashboardSpec } from '../spec/dashboard';

export type ReportSeverity = 'error' | 'warning' | 'info';
export type { RenderEvidence, EvidenceCoverage, MarkKind, DataRepresentation, LogicalMarkCount, PaintEvidence, MarkBoundary } from '../render/evidence';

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
}

/** Below this, a filled mark is effectively invisible against its background. */
const MARK_CONTRAST_MIN = 1.5;
/** WCAG AA text contrast minimum (axis/legend labels vs background). */
const TEXT_CONTRAST_MIN = 4.5;
/** Distinct series beyond this are hard to tell apart by color alone. */
const MAX_DISTINGUISHABLE_SERIES = 8;
const DEFAULT_POINT_MARKER_RADIUS = 3.5;
/** Categories beyond this on one axis stop being individually readable. */
const MAX_READABLE_CATEGORIES = 30;
/** A label that lost more than this share of its characters is no longer useful. */
const SEVERE_TRUNCATION = 0.5;

const SEVERITY_RANK: Record<ReportSeverity, number> = { error: 0, warning: 1, info: 2 };

/** Charts that show a single value (literal or aggregate) rather than a data series. */
const VALUE_CHART_TYPES = chartTypesWhere((definition) => definition.valueChart);
/** Charts that color marks through a continuous (sequential) ramp, not discrete series. */
const CONTINUOUS_COLOR_TYPES = chartTypesWhere((definition) => definition.continuousColor);

function rgba(input: string | undefined): RGBA | null {
  return input ? parseColor(input) : null;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Build the render report for a freshly-drawn chart. Pure: it reads the
 * resolved model + theme, never the canvas bitmap.
 */
export function buildRenderReport(input: ReportInput): RenderReport {
  const { type, spec, data, tokens, size, model } = input;
  const diagnostics: RenderDiagnostic[] = [];
  const add = (d: RenderDiagnostic): void => {
    diagnostics.push(withAction(d));
  };
  const unknown = new EvidenceLedger();
  unknown.reset(size, data.length, spec.background ?? tokens.color.background);
  const evidence = input.evidence ? { ...input.evidence, coverage: { ...input.evidence.coverage } } : unknown.snapshot();

  if (evidence.backingStore?.clamped) {
    const { requestedDpr, effectiveDpr, pixelWidth, pixelHeight } = evidence.backingStore;
    add({
      code: 'backing-store-clamped',
      severity: 'info',
      message: `Canvas backing store DPR was lowered from ${round(requestedDpr)} to ${round(effectiveDpr)} to keep the ${pixelWidth}×${pixelHeight}px raster within safe limits.`,
      details: { ...evidence.backingStore },
      hint: 'Reduce the chart dimensions or requested DPR if you require the exact raster scale.',
    });
  }

  // --- Mark / series / color facts ---
  const seriesColors = model ? model.series.map((s) => s.color) : [];
  const seriesCount = model ? Math.max(model.series.length, 1) : seriesCountOf(spec, data);
  const colorCount = model ? new Set(seriesColors).size || 1 : seriesCount;
  const markCount = model
    ? model.series.reduce((n, s) => n + s.rows.length, 0)
    : data.length;

  const plot = model?.plot;

  if (evidence.coverage.marks !== 'complete') {
    add({
      code: 'render-evidence-incomplete',
      severity: 'warning',
      message: 'The renderer did not provide complete logical-mark evidence; row counts cannot establish that this chart drew visible data.',
      details: { coverage: evidence.coverage.marks },
    });
  } else if (evidence.marks.visible === 0 && (data.length > 0 ||
    (VALUE_CHART_TYPES.has(type) && typeof (spec as { value?: unknown }).value === 'number'))) {
    add({
      code: 'no-visible-marks',
      severity: 'warning',
      message: 'No logical data marks have finite, visible bounds in the chart. Check usable values, the available space, and explicit scale domains.',
      path: '/data',
      details: { drawn: evidence.marks.drawn, visible: 0, inputRows: data.length, representation: evidence.data.representation },
      hint: 'Inspect missing/invalid encoded values and the chart dimensions; do not substitute zero for missing data.',
    });
  }
  if (evidence.geometry.nonFinite > 0) {
    add({
      code: 'invalid-mark-geometry',
      severity: 'error',
      message: `${evidence.geometry.nonFinite} logical marks reached drawing with non-finite or negative geometry.`,
      details: { count: evidence.geometry.nonFinite },
    });
  }
  if ((evidence.data.omittedRows ?? 0) > 0) {
    add({
      code: 'unrepresented-data',
      severity: 'warning',
      message: `${evidence.data.omittedRows} of ${evidence.data.inputRows} effective rows were not represented by this visual.`,
      path: '/data',
      details: { ...evidence.data },
      hint: 'Inspect missing values, unsupported values, joins, and duplicate positions; choose any data preparation explicitly.',
    });
  }
  if (type === 'scatter' && model?.markStats && model.markStats.drawn < model.markStats.original) {
    add({
      code: 'scatter-quantized',
      severity: 'info',
      message: `Dense scatter rendering was quantized from ${model.markStats.original} to ${model.markStats.drawn} drawn points to keep interaction smooth.`,
      details: { drawn: model.markStats.drawn, original: model.markStats.original },
    });
  }

  // --- Empty data / empty plot ---
  // A value chart (kpi/gauge/bullet) with a literal numeric `value` needs no
  // data array, so an empty `data` is expected — don't flag it.
  const hasLiteralValue =
    VALUE_CHART_TYPES.has(type) && Number.isFinite((spec as { value?: unknown }).value);
  if (data.length === 0 && !hasLiteralValue) {
    add({
      code: 'empty-data',
      severity: 'warning',
      message: 'No data rows to plot — the chart renders empty.',
    });
  }
  if (plot && (plot.width <= 1 || plot.height <= 1)) {
    add({
      code: 'empty-plot',
      severity: 'error',
      message: `Plot area collapsed to ${round(plot.width)}×${round(plot.height)}px — nothing can be drawn. Increase the chart size or reduce chrome (title/legend/axis labels).`,
    });
  } else if (markCount > 0 && model && model.series.every((s) => s.rows.length === 0)) {
    add({
      code: 'empty-plot',
      severity: 'warning',
      message: 'Every series resolved to zero rows after binding — check the encoding field names against the data columns.',
    });
  }

  // --- Cartesian-model diagnostics ---
  if (model) {
    checkDegenerateAxis(model, add);
    checkClippedMarks(model, spec, add);
    checkAnnotationOverflow(model, spec, tokens, add);
    // With a ledger we know which labels were actually drawn, so we can report
    // the real outcome (categories dropped) instead of estimating collisions
    // from the raw tick list — the renderer thins them before painting.
    if (input.labels) checkAxisLabelDensity(model, spec, input.labels, add);
    else checkAxisLabelOverlap(model, spec, tokens, add);
    checkLegendOverflow(model, spec, add);
    checkCategoryCount(model, add);
    checkTruncatedBaseline(model, spec, add);
  }

  // --- Text diagnostics (every chart type, cartesian or not) ---
  // These read the labels the chart actually drew rather than a model, so a
  // pie's callouts and a sankey's node names are checked exactly like tick labels.
  if (input.labels) {
    if (evidence.coverage.text !== 'partial') evidence.coverage.text = 'complete';
    if (input.labels.length && !checkLabels(input.labels, size, add)) evidence.coverage.text = 'partial';
  }
  const suppressed = input.suppressedLabels ?? [];
  checkSuppressedLabels(suppressed, add);
  const contrastChecked = checkRecordedContrast(evidence, input.labels ?? [], add);
  evidence.labels = {
    drawn: input.labels?.length ?? 0,
    suppressed: suppressed.reduce((n, l) => n + l.count, 0),
    requiredSuppressed: suppressed.reduce((n, l) => n + (l.required ? l.count : 0), 0),
    contrastChecked,
  };
  evidence.coverage.textContrast = !input.labels ? 'none' :
    contrastChecked === input.labels.length ? 'complete' : contrastChecked > 0 ? 'partial' : 'none';

  // --- Too many series to tell apart by color ---
  // Continuous-color charts (heatmap/choropleth/calendar) map values through a
  // sequential ramp, so a high distinct-value count is expected, not a problem.
  if (!CONTINUOUS_COLOR_TYPES.has(type) && colorCount > MAX_DISTINGUISHABLE_SERIES) {
    add({
      code: 'too-many-colors',
      severity: 'info',
      message: `${colorCount} series share one color scale — beyond ~${MAX_DISTINGUISHABLE_SERIES} the colors repeat or blur together. Consider faceting, filtering, or grouping the long tail.`,
      details: { colorCount, max: MAX_DISTINGUISHABLE_SERIES },
      ...(tooManyColorsRepair(spec)),
    });
  }

  diagnostics.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const ok = !diagnostics.some((d) => d.severity === 'error' || d.severity === 'warning');

  // Narrate the *rendered* (post-transform) data, not the raw spec data.
  const summary = summarize({ ...spec, data } as ChartSpec) || undefined;

  return { type, size, plot, markCount, seriesCount, colorCount, ok, diagnostics, summary, evidence };
}

function withAction(d: RenderDiagnostic): RenderDiagnostic {
  const paths = d.fix?.map((f) => f.path) ?? (d.path ? [d.path] : []);
  const semantic = d.code === 'marks-clipped' || d.code === 'truncated-baseline' ||
    d.code === 'unrepresented-data' || paths.some((p) => p.startsWith('/data') || p.includes('/scale/'));
  const changesExisting = d.fix?.some((patch) => patch.op !== 'add') === true;
  return {
    ...d,
    ...(d.path == null && paths.length ? { path: paths[0] } : {}),
    ...(d.action ? {} : { action: { kind: semantic ? 'semantic' : 'presentation',
      safety: semantic || changesExisting ? 'requires-review' : 'default-only', paths } as RenderDiagnostic['action'] }),
  };
}

function checkSuppressedLabels(labels: SuppressedLabel[], add: (d: RenderDiagnostic) => void): void {
  for (const l of labels) {
    add({
      code: 'labels-suppressed',
      severity: l.required ? 'warning' : 'info',
      message: `${l.count} ${l.required ? 'identifying' : 'optional'} ${l.role} label${l.count === 1 ? '' : 's'} not drawn (${l.reason})${l.example != null ? `, e.g. "${String(l.example).slice(0, 120)}"` : ''}.`,
      path: l.path,
      axis: l.axis,
      details: { count: l.count, role: l.role, reason: l.reason, required: l.required },
      hint: 'Provide more room or choose an explicit presentation alternative; hidden identifying text is not evidence of readability.',
    });
  }
}

function compositedContrast(color: string | undefined, background: string | undefined, opacity = 1): number | null {
  const fg = rgba(color);
  const bg = rgba(background);
  if (!fg || !bg || !Number.isFinite(opacity) || bg.a < 1) return null;
  const a = Math.max(0, Math.min(1, fg.a * opacity));
  return contrastRatio({ r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a), a: 1 }, bg);
}

function checkRecordedContrast(evidence: RenderEvidence, labels: LabelRecord[], add: (d: RenderDiagnostic) => void): number {
  const boundedPale: Array<{ color: string; ratio: number; boundaryRatio: number; count: number }> = [];
  const lowMarks = evidence.colors.samples.flatMap((paint) => {
    if (paint.intentionalDim) return [];
    const ratio = compositedContrast(paint.color, paint.background, paint.opacity);
    const boundary = paint.boundary;
    const boundaryRatio = boundary && Number.isFinite(boundary.width) && boundary.width > 0
      ? compositedContrast(boundary.color, paint.background, boundary.opacity * Math.min(1, boundary.width))
      : null;
    if (ratio != null && ratio < MARK_CONTRAST_MIN && boundaryRatio != null && boundaryRatio >= MARK_CONTRAST_MIN) {
      boundedPale.push({ color: paint.color, ratio: round(ratio), boundaryRatio: round(boundaryRatio), count: paint.count });
      return [];
    }
    return ratio != null && ratio < MARK_CONTRAST_MIN ? [{ ...paint, ratio: round(ratio) }] : [];
  });
  if (boundedPale.length) add({
    code: 'low-contrast-fill', severity: 'info',
    message: 'Some pale fills rely on a recorded contrasting perimeter for mark identification; interior contrast is intentionally not claimed.',
    details: { count: boundedPale.reduce((n, p) => n + p.count, 0), paintStyles: boundedPale.length,
      min: MARK_CONTRAST_MIN, samples: boundedPale.slice(0, 5) },
  });
  if (lowMarks.length) add({
    code: 'low-contrast-mark', severity: 'warning',
    message: `${lowMarks.length} recorded mark paint${lowMarks.length === 1 ? ' has' : 's have'} less than ${MARK_CONTRAST_MIN}:1 contrast against their known backgrounds.`,
    details: { count: lowMarks.reduce((count, paint) => count + paint.count, 0), paintStyles: lowMarks.length,
      min: MARK_CONTRAST_MIN, samples: lowMarks.slice(0, 5), coverage: evidence.coverage.colors },
    hint: 'Inspect actual fill opacity and background; choose any palette change explicitly.',
    action: { kind: 'presentation', safety: 'requires-review', paths: ['/palette', '/background'] },
  });
  let checked = 0;
  let low = 0;
  let worst: { color?: string; background?: string; ratio: number; role: string } | undefined;
  for (const label of labels) {
    const ratio = compositedContrast(label.color, label.background, label.opacity);
    if (ratio == null) continue;
    checked++;
    if (ratio < TEXT_CONTRAST_MIN) {
      low++;
      if (!worst || ratio < worst.ratio) worst = { color: label.color, background: label.background, ratio: round(ratio), role: label.role };
    }
  }
  if (low) add({
    code: 'low-contrast-text', severity: 'warning',
    message: `${low} recorded label${low === 1 ? ' has' : 's have'} less than ${TEXT_CONTRAST_MIN}:1 contrast against their known backgrounds.`,
    details: { count: low, checked, total: labels.length, min: TEXT_CONTRAST_MIN, example: worst },
    action: { kind: 'presentation', safety: 'requires-review', paths: ['/theme', '/background'] },
  });
  return checked;
}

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

/** Add counters, but do not conflate repeated row participation across views with unique source rows. */
export function mergeRenderEvidence(items: readonly RenderEvidence[], inputRows = 0): RenderEvidence {
  const ledger = new EvidenceLedger();
  ledger.reset({ width: 0, height: 0 }, inputRows);
  const result = ledger.snapshot();
  result.data.representation = 'derived';
  const areas = ['marks', 'geometry', 'colors', 'text', 'textContrast'] as const;
  for (const area of areas) result.coverage[area] = items.length && items.every((e) => e.coverage[area] === 'complete') ?
    'complete' : items.some((e) => e.coverage[area] !== 'none') ? 'partial' : 'none';
  const samples = new Map<string, typeof result.colors.samples[number]>();
  for (const item of items) {
    result.marks.drawn += item.marks.drawn;
    result.marks.visible += item.marks.visible;
    result.marks.segments += item.marks.segments;
    for (const [kind, count] of Object.entries(item.marks.byKind)) {
      const key = kind as keyof typeof result.marks.byKind;
      const combined = result.marks.byKind[key] ?? (result.marks.byKind[key] = { drawn: 0, visible: 0 });
      combined.drawn += count.drawn;
      combined.visible += count.visible;
    }
    result.geometry.nonFinite += item.geometry.nonFinite;
    result.geometry.clipped += item.geometry.clipped;
    result.colors.truncated ||= item.colors.truncated;
    for (const sample of item.colors.samples) {
      const key = `${sample.color}|${sample.opacity}|${sample.background ?? ''}|${sample.intentionalDim ?? false}|${sample.boundary?.color ?? ''}|${sample.boundary?.opacity ?? ''}|${sample.boundary?.width ?? ''}`;
      const existing = samples.get(key);
      if (existing) existing.count += sample.count;
      else if (samples.size < 64) samples.set(key, { ...sample });
      else { result.colors.truncated = true; result.coverage.colors = 'partial'; }
    }
    if (item.labels) {
      result.labels ??= { drawn: 0, suppressed: 0, requiredSuppressed: 0, contrastChecked: 0 };
      result.labels.drawn += item.labels.drawn;
      result.labels.suppressed += item.labels.suppressed;
      result.labels.requiredSuppressed += item.labels.requiredSuppressed;
      result.labels.contrastChecked += item.labels.contrastChecked;
    }
  }
  result.colors.samples = [...samples.values()];
  return result;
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

/** Apply safe render-report JSON Patch fixes to a clone of the spec. Pure: no rendering. */
export function repairReport(spec: ChartSpec, report: RenderReport): { spec: ChartSpec; applied: JsonPatchOp[] } {
  const applied = report.diagnostics.flatMap((d) => d.fix ?? []);
  if (applied.length === 0) return { spec, applied: [] };
  return { spec: applyPatch(spec, applied), applied };
}

/** Distinct series count for non-cartesian charts, from the series/color field. */
function seriesCountOf(spec: ChartSpec, data: Datum[]): number {
  const enc = (spec as { encoding?: Record<string, { field?: string } | undefined> }).encoding;
  const field = enc?.series?.field ?? enc?.color?.field;
  if (!field || data.length === 0) return 1;
  const read = accessor(field);
  const seen = new Set<string>();
  for (const d of data) seen.add(String(read(d)));
  return Math.max(seen.size, 1);
}

/** A y domain that spans (almost) nothing collapses every mark onto one line. */
function checkDegenerateAxis(model: CartesianModel, add: (d: RenderDiagnostic) => void): void {
  const dom = model.y.scale.domain;
  const [lo, hi] = [dom[0], dom[dom.length - 1]];
  if (Number.isFinite(lo) && Number.isFinite(hi) && lo === hi) {
    add({
      code: 'degenerate-axis',
      severity: 'warning',
      axis: 'y',
      message: `The y values are all equal (${lo}); every mark lands on a single flat line. A bar/area baseline or a constant series is usually the cause.`,
      details: { value: lo },
    });
  }
  if (model.yTicks.length < 2 && model.series.some((s) => s.rows.length > 0)) {
    add({
      code: 'degenerate-axis',
      severity: 'info',
      axis: 'y',
      message: 'The y-axis resolved to fewer than two ticks — the scale may be too narrow to read.',
      details: { ticks: model.yTicks.length },
    });
  }
}

/** Data whose y-extent falls outside the y scale's range is clipped at the plot edge. */
function checkClippedMarks(model: CartesianModel, spec: ChartSpec, add: (d: RenderDiagnostic) => void): void {
  const field = model.y.field;
  if (!field) return;
  const read = accessor(field);
  const values: number[] = [];
  for (const s of model.series) {
    for (const row of s.rows) {
      const v = toNumber(read(row));
      if (Number.isFinite(v)) values.push(v);
    }
  }
  if (values.length === 0) return;
  const ex = extentOf(values);
  if (!ex) return;
  const [lo, hi] = ex;
  const top = model.plot.y;
  const bottom = model.plot.y + model.plot.height;
  const pHi = model.y.pixel(hi); // largest value → topmost pixel
  const pLo = model.y.pixel(lo); // smallest value → bottommost pixel
  const EPS = 0.75;
  const clipped =
    model.orientation === 'horizontal'
      ? pLo < model.plot.x - EPS || pHi > model.plot.x + model.plot.width + EPS
      : pHi < top - EPS || pLo > bottom + EPS;
  if (clipped) {
    add({
      code: 'marks-clipped',
      severity: 'warning',
      axis: 'y',
      message: `Some data falls outside the y-axis range [${round(Math.min(lo, hi))}, ${round(Math.max(lo, hi))}] and is clipped at the plot edge — widen the y domain or drop the manual scale.`,
      details: { dataMin: round(lo), dataMax: round(hi) },
      ...(manualYDomainFix(spec) ?? {
        hint: 'Drop the manual y scale domain or set a y scale domain/zero option that includes every data value.',
      }),
    });
  }
}

/** Point annotation halos/labels that still exceed the plot after automatic scale insets. */
function checkAnnotationOverflow(
  model: CartesianModel,
  spec: ChartSpec,
  tokens: ThemeTokens,
  add: (d: RenderDiagnostic) => void,
): void {
  if (model.orientation === 'horizontal') return;
  const explicit = (spec as { annotations?: Annotation[] }).annotations;
  const points: Annotation[] = Array.isArray(explicit) ? explicit.filter((a) => a.type === 'point') : [];
  for (const a of autoInsightAnnotations(spec)) points.push(a);
  if (points.length === 0) return;

  const { plot } = model;
  const fontSize = tokens.font.size.small;
  const font = fontString(fontSize, tokens.font.family, tokens.font.weight.medium);
  const EPS = 0.75;
  const sides = new Set<string>();
  const artifacts = new Set<string>();
  let clippedAnnotations = 0;
  let clippedArtifacts = 0;

  for (const ann of points) {
    const cat = model.x.pixel(ann.x);
    const val = model.y.pixel(ann.y);
    if (cat == null || val == null || !Number.isFinite(cat) || !Number.isFinite(val)) continue;
    const { x: px, y: py } = model.project(cat, val);
    const r = ann.markerRadius ?? DEFAULT_POINT_MARKER_RADIUS;
    const halo = r + 1.6;
    const markerSides = overflowSides(px - halo, py - halo, px + halo, py + halo, plot, EPS);
    let annClipped = false;
    if (markerSides.length) {
      clippedArtifacts++;
      annClipped = true;
      artifacts.add('marker');
      markerSides.forEach((s) => sides.add(s));
    }

    if (!ann.label) continue;
    const gap = r + 4;
    const width = measureText(ann.label, font).width + 6;
    const aboveTop = py - gap - fontSize;
    const top = aboveTop < plot.y ? py + gap : aboveTop;
    const labelSides = overflowSides(px - width / 2, top, px + width / 2, top + fontSize, plot, EPS);
    if (labelSides.length) {
      clippedArtifacts++;
      annClipped = true;
      artifacts.add('label');
      labelSides.forEach((s) => sides.add(s));
    }
    if (annClipped) clippedAnnotations++;
  }

  if (clippedAnnotations > 0) {
    const artifactList = [...artifacts].join(' and ');
    const sideList = [...sides].join(', ');
    add({
      code: 'annotation-clipped',
      severity: 'warning',
      message: `${clippedAnnotations} point annotation ${artifactList} overflow${clippedAnnotations === 1 ? 's' : ''} the plot (${sideList}); the chart is too small to fit its annotation labels.`,
      details: { clipped: clippedAnnotations, clippedArtifacts, artifacts: [...artifacts], sides: [...sides] },
      hint: 'Enlarge the chart, shorten annotation labels, or remove labels/insights that cannot fit.',
    });
  }
}

function overflowSides(
  left: number,
  top: number,
  right: number,
  bottom: number,
  plot: Rect,
  eps: number,
): string[] {
  const sides: string[] = [];
  if (left < plot.x - eps) sides.push('left');
  if (right > plot.x + plot.width + eps) sides.push('right');
  if (top < plot.y - eps) sides.push('top');
  if (bottom > plot.y + plot.height + eps) sides.push('bottom');
  return sides;
}

/**
 * How many category labels actually reached the canvas.
 *
 * The renderer thins colliding tick labels before painting, so the drawn set
 * never overlaps — but on a categorical axis a dropped label means a category
 * the reader simply cannot identify. Report that directly rather than inferring
 * collisions from the untinned tick list.
 *
 * Only band (categorical) scales are checked: thinning a time or linear axis is
 * normal and expected, not a defect.
 */
function checkAxisLabelDensity(
  model: CartesianModel,
  spec: ChartSpec,
  labels: LabelRecord[],
  add: (d: RenderDiagnostic) => void,
): void {
  if (!axisLabelsEnabled(spec, 'x')) return;
  if (model.x.kind !== 'band') return;
  const total = model.xTicks.length;
  if (total < 2) return;
  const drawn = labels.filter((l) => l.role === 'axis-label' && l.axis === 'x').length;
  if (drawn >= total) return;
  add({
    code: 'axis-label-overlap',
    severity: 'warning',
    axis: 'x',
    message: `Only ${drawn} of ${total} category labels fit on the x-axis; the rest were dropped so the remaining ones stay readable. Widen the chart, reduce categories, or aggregate the long tail.`,
    details: { drawn, total },
    ...(xLabelAngleFix(spec) ?? {
      hint: 'Rotate x-axis labels, facet the chart, widen it, or aggregate the long tail.',
    }),
  });
}

/** Adjacent x category labels that don't fit their slot collide / overlap. */
function checkAxisLabelOverlap(
  model: CartesianModel,
  spec: ChartSpec,
  tokens: ThemeTokens,
  add: (d: RenderDiagnostic) => void,
): void {
  if (!axisLabelsEnabled(spec, 'x')) return;
  const ticks = model.xTicks;
  if (ticks.length < 2) return;
  const horizontal = model.orientation === 'horizontal';
  // Rotated x labels lean diagonally and don't collide — every category shows.
  if (!horizontal && model.frame.xLabelAngle > 0) return;
  const font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  const GAP = 4; // minimum breathing room between labels
  let collisions = 0;
  for (let i = 1; i < ticks.length; i++) {
    const prev = ticks[i - 1];
    const cur = ticks[i];
    const spacing = Math.abs(cur.pos - prev.pos);
    const half = horizontal
      ? tokens.font.size.small
      : (measureText(prev.label, font).width + measureText(cur.label, font).width) / 2;
    if (half + GAP > spacing) collisions++;
  }
  if (collisions > 0) {
    add({
      code: 'axis-label-overlap',
      severity: 'warning',
      axis: 'x',
      message: `${collisions} adjacent x-axis label${collisions === 1 ? '' : 's'} overlap — there isn't room to show all ${ticks.length} categories. Reduce categories, widen the chart, or aggregate the long tail.`,
      details: { collisions, ticks: ticks.length },
      ...(xLabelAngleFix(spec) ?? {
        hint: 'Rotate x-axis labels, facet the chart, widen it, or aggregate the long tail.',
      }),
    });
  }
}

/** A vertical legend truncated to fit its gutter hides some series. */
function checkLegendOverflow(model: CartesianModel, spec: ChartSpec, add: (d: RenderDiagnostic) => void): void {
  if (spec.legend === false || (typeof spec.legend === 'object' && spec.legend.show === false)) return;
  const shown = model.frame.legendItems?.length;
  if (shown === undefined) return;
  const total = model.series.length;
  if (shown < total) {
    add({
      code: 'legend-overflow',
      severity: 'warning',
      message: `The legend shows only ${shown} of ${total} series — the rest were clipped to fit. Move the legend to the top/bottom or give the chart more height.`,
      details: { shown, total },
      ...(legendPositionFix(spec) ?? {
        hint: 'Move the legend to top/bottom, increase chart height, filter series, or facet the chart.',
      }),
    });
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

function axisLabelsEnabled(spec: ChartSpec, axis: 'x' | 'y'): boolean {
  const config = (spec as { axes?: { x?: { show?: boolean; labels?: boolean }; y?: { show?: boolean; labels?: boolean } } }).axes?.[axis];
  return config?.show !== false && config?.labels !== false;
}

/** Boxes must overlap by more than this many px to count as colliding. */
const LABEL_OVERLAP_TOLERANCE = 2;
const COLLISION_CELL = 64;
const MAX_CELLS_PER_LABEL = 256;
const MAX_COLLISION_CHECKS = 250_000;

/** Spatial bins bound ordinary scans; pathological all-overlapping inputs yield a lower bound. */
function labelCollisions(labels: LabelRecord[]): {
  collisions: number; exact: boolean; examples: Array<[string, string]>; checks: number;
} {
  const bins = new Map<string, number[]>();
  const large: number[] = [];
  const previous: number[] = [];
  const visited = new Int32Array(labels.length);
  const examples: Array<[string, string]> = [];
  let collisions = 0;
  let checks = 0;
  for (let i = 0; i < labels.length; i++) {
    const a = labels[i];
    if (!finiteRect(a.box) || !Number.isFinite(a.box.x + a.box.width) ||
      !Number.isFinite(a.box.y + a.box.height) || a.box.width <= 0 || a.box.height <= 0) continue;
    const x0 = Math.floor(a.box.x / COLLISION_CELL);
    const y0 = Math.floor(a.box.y / COLLISION_CELL);
    const x1 = Math.floor((a.box.x + a.box.width) / COLLISION_CELL);
    const y1 = Math.floor((a.box.y + a.box.height) / COLLISION_CELL);
    const isLarge = (x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS_PER_LABEL ||
      !Number.isSafeInteger(x0) || !Number.isSafeInteger(y0) || !Number.isSafeInteger(x1) || !Number.isSafeInteger(y1);
    const compare = (j: number): boolean => {
      if (visited[j] === i + 1) return true;
      visited[j] = i + 1;
      if (checks >= MAX_COLLISION_CHECKS) return false;
      checks++;
      if (labelsOverlap(a, labels[j], LABEL_OVERLAP_TOLERANCE)) {
        collisions++;
        if (examples.length < 3) examples.push([labels[j].text.slice(0, 120), a.text.slice(0, 120)]);
      }
      return true;
    };
    if (isLarge) {
      for (const j of previous) if (!compare(j)) return { collisions, exact: false, examples, checks };
      large.push(i);
    } else {
      for (const j of large) if (!compare(j)) return { collisions, exact: false, examples, checks };
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const key = `${x},${y}`;
          const indices = bins.get(key);
          if (indices) {
            for (const j of indices) if (!compare(j)) return { collisions, exact: false, examples, checks };
            indices.push(i);
          } else bins.set(key, [i]);
        }
      }
    }
    previous.push(i);
  }
  return { collisions, exact: true, examples, checks };
}

/**
 * Text diagnostics derived from the label ledger.
 *
 * Every renderer funnels its text through the same two helpers, so these apply
 * to every chart type: a treemap tile label, a pie callout and a bar chart's
 * tick label are all checked identically, with no `CartesianModel` required.
 */
function checkLabels(labels: LabelRecord[], size: Size, add: (d: RenderDiagnostic) => void): boolean {
  const invalid = labels.filter((l) => !finiteRect(l.box) || !Number.isFinite(l.box.x + l.box.width) ||
    !Number.isFinite(l.box.y + l.box.height));
  if (invalid.length) add({
    code: 'invalid-label-geometry', severity: 'error',
    message: `${invalid.length} labels have non-finite or negative bounding geometry.`,
    details: { count: invalid.length },
  });
  const truncated = labels.filter((l) => l.truncated);
  if (truncated.length > 0) {
    // Mild ellipsis is a healthy outcome — it is how the layout stays intact.
    // Losing most of a label is not: flag that as an actual defect.
    const severe = truncated.filter(
      (l) => l.text.length / Math.max(1, l.fullText.length) < SEVERE_TRUNCATION,
    );
    const worst = severe[0] ?? truncated[0];
    add({
      code: 'text-clipped',
      severity: severe.length > 0 ? 'warning' : 'info',
      message:
        `${truncated.length} label${truncated.length === 1 ? ' was' : 's were'} shortened to fit ` +
        `(e.g. "${worst.fullText.slice(0, 120)}" → "${worst.text.slice(0, 120)}")` +
        (severe.length > 0
          ? `; ${severe.length} lost more than half their text and no longer read clearly.`
          : '.'),
      details: {
        count: truncated.length,
        severe: severe.length,
        roles: [...new Set(truncated.map((l) => l.role))],
        example: { role: worst.role, full: worst.fullText.slice(0, 120), drawn: worst.text.slice(0, 120) },
      },
      path: worst.path,
      hint: 'Widen the chart, shorten the label values, or move the legend to the top/bottom.',
    });
  }

  const occluded = labels.filter((l) => {
    // The recorded box is a CSS line box, which carries non-ink leading around
    // the glyphs. Allow that much overshoot so a correctly-placed label isn't
    // reported as cut off, while genuinely clipped text still is.
    const slack = Math.max(1, l.size * 0.25);
    const clip = l.clip ?? { x: 0, y: 0, ...size };
    return (
      l.box.x < clip.x - slack ||
      l.box.y < clip.y - slack ||
      l.box.x + l.box.width > clip.x + clip.width + slack ||
      l.box.y + l.box.height > clip.y + clip.height + slack
    );
  });
  if (occluded.length > 0) {
    add({
      code: 'text-occluded',
      severity: 'warning',
      message: `${occluded.length} label${occluded.length === 1 ? ' extends' : 's extend'} past the visible boundary and ${occluded.length === 1 ? 'is' : 'are'} cut off (e.g. the ${occluded[0].role} "${occluded[0].fullText.slice(0, 120)}").`,
      details: { count: occluded.length, roles: [...new Set(occluded.map((l) => l.role))] },
      path: occluded[0].path,
      hint: 'Increase the chart size, or reduce the chrome competing for space.',
    });
  }

  const overlap = labelCollisions(labels);
  if (overlap.collisions > 0) {
    add({
      code: 'label-collision',
      severity: 'warning',
      message: `${overlap.exact ? '' : 'At least '}${overlap.collisions} pair${overlap.collisions === 1 ? '' : 's'} of labels overlap and are hard to read.`,
      details: { ...overlap, example: overlap.examples[0] },
      hint: 'Give the chart more room or use fewer optional data labels; preserve required category identification.',
    });
  } else if (!overlap.exact) {
    add({
      code: 'label-collision-coverage',
      severity: 'warning',
      message: 'The bounded spatial label scan exhausted its comparison budget; absence of a detected collision does not establish readability.',
      details: { checks: overlap.checks, exact: false },
    });
  }
  return overlap.exact;
}

/** More category bands than can be told apart, independent of how they're colored. */
function checkCategoryCount(model: CartesianModel, add: (d: RenderDiagnostic) => void): void {
  if (model.x.kind !== 'band') return;
  const categories = model.xTicks.length;
  if (categories <= MAX_READABLE_CATEGORIES) return;
  add({
    code: 'too-many-categories',
    severity: 'info',
    axis: 'x',
    message: `${categories} categories share one axis — beyond ~${MAX_READABLE_CATEGORIES} the bands get too thin to compare individually.`,
    details: { categories, max: MAX_READABLE_CATEGORIES },
    hint: 'Aggregate the long tail into an "Other" bucket, filter to a top-N, or use a treemap.',
  });
}

/**
 * A bar chart whose value axis is explicitly cut above zero exaggerates the
 * differences between bars, because bar length no longer encodes magnitude.
 */
function checkTruncatedBaseline(
  model: CartesianModel,
  spec: ChartSpec,
  add: (d: RenderDiagnostic) => void,
): void {
  if (spec.type !== 'bar') return;
  const enc = (spec as unknown as { encoding?: unknown }).encoding;
  const y = isRecord(enc) ? enc.y : undefined;
  const scale = isRecord(y) ? y.scale : undefined;
  const domain = isRecord(scale) ? scale.domain : undefined;
  if (!Array.isArray(domain) || typeof domain[0] !== 'number' || domain[0] <= 0) return;
  add({
    code: 'truncated-baseline',
    severity: 'warning',
    axis: 'y',
    message: `The bar value axis starts at ${domain[0]} rather than 0, so bar lengths no longer encode magnitude and small differences look large.`,
    details: { start: domain[0] },
    fix: [{ op: 'remove', path: '/encoding/y/scale/domain' }],
  });
}

function xLabelAngleFix(spec: ChartSpec): Pick<RenderDiagnostic, 'fix'> | undefined {
  const axes = (spec as { axes?: unknown }).axes;
  if (axes === undefined) return { fix: [{ op: 'add', path: '/axes', value: { x: { labelAngle: 45 } } }] };
  if (!isRecord(axes)) return undefined;
  const x = axes.x;
  if (x === undefined) return { fix: [{ op: 'add', path: '/axes/x', value: { labelAngle: 45 } }] };
  if (!isRecord(x)) return undefined;
  const op = Object.prototype.hasOwnProperty.call(x, 'labelAngle') ? 'replace' : 'add';
  return { fix: [{ op, path: '/axes/x/labelAngle', value: 45 }] };
}

function legendPositionFix(spec: ChartSpec): Pick<RenderDiagnostic, 'fix'> | undefined {
  const legend = (spec as { legend?: unknown }).legend;
  if (legend === false) return undefined;
  if (legend === undefined || legend === true) {
    return { fix: [{ op: legend === undefined ? 'add' : 'replace', path: '/legend', value: { position: 'bottom' } }] };
  }
  if (!isRecord(legend)) return undefined;
  const current = legend.position;
  if (current === 'bottom' || current === 'top') return undefined;
  const op = Object.prototype.hasOwnProperty.call(legend, 'position') ? 'replace' : 'add';
  return { fix: [{ op, path: '/legend/position', value: 'bottom' }] };
}

function tooManyColorsRepair(spec: ChartSpec): Pick<RenderDiagnostic, 'fix' | 'hint'> {
  const palette = (spec as { palette?: unknown }).palette;
  const hint = 'Switch to the colorblind palette, facet the chart, filter series, or group the long tail.';
  if (Array.isArray(palette) || palette === 'colorblind') return { hint };
  return { fix: [{ op: palette === undefined ? 'add' : 'replace', path: '/palette', value: 'colorblind' }], hint };
}

function manualYDomainFix(spec: ChartSpec): Pick<RenderDiagnostic, 'fix'> | undefined {
  const enc = (spec as { encoding?: unknown }).encoding;
  if (!isRecord(enc)) return undefined;
  const y = enc.y;
  if (!isRecord(y)) return undefined;
  const scale = y.scale;
  if (!isRecord(scale) || !Object.prototype.hasOwnProperty.call(scale, 'domain')) return undefined;
  return { fix: [{ op: 'remove', path: '/encoding/y/scale/domain' }] };
}
