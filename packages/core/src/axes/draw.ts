/**
 * Axis, gridline, legend, and title rendering for cartesian charts.
 *
 * Marks (gridlines, tick marks, axis baselines) are drawn on the canvas; text
 * (tick labels, axis titles, chart title, legend) lives in the HTML overlay for
 * crisp, accessible, selectable typography. Geometry comes from the already
 * computed `CartesianModel` / `Frame`, so this module is pure presentation.
 */

import type { Surface } from '../render/surface';
import { crisp } from '../util/math';
import { TICK_SIZE } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';
import { RoughPen } from '../rough';
import { chromeMorph, stashChrome } from '../render/chromeMotion';
import { resolveXLabels } from './tickLabels';
import { AXIS_UNDERLAY, blendUnderlay, paintUnderlay, trackScales, underlayFrameOf, type UnderlayFrame } from './morph';

export { drawOverlay } from './overlay';
export { drawLegend } from './legend';
export { drawTitle } from './title';

// Gridlines, tick marks and baselines stay in this facade because they are the
// canvas underlay paired with the overlay text exported above.

function xGridEnabled(model: CartesianModel): boolean {
  const cfg = model.spec.axes?.x;
  if (cfg?.grid !== undefined) return cfg.grid;
  return model.x.kind === 'linear' || model.x.kind === 'time' || model.spec.type === 'scatter';
}

function yGridEnabled(model: CartesianModel): boolean {
  return model.spec.axes?.y?.grid !== false;
}

function axisSegment(pen: RoughPen, model: CartesianModel, sx0: number, sy0: number, sx1: number, sy1: number, stroke: string): void {
  pen.polyline(
    [
      { x: sx0, y: sy0 },
      { x: sx1, y: sy1 },
    ],
    {
      stroke,
      strokeWidth: 1,
      roughness: model.sketch!.roughness * 0.5,
      bowing: model.sketch!.bowing * 0.55,
    },
  );
}

/**
 * Draw gridlines + axis baselines + tick marks on the marks canvas (behind marks).
 * While a morph is drawing (see axes/morph.ts) the lines glide from the outgoing
 * frame's positions instead of jumping to the new scale.
 */
