/**
 * Axis, gridline, legend, and title rendering for cartesian charts.
 *
 * Marks (gridlines, tick marks, axis baselines) are drawn on the canvas; text
 * (tick labels, axis titles, chart title, legend) lives in the HTML overlay for
 * crisp, accessible, selectable typography. Geometry comes from the already
 * computed `CartesianModel` / `Frame`, so this module is pure presentation.
 */

import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import {
  overlayTextToCanvasCmd,
  paintCanvasText,
  paintLegendSwatch,
  legendSwatchWidth,
} from '../render/overlayText';
import { fitLabel, labelBox, recordLabel, type LabelRole } from '../render/labelLedger';
import { crisp } from '../util/math';
import { TICK_SIZE, type Frame, type PositionedLegendItem } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';
import { RoughPen } from '../rough';
import type { ThemeTokens } from '../theme';

interface TextOptions {
  left?: number;
  top?: number;
  width?: number;
  text: string;
  color: string;
  size: number;
  weight?: number;
  align?: 'left' | 'center' | 'right';
  transform?: string;
  transformOrigin?: string;
  whiteSpace?: 'nowrap' | 'normal';
  /**
   * Width the text must fit into, when that differs from the layout box `width`
   * (rotated tick labels have no box but still have a band to stay inside).
   * Text wider than the effective budget is ellipsized rather than overflowing.
   */
  maxWidth?: number;
  /** Classification recorded in the label ledger for diagnostics. */
  role?: LabelRole;
  axis?: 'x' | 'y';
}

function addText(surface: Surface, font: string, o: TextOptions): void {
  const budget = o.maxWidth ?? o.width;
  const fitted = fitLabel(o.text, budget, font);
  const geom = {
    left: o.left ?? 0,
    top: o.top ?? 0,
    width: o.width,
    text: fitted.text,
    color: o.color,
    size: o.size,
    align: o.align,
    transform: o.transform,
  };
  const { box, angle } = labelBox(geom, font);
  recordLabel(surface.labels, {
    role: o.role ?? 'other',
    text: fitted.text,
    fullText: o.text,
    truncated: fitted.truncated,
    box,
    angle,
    size: o.size,
    budget,
    axis: o.axis,
  });

  if (surface.headless) {
    paintCanvasText(surface.marks.ctx, overlayTextToCanvasCmd(geom, font));
    return;
  }
  const overlay = surface.overlay;
  const el = document.createElement('div');
  el.textContent = fitted.text;
  // Keep the untruncated string reachable on hover and to assistive tech.
  if (fitted.truncated) el.title = o.text;
  el.style.position = 'absolute';
  el.style.font = font;
  el.style.fontSize = `${o.size}px`;
  if (o.weight) el.style.fontWeight = String(o.weight);
  el.style.color = o.color;
  el.style.whiteSpace = o.whiteSpace ?? 'nowrap';
  if (o.left != null) el.style.left = `${o.left}px`;
  if (o.top != null) el.style.top = `${o.top}px`;
  if (o.width != null) {
    el.style.width = `${o.width}px`;
    el.style.textAlign = o.align ?? 'left';
  }
  if (o.transform) el.style.transform = o.transform;
  if (o.transformOrigin) el.style.transformOrigin = o.transformOrigin;
  el.style.pointerEvents = 'none';
  overlay.appendChild(el);
}

function xGridEnabled(model: CartesianModel): boolean {
  const cfg = model.spec.axes?.x;
  if (cfg?.grid !== undefined) return cfg.grid;
  return model.x.kind === 'linear' || model.x.kind === 'time' || model.spec.type === 'scatter';
}

function yGridEnabled(model: CartesianModel): boolean {
  return model.spec.axes?.y?.grid !== false;
}

