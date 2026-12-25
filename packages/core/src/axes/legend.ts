import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { paintCanvasText, paintLegendSwatch, legendSwatchWidth } from '../render/overlayText';
import { fitLabel, recordLabel } from '../render/labelLedger';
import type { PositionedLegendItem } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';
import { addOverlayText } from '../charts/chrome';
import { word } from '../format';

/**
 * Small bundle of legend drawing facts shared by the canvas and DOM paths.
 * Keeping the same font, swatch size and text budget in one object prevents
 * the two paths from drifting and preserves identical label-ledger geometry.
 */
interface LegendDrawContext {
  /** Pixel font size used for legend labels and ledger boxes. */
  fontSize: number;
  /** CSS/canvas font string used for measurement and painting. */
  legendFont: string;
  /** Swatch side length; line swatches intentionally extend a few pixels. */
  swatch: number;
  /** Maximum label width before ellipsis, supplied by frame layout. */
  budget: number;
  textColor: string;
  mutedColor: string;
}

export function drawLegend(
  surface: Surface,
  items: PositionedLegendItem[],
  model: CartesianModel,
): void {
  const ctx = legendContext(model);
  const overflowText = model.frame.legendOverflow > 0 ? word('+{n} more', { n: model.frame.legendOverflow }) : null;
  surface.labels?.omit({
    role: 'legend',
    reason: 'space',
    required: true,
    count: model.frame.legendOverflow ?? 0,
    path: '/legend',
  });

  const { legendTitle } = model.frame;
  if (legendTitle) {
    addOverlayText(surface, model.tokens, {
      left: legendTitle.x,
      top: legendTitle.y + ctx.swatch / 2,
      text: legendTitle.text,
      maxWidth: ctx.budget + ctx.swatch + 6,
      color: ctx.mutedColor,
      size: ctx.fontSize,
      weight: model.tokens.font.weight.medium,
      transform: 'translateY(-50%)',
      role: 'legend',
      path: '/legend/title',
    });
  }

  if (surface.headless) {
    drawHeadlessLegend(surface, items, model, ctx, overflowText);
    return;
  }

  drawDomLegend(surface, items, model, ctx, overflowText);
}

function legendContext(model: CartesianModel): LegendDrawContext {
  const f = model.tokens.font;
  return {
    fontSize: f.size.small,
    legendFont: fontString(f.size.small, f.family, f.weight.normal),
    swatch: 11,
    budget: model.frame.legendLabelMaxWidth,
    textColor: model.tokens.color.text,
    mutedColor: model.tokens.color.textMuted,
  };
}

/**
 * Record exactly the same legend text bounds the monolithic renderer used.
 * The report relies on these records for clipping, collision and contrast
 * diagnostics, so this helper is shared by headless and DOM rendering.
 */
function recordLegendLabel(
  surface: Surface,
  ctx: LegendDrawContext,
  text: string,
  full: string,
  truncated: boolean,
  x: number,
  midY: number,
  color = ctx.textColor,
): void {
  recordLabel(surface.labels, {
    role: 'legend',
    text,
    fullText: full,
    truncated,
    box: {
      x,
      y: midY - ctx.fontSize * 0.6,
      width: measureText(text, ctx.legendFont).width,
      height: ctx.fontSize * 1.2,
    },
    angle: 0,
    size: ctx.fontSize,
    budget: ctx.budget,
    color,
    opacity: 1,
    background: surface.evidence?.background,
    path: '/legend',
  });
}

/** Paint legend rows directly onto the marks canvas for headless rendering. */
function drawHeadlessLegend(
  surface: Surface,
  items: PositionedLegendItem[],
  model: CartesianModel,
  ctx: LegendDrawContext,
  overflowText: string | null,
): void {
  const canvas = surface.marks.ctx;
  for (const item of items) drawHeadlessLegendItem(surface, canvas, item, ctx);
  if (overflowText && model.frame.legendOverflowRect) {
    drawHeadlessOverflow(surface, model.frame.legendOverflowRect, overflowText, ctx);
  }
}

/** Paint one headless legend item: swatch, fitted text and matching ledger row. */
function drawHeadlessLegendItem(
  surface: Surface,
  canvas: CanvasRenderingContext2D,
  item: PositionedLegendItem,
  ctx: LegendDrawContext,
): void {
  const midY = item.y + ctx.swatch / 2;
  const textX = item.x + legendSwatchWidth(item.symbol, ctx.swatch) + 6;
  const fitted = fitLabel(item.label, ctx.budget, ctx.legendFont);
  paintLegendSwatch(canvas, item.x, midY, item.symbol, item.color, ctx.swatch);
  paintCanvasText(canvas, {
    x: textX,
    y: midY,
    text: fitted.text,
    font: ctx.legendFont,
    color: ctx.textColor,
    size: ctx.fontSize,
    baseline: 'middle',
  });
  recordLegendLabel(surface, ctx, fitted.text, item.label, fitted.truncated, textX, midY);
}