export function drawAxesUnderlay(surface: Surface, model: CartesianModel): void {
  const scales = trackScales(surface, model);
  // The labelled x-tick subset drives gridlines, tick marks and labels alike so
  // a dense axis never shows more gridlines than it has room to label.
  const xPlaced = model.orientation === 'horizontal' ? [] : resolveXLabels(model);
  const frame = underlayFrameOf(model, xPlaced, { x: xGridEnabled(model), y: yGridEnabled(model) });
  const morph = scales && !model.sketch ? chromeMorph<UnderlayFrame>(surface, AXIS_UNDERLAY) : null;
  if (scales && morph) {
    const blended = blendUnderlay(morph.from, frame, morph.t, scales.from, model);
    paintUnderlay(surface.marks.ctx, blended, { grid: model.tokens.color.grid, axis: model.tokens.color.axis }, TICK_SIZE);
    stashChrome(surface, AXIS_UNDERLAY, blended);
    return;
  }
  stashChrome(surface, AXIS_UNDERLAY, frame);
  if (model.orientation === 'horizontal') {
    drawHorizontalAxesUnderlay(surface, model);
    return;
  }
  const ctx = surface.marks.ctx;
  const { plot, tokens } = model;
  const x0 = plot.x;
  const x1 = plot.x + plot.width;
  const y0 = plot.y;
  const y1 = plot.y + plot.height;

  ctx.save();
  ctx.lineWidth = 1;

  // When sketching, gridlines/ticks are drawn as gently wavy hand-drawn segments
  // (reduced roughness keeps them subtle behind the bolder data marks).
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  const seg = (sx0: number, sy0: number, sx1: number, sy1: number, stroke: string): void =>
    axisSegment(pen!, model, sx0, sy0, sx1, sy1, stroke);

  // Horizontal y gridlines.
  if (yGridEnabled(model)) {
    if (pen) {
      for (const t of model.yTicks) seg(x0, t.pos, x1, t.pos, tokens.color.grid);
    } else {
      ctx.strokeStyle = tokens.color.grid;
      ctx.beginPath();
      for (const t of model.yTicks) {
        const y = crisp(t.pos);
        ctx.moveTo(x0, y);
        ctx.lineTo(x1, y);
      }
      ctx.stroke();
    }
  }

  // Vertical x gridlines (aligned to the labelled ticks for a clean read).
  if (xGridEnabled(model)) {
    if (pen) {
      for (const p of xPlaced) seg(p.pos, y0, p.pos, y1, tokens.color.grid);
    } else {
      ctx.strokeStyle = tokens.color.grid;
      ctx.beginPath();
      for (const p of xPlaced) {
        const x = crisp(p.pos);
        ctx.moveTo(x, y0);
        ctx.lineTo(x, y1);
      }
      ctx.stroke();
    }
  }

  // Axis baselines. The y axis relies on horizontal gridlines + labels (no
  // vertical domain line) for a cleaner, more modern read; only the x baseline
  // is drawn to anchor the marks.
  if (model.spec.axes?.x?.show !== false) {
    if (pen) {
      seg(x0, y1, x1, y1, tokens.color.axis);
    } else {
      ctx.strokeStyle = tokens.color.axis;
      ctx.beginPath();
      ctx.moveTo(x0, crisp(y1));
      ctx.lineTo(x1, crisp(y1));
      ctx.stroke();
    }
  }

  // X tick marks (subtle), drawn only where labels sit.
  if (model.spec.axes?.x?.show !== false && model.spec.axes?.x?.labels !== false) {
    if (pen) {
      for (const p of xPlaced) seg(p.pos, y1, p.pos, y1 + TICK_SIZE, tokens.color.axis);
    } else {
      ctx.strokeStyle = tokens.color.axis;
      ctx.beginPath();
      for (const p of xPlaced) {
        const x = crisp(p.pos);
        ctx.moveTo(x, y1);
        ctx.lineTo(x, y1 + TICK_SIZE);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Horizontal-bar axis underlay: the value axis runs along the bottom (vertical
 * gridlines at each value tick) and the category axis is a left spine with
 * outward tick marks that anchors the bars. Mirror of the vertical layout.
 */
function drawHorizontalAxesUnderlay(surface: Surface, model: CartesianModel): void {
  const ctx = surface.marks.ctx;
  const { plot, tokens } = model;
  const x0 = plot.x;
  const y0 = plot.y;
  const y1 = plot.y + plot.height;

  ctx.save();
  ctx.lineWidth = 1;

  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  const seg = (sx0: number, sy0: number, sx1: number, sy1: number, stroke: string): void =>
    axisSegment(pen!, model, sx0, sy0, sx1, sy1, stroke);

  // Vertical value gridlines (the value axis runs horizontally).
  if (yGridEnabled(model)) {
    if (pen) {
      for (const t of model.yTicks) seg(t.pos, y0, t.pos, y1, tokens.color.grid);
    } else {
      ctx.strokeStyle = tokens.color.grid;
      ctx.beginPath();
      for (const t of model.yTicks) {
        const x = crisp(t.pos);
        ctx.moveTo(x, y0);
        ctx.lineTo(x, y1);
      }
      ctx.stroke();
    }
  }

  // Left category spine + outward tick marks anchor the bars.
  if (model.spec.axes?.x?.show !== false) {
    const marked = model.spec.axes?.x?.labels === false ? [] : model.xTicks;
    if (pen) {
      seg(x0, y0, x0, y1, tokens.color.axis);
      for (const t of marked) seg(x0 - TICK_SIZE, t.pos, x0, t.pos, tokens.color.axis);
    } else {
      ctx.strokeStyle = tokens.color.axis;
      ctx.beginPath();
      ctx.moveTo(crisp(x0), y0);
      ctx.lineTo(crisp(x0), y1);
      ctx.stroke();
      ctx.beginPath();
      for (const t of marked) {
        const y = crisp(t.pos);
        ctx.moveTo(x0 - TICK_SIZE, y);
        ctx.lineTo(x0, y);
      }
      ctx.stroke();
    }
  }

  ctx.restore();
}