/** Draw gridlines + axis baselines + tick marks on the marks canvas (behind marks). */
export function drawAxesUnderlay(surface: Surface, model: CartesianModel): void {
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

  // The labelled x-tick subset drives gridlines, tick marks and labels alike so
  // a dense axis never shows more gridlines than it has room to label.
  const xPlaced = resolveXLabels(model);

  // When sketching, gridlines/ticks are drawn as gently wavy hand-drawn segments
  // (reduced roughness keeps them subtle behind the bolder data marks).
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;
  const seg = (sx0: number, sy0: number, sx1: number, sy1: number, stroke: string): void => {
    pen!.polyline([{ x: sx0, y: sy0 }, { x: sx1, y: sy1 }], {
      stroke,
      strokeWidth: 1,
      roughness: model.sketch!.roughness * 0.5,
      bowing: model.sketch!.bowing * 0.55,
    });
  };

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
  if (model.spec.axes?.x?.show !== false) {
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
  const seg = (sx0: number, sy0: number, sx1: number, sy1: number, stroke: string): void => {
    pen!.polyline([{ x: sx0, y: sy0 }, { x: sx1, y: sy1 }], {
      stroke,
      strokeWidth: 1,
      roughness: model.sketch!.roughness * 0.5,
      bowing: model.sketch!.bowing * 0.55,
    });
  };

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
    if (pen) {
      seg(x0, y0, x0, y1, tokens.color.axis);
      for (const t of model.xTicks) seg(x0 - TICK_SIZE, t.pos, x0, t.pos, tokens.color.axis);
    } else {
      ctx.strokeStyle = tokens.color.axis;
      ctx.beginPath();
      ctx.moveTo(crisp(x0), y0);
      ctx.lineTo(crisp(x0), y1);
      ctx.stroke();
      ctx.beginPath();
      for (const t of model.xTicks) {
        const y = crisp(t.pos);
        ctx.moveTo(x0 - TICK_SIZE, y);
        ctx.lineTo(x0, y);
      }
      ctx.stroke();
    }
  }

  ctx.restore();
}

/** Thin out x tick labels that would overlap, keeping a readable subset. */
function thinXTicks(model: CartesianModel, avgCharPx: number): typeof model.xTicks {
  const ticks = model.xTicks;
  if (ticks.length <= 1) return ticks;
  const longest = ticks.reduce((m, t) => Math.max(m, t.label.length), 0);
  const needed = longest * avgCharPx + 10;
  const available = model.plot.width / ticks.length;
  if (available >= needed) return ticks;
  const stride = Math.ceil(needed / available);
  return ticks.filter((_, i) => i % stride === 0);
}

/**
 * Thin gutter (left-axis) tick labels that would overlap vertically.
 *
 * Unlike the x axis — where label widths vary and a measured sweep decides what
 * to drop — gutter ticks are evenly spaced and all one line tall, so a stride
 * yields a readable, regularly-spaced subset. The final tick is re-added when
 * there is room, so the axis still shows the top of its range.
 */
function thinGutterTicks<T extends { pos: number }>(ticks: T[], fontSize: number): T[] {
  if (ticks.length <= 2) return ticks;
  const minGap = fontSize * 1.35;
  const span = Math.abs(ticks[ticks.length - 1].pos - ticks[0].pos);
  const gap = span / (ticks.length - 1);
  if (gap >= minGap) return ticks;
  const stride = Math.ceil(minGap / Math.max(gap, 1e-6));
  const kept = ticks.filter((_, i) => i % stride === 0);
  const last = ticks[ticks.length - 1];
  const tail = kept[kept.length - 1];
  if (tail !== last && Math.abs(last.pos - tail.pos) >= minGap) kept.push(last);
  return kept;
}

interface PlacedLabel {
  text: string;
  pos: number;
  left: number;
  transform: string;
}

/**
 * Resolve thinned x ticks into non-overlapping label boxes. Each label is
 * centered on its tick, except the first/last which are clamped to the surface
 * edges. A left→right sweep then drops any label whose box would collide with
 * the previous kept label or with the final label, so the right-edge label is
 * always preserved without overlap (fixes "Aug 2023Sep 2023" style run-ons).
 */
