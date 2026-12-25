import type { ReportSeverity } from './report';

export interface DiagnosticCatalogEntry {
  readonly severities: readonly ReportSeverity[];
  readonly summary: string;
  readonly whatToDo: string;
  readonly docsAnchor?: string;
}

export type DiagnosticCatalog = Readonly<Record<string, DiagnosticCatalogEntry>>;

const entry = (
  severities: readonly ReportSeverity[],
  summary: string,
  whatToDo: string,
  docsAnchor = 'diagnostic-codes',
): DiagnosticCatalogEntry => Object.freeze({
  severities: Object.freeze([...severities]),
  summary,
  whatToDo,
  docsAnchor,
});

export const DIAGNOSTIC_CATALOG = Object.freeze({
  'aggregation-choice': entry(['warning'], 'A recommendation adds up or averages a measure, which only its meaning can justify.', 'Confirm the aggregation, or change `aggregate` to one that fits the measure.'),
  'ambiguous-type': entry(['info'], 'A profiled field has mixed evidence and no single type dominates.', 'Choose the field type explicitly in the encoding or clean the source values.'),
  'annotation-clipped': entry(['warning'], 'Point annotation markers or labels overflow the plot.', 'Increase the chart size, shorten labels, or remove optional annotation labels/insights.'),
  'axis-label-overlap': entry(['warning'], 'Not every x-axis category label can be shown readably.', 'Widen the chart, rotate labels, facet, filter, or aggregate the long tail.'),
  'backing-store-clamped': entry(['info'], 'The requested canvas DPR was lowered to keep the backing store within safe limits.', 'Reduce the chart dimensions or requested DPR if you require the exact raster scale.'),
  'bins-widened': entry(['info'], 'A histogram step or maxbins needed more bars than it can draw, so bins were widened.', 'Set a wider bin.step, fewer maxbins, or a narrower bin.extent if the exact bins matter.'),
  'chart-type-unavailable': entry(['error'], 'The page has no renderer for this chart type, so it draws a note instead.', 'Fix `type`, or pass its renderer to `createRender()` when using `graphein/slim`.'),
  'dashboard-placement-adjusted': entry(['warning'], 'A dashboard view could not keep its requested grid placement.', 'Review the view span, row pin, and dashboard column count.'),
  'degenerate-axis': entry(['warning', 'info'], 'An axis collapsed to one value or too few ticks.', 'Check constant data, explicit domains, or use a mark type that better suits a single value.'),
  'duplicate-keys': entry(['info'], 'Profiled rows contain repeated keys for a candidate encoding.', 'Decide whether to aggregate, preserve repeated rows, or add a series/detail field.'),
  'empty-dashboard': entry(['warning'], 'A dashboard has no views.', 'Add at least one view.'),
  'empty-data': entry(['warning'], 'No rows remain to render.', 'Check data, transforms, filters, and selection state.'),
  'empty-plot': entry(['error', 'warning'], 'The plotting area collapsed or every series resolved to zero rows.', 'Increase size, reduce chrome, or fix encoding field names.'),
  'empty-view': entry(['error'], 'A dashboard child view collapsed to an unusable size.', 'Increase the view span/page size or reduce card chrome.'),
  'flow-cycle': entry(['warning'], 'A recommended Sankey contains feedback/cyclic flow that cannot be fully laid out.', 'Use a network chart, remove feedback links, split the flow into stages, or expect omitted links.'),
  'font-fallback': entry(['warning'], 'A requested Node font could not be registered.', 'Supply a readable font file registered under the family used by the theme.'),
  'invalid-label-geometry': entry(['error'], 'A label reached reporting with non-finite or invalid bounds.', 'Fix invalid data/geometry or report a renderer bug with the spec.'),
  'invalid-mark-geometry': entry(['error'], 'A logical mark reached drawing with non-finite or negative geometry.', 'Check invalid values, scale domains, and renderer evidence.'),
  'invalid-rows': entry(['warning'], 'Profiling skipped non-object rows.', 'Pass tidy row objects or parse tabular data before profiling/recommendation.'),
  'invalid-values': entry(['warning'], 'A profiled field contains values that do not fit its inferred role.', 'Clean/coerce the field or set the intended type explicitly.'),
  'label-collision': entry(['warning'], 'Drawn labels overlap.', 'Give the chart more room or reduce optional labels while preserving identifiers.'),
  'label-collision-coverage': entry(['warning'], 'The bounded label collision scan was incomplete.', 'Do not treat the absence of detected collisions as proof of readability; simplify or enlarge the chart.'),
  'labels-suppressed': entry(['warning', 'info'], 'Some required or optional labels were intentionally not drawn.', 'Provide more room or choose a presentation that can show the identifiers.'),
  'legend-overflow': entry(['warning'], 'The legend was truncated to fit.', 'Move the legend to top/bottom, increase height, filter series, or facet.'),
  'low-contrast-fill': entry(['info'], 'A pale fill relies on a contrasting perimeter for identification.', 'Keep the boundary visible or choose stronger fills/backgrounds.'),
  'low-contrast-mark': entry(['warning'], 'Recorded mark paints have low contrast against their backgrounds.', 'Choose palette/background changes explicitly.'),
  'low-contrast-text': entry(['warning'], 'Recorded text fails the 4.5:1 contrast target.', 'Adjust theme text colors or background.'),
  'marks-clipped': entry(['warning'], 'Data falls outside an explicit value-axis range and is clipped.', 'Drop or widen the manual scale domain after reviewing the semantic impact.'),
  'missing-glyphs': entry(['warning'], 'No font available to Node has some of the characters to draw, so they appear as empty boxes.', 'Install a font for that script, such as Noto Sans CJK, or pass one with the `fonts` option.'),
  'missing-maximum': entry(['warning'], 'A bounded value chart recommendation lacks a finite maximum.', 'Supply a meaningful max/range rather than inferring one from the data alone.'),
  'missing-values': entry(['info'], 'A profiled field has missing values.', 'Decide whether missingness is acceptable, should be filtered, or needs imputation outside the spec.'),
  'no-visible-marks': entry(['warning'], 'Rows or literal values exist, but no visible finite logical marks were observed.', 'Inspect encoded values, chart size, explicit domains, and render evidence.'),
  'nonfinite-values': entry(['warning'], 'A profiled field contains non-finite numeric values.', 'Remove or replace NaN/Infinity before rendering quantitative marks.'),
  'render-evidence-incomplete': entry(['warning'], 'Renderer evidence is incomplete.', 'Do not infer visual success from row counts; inspect available evidence and renderer coverage.'),
  'sampled-data': entry(['info'], 'Profiling sampled a large dataset.', 'Treat profile counts as sample evidence unless you profile the full data yourself.'),
  'scatter-quantized': entry(['info'], 'Dense scatter rendering reduced drawn points for performance.', 'Filter, aggregate, resize, or accept quantization while using full data for interaction.'),
  'signed-composition': entry(['warning'], 'A composition recommendation found negative or mixed-sign values.', 'Use a signed chart type or explicitly transform values before part-to-whole charts.'),
  'shared-unit': entry(['warning'], 'A recommended chart puts several columns on one axis.', 'Confirm they are measured in the same unit; otherwise compare fewer of them, or use a combo.'),
  'sparse-combinations': entry(['info'], 'Profiled categorical combinations are sparse.', 'Decide whether absent combinations are meaningful gaps or just missing rows.'),
  'structured-values': entry(['warning'], 'A profiled field contains arrays/objects.', 'Flatten or stringify the values deliberately before encoding.'),
  'text-clipped': entry(['info', 'warning'], 'Text was shortened to fit; severe truncation is a warning.', 'Widen the chart, shorten source labels, or move space-consuming chrome.'),
  'text-occluded': entry(['warning'], 'Text extends past the visible boundary.', 'Increase chart size or reduce competing chrome.'),
  'text-values': entry(['info'], 'A profiled column holds numbers or dates written as text.', 'Add the `parse` transform the message names, or send plain values.'),
  'too-many-categories': entry(['info'], 'A categorical axis has more bands than are individually readable.', 'Aggregate, filter to top-N, or choose a different visual.'),
  'too-many-colors': entry(['info'], 'Series share a color, or there are more of them than readers can tell apart.', 'Facet, filter, or group the long tail with a "top" transform; drop an explicit palette that repeats.'),
  'truncated-baseline': entry(['warning'], 'A bar value axis starts above zero.', 'Remove the truncated domain unless the semantic distortion is intentional and disclosed.'),
  'unrepresented-data': entry(['warning'], 'Some effective rows were omitted rather than represented.', 'Inspect missing values, joins, unsupported values, and duplicate positions.'),
  'view-clipped': entry(['warning'], 'A headless dashboard view extends beyond the static viewport.', 'Increase the page size or reduce/reflow dashboard content for static output.'),
  'view-render-error': entry(['error'], 'A dashboard child view threw while rendering.', 'Inspect the scoped viewId/path and fix that child spec.'),
} satisfies DiagnosticCatalog);

export type DiagnosticCode = keyof typeof DIAGNOSTIC_CATALOG;

export function describeDiagnostic(code: string): DiagnosticCatalogEntry | undefined {
  return (DIAGNOSTIC_CATALOG as DiagnosticCatalog)[code];
}