/** Paint the "+N more" overflow chip in the headless legend path. */
function drawHeadlessOverflow(
  surface: Surface,
  rect: NonNullable<CartesianModel['frame']['legendOverflowRect']>,
  text: string,
  ctx: LegendDrawContext,
): void {
  paintCanvasText(surface.marks.ctx, {
    x: rect.x,
    y: rect.y + rect.height / 2,
    text,
    font: ctx.legendFont,
    color: ctx.mutedColor,
    size: ctx.fontSize,
    baseline: 'middle',
  });
  recordLegendLabel(surface, ctx, text, text, false, rect.x, rect.y + rect.height / 2, ctx.mutedColor);
}

/** Build DOM legend rows with the same positioning used by the canvas path. */
function drawDomLegend(
  surface: Surface,
  items: PositionedLegendItem[],
  model: CartesianModel,
  ctx: LegendDrawContext,
  overflowText: string | null,
): void {
  for (const item of items) {
    surface.overlay.appendChild(createLegendRow(item, ctx));
    const fitted = fitLabel(item.label, ctx.budget, ctx.legendFont);
    recordLegendLabel(
      surface,
      ctx,
      fitted.text,
      item.label,
      fitted.truncated,
      item.x + legendSwatchWidth(item.symbol, ctx.swatch) + 6,
      item.y + ctx.swatch / 2,
    );
  }
  if (overflowText && model.frame.legendOverflowRect) {
    drawDomOverflow(surface, model.frame.legendOverflowRect, overflowText, ctx);
  }
}

/** Create the absolutely-positioned flex row that hosts a swatch and label. */
function createLegendRow(item: PositionedLegendItem, ctx: LegendDrawContext): HTMLDivElement {
  const row = document.createElement('div');
  row.style.position = 'absolute';
  row.style.left = `${item.x}px`;
  row.style.top = `${item.y}px`;
  row.style.display = 'flex';
  row.style.alignItems = 'center';
  row.style.gap = '6px';
  row.style.pointerEvents = 'none';
  row.appendChild(createSwatchElement(item, ctx.swatch));
  row.appendChild(createLegendLabelElement(item, ctx));
  return row;
}

/**
 * Match the original swatch CSS exactly: circles, short lines and square
 * rounded rectangles each have slightly different dimensions.
 */
function createSwatchElement(item: PositionedLegendItem, swatch: number): HTMLSpanElement {
  const swatchEl = document.createElement('span');
  swatchEl.style.flex = '0 0 auto';
  swatchEl.style.background = item.color;
  if (item.symbol === 'circle') {
    swatchEl.style.width = `${swatch}px`;
    swatchEl.style.height = `${swatch}px`;
    swatchEl.style.borderRadius = '50%';
  } else if (item.symbol === 'line') {
    swatchEl.style.width = `${swatch + 3}px`;
    swatchEl.style.height = '3px';
    swatchEl.style.borderRadius = '2px';
  } else {
    swatchEl.style.width = `${swatch}px`;
    swatchEl.style.height = `${swatch}px`;
    swatchEl.style.borderRadius = '2px';
  }
  return swatchEl;
}

/** Fit and style the DOM label while preserving the full text in title. */
function createLegendLabelElement(item: PositionedLegendItem, ctx: LegendDrawContext): HTMLSpanElement {
  const label = document.createElement('span');
  const fitted = fitLabel(item.label, ctx.budget, ctx.legendFont);
  label.textContent = fitted.text;
  if (fitted.truncated) label.title = item.label;
  label.style.font = ctx.legendFont;
  label.style.fontSize = `${ctx.fontSize}px`;
  label.style.color = ctx.textColor;
  label.style.whiteSpace = 'nowrap';
  return label;
}

/** Append the DOM overflow chip and record its text in the ledger. */
function drawDomOverflow(
  surface: Surface,
  rect: NonNullable<CartesianModel['frame']['legendOverflowRect']>,
  text: string,
  ctx: LegendDrawContext,
): void {
  const chip = document.createElement('div');
  chip.textContent = text;
  chip.style.position = 'absolute';
  chip.style.left = `${rect.x}px`;
  chip.style.top = `${rect.y}px`;
  chip.style.font = ctx.legendFont;
  chip.style.fontSize = `${ctx.fontSize}px`;
  chip.style.color = ctx.mutedColor;
  chip.style.whiteSpace = 'nowrap';
  chip.style.pointerEvents = 'none';
  surface.overlay.appendChild(chip);
  recordLegendLabel(surface, ctx, text, text, false, rect.x, rect.y + rect.height / 2, ctx.mutedColor);
}