function placeXLabels(
  ticks: CartesianModel['xTicks'],
  originX: number,
  frameWidth: number,
  font: string,
): PlacedLabel[] {
  const edgePad = 2;
  const minGap = 6;
  const loEdge = originX + edgePad;
  const hiEdge = originX + frameWidth - edgePad;
  const boxes = ticks.map((t) => {
    const w = measureText(t.label, font).width;
    const half = w / 2;
    let left = t.pos;
    let transform = 'translateX(-50%)';
    let bl = t.pos - half;
    let br = t.pos + half;
    if (bl < loEdge) {
      left = loEdge;
      transform = 'none';
      bl = loEdge;
      br = loEdge + w;
    } else if (br > hiEdge) {
      left = hiEdge;
      transform = 'translateX(-100%)';
      br = hiEdge;
      bl = br - w;
    }
    return { text: t.label, pos: t.pos, left, transform, bl, br };
  });
  if (boxes.length <= 1) return boxes;

  const n = boxes.length;
  const last = boxes[n - 1];
  const keep = new Array<boolean>(n).fill(false);
  keep[n - 1] = true;
  let prevBr = -Infinity;
  for (let i = 0; i < n - 1; i += 1) {
    const b = boxes[i];
    if (b.bl < prevBr + minGap) continue; // overlaps the previous kept label
    if (b.br + minGap > last.bl) break; // would overlap the final label
    keep[i] = true;
    prevBr = b.br;
  }
  return boxes.filter((_, i) => keep[i]);
}

/** Place every x tick rotated by `angle°`, anchored right-end at its tick so the
 * text leans up-and-left without overlapping. No thinning — all categories show. */
function placeRotatedXLabels(ticks: CartesianModel['xTicks'], angle: number): PlacedLabel[] {
  return ticks.map((t) => ({
    text: t.label,
    pos: t.pos,
    left: t.pos,
    transform: `translateX(-100%) rotate(-${angle}deg)`,
  }));
}

/** Compute the placed x labels for a model. Rotated axes keep every tick; flat
 * axes thin to a non-overlapping subset. Shared by the gridline/tick underlay and
 * the label overlay so they stay perfectly aligned. */
function resolveXLabels(model: CartesianModel): PlacedLabel[] {
  const f = model.tokens.font;
  const angle = model.frame.xLabelAngle;
  if (angle > 0) return placeRotatedXLabels(model.xTicks, angle);
  const smallFont = fontString(f.size.small, f.family, f.weight.normal);
  const thinned = thinXTicks(model, f.size.small * 0.58);
  return placeXLabels(thinned, model.frame.originX, model.frame.width, smallFont);
}

/** Draw all overlay text: tick labels, axis titles, chart title, legend. */
export function drawOverlay(surface: Surface, model: CartesianModel): void {
  const { plot, tokens, frame } = model;
  const f = tokens.font;
  const smallFont = fontString(f.size.small, f.family, f.weight.normal);

  const horizontal = model.orientation === 'horizontal';

  // Axis tick labels. In horizontal bar mode the category axis runs down the left
  // gutter and the value axis along the bottom, so the two label sets swap sides.
  const gutterTicks = horizontal ? model.xTicks : model.yTicks;
  const gutterLabelsOn = horizontal
    ? model.spec.axes?.x?.labels !== false
    : model.spec.axes?.y?.labels !== false;
  if (gutterLabelsOn) {
    const gutterRight = plot.x - TICK_SIZE - 4;
    for (const t of thinGutterTicks(gutterTicks, f.size.small)) {
      addText(surface, smallFont, {
        left: 0,
        top: t.pos,
        width: Math.max(0, gutterRight),
        text: t.label,
        color: tokens.color.textMuted,
        size: f.size.small,
        align: 'right',
        transform: 'translateY(-50%)',
        role: 'axis-label',
        axis: horizontal ? 'x' : 'y',
      });
    }
  }

  // Bottom tick labels: category ticks (vertical) or value ticks (horizontal).
  // Resolve each to a measured box, clamp the first/last so they never overflow
  // the surface, then drop any that still collide — always preserving the final
  // (right-edge) label, which is the most informative on a time/linear axis.
  const bottomLabelsOn = horizontal
    ? model.spec.axes?.y?.labels !== false
    : model.spec.axes?.x?.labels !== false;
  if (bottomLabelsOn) {
    const top = plot.y + plot.height + TICK_SIZE + 3;
    if (horizontal) {
      for (const p of placeXLabels(model.yTicks, frame.originX, frame.width, smallFont)) {
        addText(surface, smallFont, {
          left: p.left,
          top,
          text: p.text,
          color: tokens.color.textMuted,
          size: f.size.small,
          transform: p.transform,
          maxWidth: frame.xLabelMaxWidth,
          role: 'axis-label',
          axis: 'y',
        });
      }
    } else {
      const rotated = frame.xLabelAngle > 0;
      for (const p of resolveXLabels(model)) {
        addText(surface, smallFont, {
          left: p.left,
          top,
          text: p.text,
          color: tokens.color.textMuted,
          size: f.size.small,
          align: rotated ? 'right' : undefined,
          transform: p.transform,
          transformOrigin: rotated ? '100% 0%' : undefined,
          maxWidth: frame.xLabelMaxWidth,
          role: 'axis-label',
          axis: 'x',
        });
      }
    }
  }

  drawAxisTitles(surface, model);
  drawTitle(surface, frame, model.spec, tokens);
  if (frame.legendItems) drawLegend(surface, frame.legendItems, model);
}

