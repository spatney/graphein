import { distinctColorCount } from '../../color';
import { EvidenceLedger, type RenderEvidence } from '../../render/evidence';
import { summarizeRows } from '../../analyze/summarize';
import {
  CONTINUOUS_COLOR_TYPES,
  MAX_DISTINGUISHABLE_SERIES,
  SEVERITY_RANK,
  VALUE_CHART_TYPES,
} from './constants';
import {
  checkAnnotationOverflow,
  checkAxisLabelDensity,
  checkAxisLabelOverlap,
  checkCategoryCount,
  checkClippedMarks,
  checkDegenerateAxis,
  checkLegendOverflow,
  checkTruncatedBaseline,
  seriesCountOf,
  tooManyColorsRepair,
} from './cartesian';
import { checkLabels, checkRecordedContrast, checkSuppressedLabels } from './text';
import { resolvePalette } from '../categories';
import type { RenderDiagnostic, RenderReport, ReportInput } from './types';
import { rgba, round, withAction } from './utils';

interface MarkFacts {
  seriesCount: number;
  colorCount: number;
  markCount: number;
}

const addDiagnostic = (diagnostics: RenderDiagnostic[]) => (d: RenderDiagnostic): void => {
  diagnostics.push(withAction(d));
};

/** Clone caller-supplied evidence before mutating coverage fields for reporting. */
function snapshotEvidence(input: ReportInput): RenderEvidence {
  if (input.evidence) return { ...input.evidence, coverage: { ...input.evidence.coverage } };
  const unknown = new EvidenceLedger();
  unknown.reset(input.size, input.data.length, input.spec.background ?? input.tokens.color.background);
  return unknown.snapshot();
}

/** Derive legacy row/series/color counts without treating them as proof of drawing. */
function collectMarkFacts(input: ReportInput): MarkFacts {
  const { type, spec, data, model } = input;
  if (model) {
    return {
      seriesCount: Math.max(model.series.length, 1),
      colorCount: new Set(model.series.map((s) => s.color)).size || 1,
      markCount: model.series.reduce((n, s) => n + s.rows.length, 0),
    };
  }
  const seriesCount = seriesCountOf(spec, data);
  if (CONTINUOUS_COLOR_TYPES.has(type)) return { seriesCount, colorCount: seriesCount, markCount: data.length };
  const palette = resolvePalette(spec.palette, input.tokens).map(rgba).filter((color) => color !== null);
  return { seriesCount, colorCount: palette.length ? distinctColorCount(palette, seriesCount) : seriesCount, markCount: data.length };
}

/** Report when high-DPI backing storage was lowered to fit safe raster bounds. */
function checkBackingStore(evidence: RenderEvidence, add: (d: RenderDiagnostic) => void): void {
  if (!evidence.backingStore?.clamped) return;
  const { requestedDpr, effectiveDpr, pixelWidth, pixelHeight } = evidence.backingStore;
  add({
    code: 'backing-store-clamped',
    severity: 'info',
    message: `Canvas backing store DPR was lowered from ${round(requestedDpr)} to ${round(effectiveDpr)} to keep the ${pixelWidth}×${pixelHeight}px raster within safe limits.`,
    details: { ...evidence.backingStore },
    hint: 'Reduce the chart dimensions or requested DPR if you require the exact raster scale.',
  });
}

/** Say when a histogram drew wider bins than its spec asked for. */
function checkBinning(evidence: RenderEvidence, add: (d: RenderDiagnostic) => void): void {
  if (!evidence.binning) return;
  const { requested, drawn, step } = evidence.binning;
  add({
    code: 'bins-widened',
    severity: 'info',
    message: `The requested bins need ${requested.toLocaleString('en-US')} bars, more than a chart can show; bins were widened to ${step} (${drawn.toLocaleString('en-US')} bars).`,
    path: '/bin',
    details: { ...evidence.binning },
    hint: 'Set a wider "bin.step" (or fewer "bin.maxbins"), or narrow "bin.extent" to the range of interest.',
  });
}

/**
 * Mark evidence answers "what actually drew" separately from row counts. This
 * preserves the old report semantics: incomplete evidence is a warning, and
 * complete-but-empty evidence can identify a visual that rendered no marks.
 */
function checkMarkEvidence(input: ReportInput, evidence: RenderEvidence, add: (d: RenderDiagnostic) => void): void {
  const { type, spec, data, model } = input;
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
  if (evidence.geometry.nonFinite > 0) addInvalidGeometry(evidence, add);
  if ((evidence.data.omittedRows ?? 0) > 0) addUnrepresentedData(evidence, add);
  if (type === 'scatter' && model?.markStats && model.markStats.drawn < model.markStats.original) {
    add({
      code: 'scatter-quantized',
      severity: 'info',
      message: `Dense scatter rendering was quantized from ${model.markStats.original} to ${model.markStats.drawn} drawn points to keep interaction smooth.`,
      details: { drawn: model.markStats.drawn, original: model.markStats.original },
    });
  }
}

/** Non-finite mark geometry is always a renderer error, not an authoring hint. */
function addInvalidGeometry(evidence: RenderEvidence, add: (d: RenderDiagnostic) => void): void {
  add({
    code: 'invalid-mark-geometry',
    severity: 'error',
    message: `${evidence.geometry.nonFinite} logical marks reached drawing with non-finite or negative geometry.`,
    details: { count: evidence.geometry.nonFinite },
  });
}

