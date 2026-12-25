/**
 * Apply accessibility semantics to a rendered chart Surface.
 *
 * Called by the runtime after each draw. Idempotent: safe to re-run on every
 * update/resize.
 */

import type { Surface } from '../render/surface';
import type { ChartSpec } from '../spec/types';
import { summarizeChart } from './describe';
import { summarizeRows } from '../analyze/summarize';
import { buildDataTableFallback } from './table';
import { chartTypesWhere } from '../spec/chartDefinitions';

/**
 * Chart types whose overlay already exposes their data as real DOM text
 * (table/matrix render a semantic `<table>`; kpi renders its value/label as
 * text; slicers render native controls), so they don't need a hidden data-table fallback.
 */
const SELF_DESCRIBING = chartTypesWhere((definition) => definition.selfDescribing);

/**
 * `spec.data` must be the rows the chart draws (after transforms and filters), so
 * assistive tech reads the same numbers a sighted reader sees. Pass `summary`
 * when the caller already derived it.
 */
export function applyA11y(surface: Surface, spec: ChartSpec, summary?: string): void {
  const { root } = surface;

  // Present the chart as a named figure. Unlike role="img", a figure keeps its
  // descendants (overlay text + the hidden data table) discoverable by AT.
  root.setAttribute('role', 'figure');
  root.setAttribute('aria-label', summarizeChart(spec).label);

  // The concise aria-label names the chart; a deterministic NL summary of what
  // the data *shows* serves as richer alt-text. Skip it when the author gave an
  // explicit description (already used as the label) or nothing is summarizable.
  const narrative = spec.description ? '' : (summary ?? summarizeRows(spec, spec.data ?? []));
  if (narrative) root.setAttribute('aria-description', narrative);
  else root.removeAttribute('aria-description');

  // Canvas layers are decorative — the data is conveyed via the overlay text
  // and/or the hidden data-table fallback.
  surface.marks.canvas.setAttribute('aria-hidden', 'true');
  surface.interaction.canvas.setAttribute('aria-hidden', 'true');

  // Rebuild the hidden data-table fallback (owns the a11y container).
  const table = SELF_DESCRIBING.has(spec.type) ? null : buildDataTableFallback(spec);
  if (table) surface.a11y.replaceChildren(table);
  else surface.a11y.replaceChildren();
}
