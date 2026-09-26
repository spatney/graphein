import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { paintCanvasText, paintLegendSwatch, legendSwatchWidth } from '../render/overlayText';
import { fitLabel, recordLabel } from '../render/labelLedger';
import type { PositionedLegendItem } from '../layout';
import type { CartesianModel } from '../runtime/cartesian';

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
  const record = (
    text: string,
    full: string,
    truncated: boolean,
    x: number,
    midY: number,
    color = model.tokens.color.text,
  ): void => {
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
      color,
      opacity: 1,
      background: surface.evidence?.background,
      path: '/legend',
    });
  };
  const overflowText = frame.legendOverflow > 0 ? `+${frame.legendOverflow} more` : null;
  surface.labels?.omit({
    role: 'legend',
    reason: 'space',
    required: true,
    count: frame.legendOverflow ?? 0,
    path: '/legend',
  });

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
      record(
        overflowText,
        overflowText,
        false,
        r.x,
        r.y + r.height / 2,
        model.tokens.color.textMuted,
      );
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
    record(
      overflowText,
      overflowText,
      false,
      r.x,
      r.y + r.height / 2,
      model.tokens.color.textMuted,
    );
  }
}