/** Rows that survive data transforms but never reach marks are surfaced explicitly. */
function addUnrepresentedData(evidence: RenderEvidence, add: (d: RenderDiagnostic) => void): void {
  add({
    code: 'unrepresented-data',
    severity: 'warning',
    message: `${evidence.data.omittedRows} of ${evidence.data.inputRows} effective rows were not represented by this visual.`,
    path: '/data',
    details: { ...evidence.data },
    hint: 'Inspect missing values, unsupported values, joins, and duplicate positions; choose any data preparation explicitly.',
  });
}

/** Keep value-chart literal values from being reported as empty data. */
function checkEmptyState(input: ReportInput, markCount: number, add: (d: RenderDiagnostic) => void): void {
  const { type, spec, data, model } = input;
  // A value chart (kpi/gauge/bullet) with a literal numeric `value` needs no
  // data array, so an empty `data` is expected — don't flag it.
  const hasLiteralValue = VALUE_CHART_TYPES.has(type) && Number.isFinite((spec as { value?: unknown }).value);
  if (data.length === 0 && !hasLiteralValue) {
    add({ code: 'empty-data', severity: 'warning', message: 'No data rows to plot — the chart renders empty.' });
  }
  const plot = model?.plot;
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
}

/** Run all diagnostics that require a resolved cartesian model. */
function checkCartesian(input: ReportInput, add: (d: RenderDiagnostic) => void): void {
  const { model, spec, tokens, labels } = input;
  if (!model) return;
  checkDegenerateAxis(model, add);
  checkClippedMarks(model, spec, add);
  checkAnnotationOverflow(model, spec, tokens, add);
  // With a ledger we know which labels were actually drawn, so we can report
  // the real outcome (categories dropped) instead of estimating collisions
  // from the raw tick list — the renderer thins them before painting.
  if (labels) checkAxisLabelDensity(model, spec, labels, add);
  else checkAxisLabelOverlap(model, spec, tokens, add);
  checkLegendOverflow(model, spec, add);
  checkCategoryCount(model, add);
  checkTruncatedBaseline(model, spec, add);
}

/** Finalize text coverage, suppressed-label counts and recorded text contrast. */
function checkText(input: ReportInput, evidence: RenderEvidence, add: (d: RenderDiagnostic) => void): void {
  const { labels, suppressedLabels, size } = input;
  // These read the labels the chart actually drew rather than a model, so a
  // pie's callouts and a sankey's node names are checked exactly like tick labels.
  if (labels) {
    if (evidence.coverage.text !== 'partial') evidence.coverage.text = 'complete';
    if (labels.length && !checkLabels(labels, size, add)) evidence.coverage.text = 'partial';
  }
  const suppressed = suppressedLabels ?? [];
  checkSuppressedLabels(suppressed, add);
  const contrastChecked = checkRecordedContrast(evidence, labels ?? [], add);
  evidence.labels = {
    drawn: labels?.length ?? 0,
    suppressed: suppressed.reduce((n, l) => n + l.count, 0),
    requiredSuppressed: suppressed.reduce((n, l) => n + (l.required ? l.count : 0), 0),
    contrastChecked,
  };
  evidence.coverage.textContrast = !labels ? 'none' :
    contrastChecked === labels.length ? 'complete' : contrastChecked > 0 ? 'partial' : 'none';
}

/** Flag series that share a color, or more of them than readers can tell apart. */
function checkColorCount(input: ReportInput, { seriesCount, colorCount }: MarkFacts, add: (d: RenderDiagnostic) => void): void {
  // A single color for everything is a deliberate choice, not a palette that ran out.
  const repeats = colorCount > 1 && colorCount < seriesCount;
  if (CONTINUOUS_COLOR_TYPES.has(input.type) || (!repeats && colorCount <= MAX_DISTINGUISHABLE_SERIES)) return;
  add({
    code: 'too-many-colors',
    severity: 'info',
    message: repeats
      ? `${seriesCount} series share ${colorCount} colors, so some of them look identical.`
      : `${seriesCount} series have a color each — beyond ~${MAX_DISTINGUISHABLE_SERIES} the differences get hard to match to a legend.`,
    details: { seriesCount, colorCount, max: MAX_DISTINGUISHABLE_SERIES },
    ...tooManyColorsRepair(input.spec, repeats),
  });
}

/**
 * Build the render report for a freshly-drawn chart. Pure: it reads the
 * resolved model + theme, never the canvas bitmap.
 */
export function buildRenderReport(input: ReportInput): RenderReport {
  const { type, spec, data, size, model } = input;
  const diagnostics: RenderDiagnostic[] = [];
  const add = addDiagnostic(diagnostics);
  const evidence = snapshotEvidence(input);
  checkBackingStore(evidence, add);
  checkBinning(evidence, add);

  const facts = collectMarkFacts(input);
  const { seriesCount, colorCount, markCount } = facts;
  checkMarkEvidence(input, evidence, add);
  checkEmptyState(input, markCount, add);
  checkCartesian(input, add);
  checkText(input, evidence, add);
  checkColorCount(input, facts, add);

  diagnostics.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const ok = !diagnostics.some((d) => d.severity === 'error' || d.severity === 'warning');

  // Narrate the *rendered* (post-transform) data, not the raw spec data.
  const summary = (input.summary ?? summarizeRows(spec, data)) || undefined;

  return { type, size, plot: model?.plot, markCount, seriesCount, colorCount, ok, diagnostics, summary, evidence };
}
