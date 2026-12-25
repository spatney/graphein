/**
 * Cartesian mark geometry — the resolved, pixel-space description of what a
 * cartesian renderer draws. Each renderer splits into a pure `layout*` (model →
 * geometry) and a `paint*` (geometry → canvas); the static draw is simply
 * paint(layout(model)). Keeping geometry explicit lets the runtime morph one
 * frame's marks into the next and repaint focused marks for hover emphasis
 * without re-deriving anything from data.
 */

import type { Surface } from '../render/surface';
import type { CartesianModel } from '../runtime/cartesian';
import { paintArea, type AreaGeometry } from './area';
import { paintBars, type BarGeometry } from './bar';
import { paintBoxes, type BoxGeometry } from './box';
import { paintLine, type LineGeometry } from './line';
import { paintScatter, type ScatterGeometry } from './scatter';
import { paintViolins, type ViolinGeometry } from './violin';

export type CartesianGeometry = BarGeometry | LineGeometry | AreaGeometry | ScatterGeometry | BoxGeometry | ViolinGeometry;

/** Paint any cartesian geometry with its renderer's paint pass. */
export function paintGeometry(surface: Surface, model: CartesianModel, geometry: CartesianGeometry): void {
  switch (geometry.kind) {
    case 'bar':
      return paintBars(surface, model, geometry);
    case 'line':
      return paintLine(surface, model, geometry);
    case 'area':
      return paintArea(surface, model, geometry);
    case 'scatter':
      return paintScatter(surface, model, geometry);
    case 'box':
      return paintBoxes(surface, model, geometry);
    case 'violin':
      return paintViolins(surface, model, geometry);
  }
}

export { transientSurface } from '../render/transient';