function drawAxisTitles(surface: Surface, model: CartesianModel): void {
  const { plot, tokens, frame } = model;
  const f = tokens.font;
  const baseFont = fontString(f.size.base, f.family, f.weight.medium);

  const xTitle = model.spec.axes?.x?.title ?? model.spec.encoding.x.title;
  const yTitle = model.spec.axes?.y?.title ?? model.spec.encoding.y.title;

  if (model.orientation === 'horizontal') {
    // Value title along the bottom; category title down the left, rotated.
    if (yTitle) {
      addText(surface, baseFont, {
        left: plot.x + plot.width / 2,
        top: frame.originY + frame.height - Math.round(f.size.base * 1.35),
        text: yTitle,
        color: tokens.color.text,
        size: f.size.base,
        weight: f.weight.medium,
        transform: 'translateX(-50%)',
        maxWidth: plot.width,
        role: 'axis-title',
        axis: 'y',
      });
    }
    if (xTitle) {
      addText(surface, baseFont, {
        left: frame.originX + Math.round(f.size.base * 0.4),
        top: plot.y + plot.height / 2,
        text: xTitle,
        color: tokens.color.text,
        size: f.size.base,
        weight: f.weight.medium,
        transform: 'translate(-50%, -50%) rotate(-90deg)',
        maxWidth: plot.height,
        role: 'axis-title',
        axis: 'x',
      });
    }
    return;
  }

  if (xTitle) {
    addText(surface, baseFont, {
      left: plot.x + plot.width / 2,
      top: frame.originY + frame.height - Math.round(f.size.base * 1.35),
      text: xTitle,
      color: tokens.color.text,
      size: f.size.base,
      weight: f.weight.medium,
      transform: 'translateX(-50%)',
      maxWidth: plot.width,
      role: 'axis-title',
      axis: 'x',
    });
  }
  if (yTitle) {
    addText(surface, baseFont, {
      left: frame.originX + Math.round(f.size.base * 0.4),
      top: plot.y + plot.height / 2,
      text: yTitle,
      color: tokens.color.text,
      size: f.size.base,
      weight: f.weight.medium,
      transform: 'translate(-50%, -50%) rotate(-90deg)',
      maxWidth: plot.height,
      role: 'axis-title',
      axis: 'y',
    });
  }
}

export function drawTitle(
  surface: Surface,
  frame: Frame,
  spec: CartesianModel['spec'],
  tokens: ThemeTokens,
): void {
  if (!frame.titleRect) return;
  const f = tokens.font;
  const title = typeof spec.title === 'string' ? { text: spec.title } : spec.title ?? {};
  const align = (typeof spec.title === 'object' && spec.title?.align) || 'left';
  const titleFont = fontString(f.size.title, f.family, f.weight.bold);
  addText(surface, titleFont, {
    left: frame.titleRect.x,
    top: frame.titleRect.y,
    width: frame.titleRect.width,
    text: title.text ?? '',
    color: tokens.color.text,
    size: f.size.title,
    weight: f.weight.bold,
    align,
    role: 'title',
  });
  if (frame.subtitleRect && title.subtitle) {
    addText(surface, fontString(f.size.small, f.family, f.weight.normal), {
      left: frame.subtitleRect.x,
      top: frame.subtitleRect.y,
      width: frame.subtitleRect.width,
      text: title.subtitle,
      color: tokens.color.textMuted,
      size: f.size.small,
      align,
      role: 'subtitle',
    });
  }
}

