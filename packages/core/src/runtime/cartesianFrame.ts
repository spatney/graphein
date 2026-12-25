/**
 * The layers of a cartesian frame, in paint order. The browser, headless, facet
 * and animation paths all draw through here, so none of them can miss a layer.
 */

import type { Surface } from '../render/surface';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { drawAnnotationLabels, drawAnnotations } from '../charts/annotations';
import { drawDataLabels } from '../charts/dataLabels';
import { drawTrendlineLabels, drawTrendlines } from '../charts/trendline';
import { drawErrorBars, drawUncertaintyBands } from '../charts/uncertainty';
import type { CartesianModel } from './cartesian';

/** Paint gridlines, the marks with their uncertainty, then what is derived from them. */
export function paintCartesianPlot(surface: Surface, model: CartesianModel, paintMarks: () => void): void {
  drawAxesUnderlay(surface, model);
  drawUncertaintyBands(surface, model);
  paintMarks();
  paintCartesianReferences(surface, model);
}

/** Paint what sits on top of the marks: error bars, trendlines and reference marks. */
export function paintCartesianReferences(surface: Surface, model: CartesianModel): void {
  drawErrorBars(surface, model);
  drawTrendlines(surface, model);
  drawAnnotations(surface, model);
}

/**
 * Lay out the text: axes, legend and titles, then the labels attached to marks.
 * Returns the latter (none when headless) so an entrance can bring them in last.
 */
export function drawCartesianText(surface: Surface, model: CartesianModel): HTMLElement[] {
  drawOverlay(surface, model);
  return [...drawDataLabels(surface, model), ...drawAnnotationLabels(surface, model), ...drawTrendlineLabels(surface, model)];
}