export function drawLegend(
  surface: Surface,
  items: PositionedLegendItem[],
  model: CartesianModel,
): void {
  const f = model.tokens.font;
  const frame = model.frame;
  const legendFont = fontString(f.size.small, f.family, f.weight.normal);
  const swatch = 11;
  const budget = frame.legendLabelMaxWidth;
  const record = (text: string, full: string, truncated: boolean, x: number, midY: number): void => {
    recordLabel(surface.labels, {
      role: 'legend',
      text,
      fullText: full,
      truncated,
      box: {
        x,
        y: midY - f.size.small * 0.6,
        width: measureText(text, legendFont).width,
        height: f.size.small * 1.2,
      },
      angle: 0,
      size: f.size.small,
      budget,
    });
  };
  const overflowText = frame.legendOverflow > 0 ? `+${frame.legendOverflow} more` : null;

  if (surface.headless) {
    const ctx = surface.marks.ctx;
    for (const item of items) {
      const midY = item.y + swatch / 2;
      const textX = item.x + legendSwatchWidth(item.symbol, swatch) + 6;
      const fitted = fitLabel(item.label, budget, legendFont);
      paintLegendSwatch(ctx, item.x, midY, item.symbol, item.color, swatch);
      paintCanvasText(ctx, {
        x: textX,
        y: midY,
        text: fitted.text,
        font: legendFont,
        color: model.tokens.color.text,
        size: f.size.small,
        baseline: 'middle',
      });
      record(fitted.text, item.label, fitted.truncated, textX, midY);
    }
    if (overflowText && frame.legendOverflowRect) {
      const r = frame.legendOverflowRect;
      paintCanvasText(ctx, {
        x: r.x,
        y: r.y + r.height / 2,
        text: overflowText,
        font: legendFont,
        color: model.tokens.color.textMuted,
        size: f.size.small,
        baseline: 'middle',
      });
      record(overflowText, overflowText, false, r.x, r.y + r.height / 2);
    }
    return;
  }

  const overlay = surface.overlay;
  for (const item of items) {
    const row = document.createElement('div');
    row.style.position = 'absolute';
    row.style.left = `${item.x}px`;
    row.style.top = `${item.y}px`;
    row.style.display = 'flex';
    row.style.alignItems = 'center';
    row.style.gap = '6px';
    row.style.pointerEvents = 'none';

    const swatchEl = document.createElement('span');
    const size = swatch;
    swatchEl.style.flex = '0 0 auto';
    swatchEl.style.background = item.color;
    if (item.symbol === 'circle') {
      swatchEl.style.width = `${size}px`;
      swatchEl.style.height = `${size}px`;
      swatchEl.style.borderRadius = '50%';
    } else if (item.symbol === 'line') {
      swatchEl.style.width = `${size + 3}px`;
      swatchEl.style.height = '3px';
      swatchEl.style.borderRadius = '2px';
    } else {
      swatchEl.style.width = `${size}px`;
      swatchEl.style.height = `${size}px`;
      swatchEl.style.borderRadius = '2px';
    }

    const label = document.createElement('span');
    const fitted = fitLabel(item.label, budget, legendFont);
    label.textContent = fitted.text;
    if (fitted.truncated) label.title = item.label;
    label.style.font = legendFont;
    label.style.fontSize = `${f.size.small}px`;
    label.style.color = model.tokens.color.text;
    label.style.whiteSpace = 'nowrap';

    row.appendChild(swatchEl);
    row.appendChild(label);
    overlay.appendChild(row);
    record(
      fitted.text,
      item.label,
      fitted.truncated,
      item.x + legendSwatchWidth(item.symbol, swatch) + 6,
      item.y + swatch / 2,
    );
  }

  if (overflowText && frame.legendOverflowRect) {
    const r = frame.legendOverflowRect;
    const chip = document.createElement('div');
    chip.textContent = overflowText;
    chip.style.position = 'absolute';
    chip.style.left = `${r.x}px`;
    chip.style.top = `${r.y}px`;
    chip.style.font = legendFont;
    chip.style.fontSize = `${f.size.small}px`;
    chip.style.color = model.tokens.color.textMuted;
    chip.style.whiteSpace = 'nowrap';
    chip.style.pointerEvents = 'none';
    overlay.appendChild(chip);
    record(overflowText, overflowText, false, r.x, r.y + r.height / 2);
  }
}
