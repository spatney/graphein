/**
 * Shared "chrome" helpers for custom (non-cartesian) chart renderers
 * (pie, heatmap, kpi, …). These keep titles, padding, and legends visually
 * consistent with the cartesian charts (which use `axes/draw.ts`).
 *
 * All text lives in the HTML overlay (`surface.overlay`) for crisp typography;
 * helpers return the content rect left over after reserving chrome so the
 * caller can lay out its marks in the remaining space.
 */

import type { Surface } from '../render/surface';
import type { ThemeTokens } from '../theme';
import type { Rect, Size } from '../types';
import { fontString, measureText } from '../render/text';
import {
  overlayTextToCanvasCmd,
  paintCanvasText,
  paintLegendSwatch,
  legendSwatchWidth,
  type LegendSymbol,
} from '../render/overlayText';
import { fitLabel, labelBox, recordLabel, type LabelRole } from '../render/labelLedger';

/**
 * Default outer inset for custom (non-cartesian) charts and slicers: none. The
 * visual reaches the container edges so the consuming application owns all outer
 * spacing. Functional space (title band, legend strips, internal element gaps,
 * vertical-centering) is reserved on top of this by the helpers below, so nothing
 * clips. Kept as an object so the many `.top/.left/...` references stay valid and
 * a visual can reintroduce a local inset where a mark would otherwise clip.
 */
export const CHROME_PAD = { top: 0, right: 0, bottom: 0, left: 0 } as const;

export interface ResolvedTitle {
  text?: string;
  subtitle?: string;
  align: 'left' | 'center' | 'right';
}

export function resolveTitle(title: unknown): ResolvedTitle {
  if (typeof title === 'string') return { text: title, align: 'left' };
  if (title && typeof title === 'object') {
    const t = title as { text?: string; subtitle?: string; align?: 'left' | 'center' | 'right' };
    return { text: t.text, subtitle: t.subtitle, align: t.align ?? 'left' };
  }
  return { align: 'left' };
}

interface TextSpec {
  left: number;
  top: number;
  width?: number;
  text: string;
  color: string;
  size: number;
  weight?: number;
  align?: 'left' | 'center' | 'right';
  transform?: string;
  whiteSpace?: 'nowrap' | 'normal';
  opacity?: number;
  /** Render the text inside a rounded "pill" badge (solid fill + hairline border). */
  pill?: { background: string; border?: string; radius?: number; padX?: number; padY?: number };
  /**
   * Width the text must fit into when that differs from the layout box `width`.
   * Text wider than the effective budget is ellipsized rather than overflowing.
   */
  maxWidth?: number;
  /** Classification recorded in the label ledger for diagnostics. */
  role?: LabelRole;
}

/** Append an absolutely-positioned text node to the overlay. Returns the node. */
export function addOverlayText(surface: Surface, tokens: ThemeTokens, o: TextSpec): HTMLDivElement {
  const font = fontString(o.size, tokens.font.family, o.weight ?? tokens.font.weight.normal);
  const budget = o.maxWidth ?? o.width;
  const fitted = fitLabel(o.text, budget, font);
  const geom = {
    left: o.left,
    top: o.top,
    width: o.width,
    text: fitted.text,
    color: o.color,
    size: o.size,
    align: o.align,
    transform: o.transform,
    opacity: o.opacity,
    pill: o.pill,
  };
  const { box, angle } = labelBox(geom, font);
  recordLabel(surface.labels, {
    role: o.role ?? 'data-label',
    text: fitted.text,
    fullText: o.text,
    truncated: fitted.truncated,
    box,
    angle,
    size: o.size,
    budget,
  });

  if (surface.headless) {
    paintCanvasText(surface.marks.ctx, overlayTextToCanvasCmd(geom, font));
    // Headless has no DOM; callers ignore the return (geometry is pre-computed).
    return null as unknown as HTMLDivElement;
  }
  const el = document.createElement('div');
  el.textContent = fitted.text;
  // Keep the untruncated string reachable on hover and to assistive tech.
  if (fitted.truncated) el.title = o.text;
  el.style.position = 'absolute';
  el.style.font = font;
  el.style.color = o.color;
  el.style.left = `${o.left}px`;
  el.style.top = `${o.top}px`;
  el.style.whiteSpace = o.whiteSpace ?? 'nowrap';
  if (o.width != null) {
    el.style.width = `${o.width}px`;
    el.style.textAlign = o.align ?? 'left';
  }
  if (o.pill) {
    // A shrink-to-fit badge: solid fill keeps the text readable on any colour
    // beneath it, so labels look identical across every segment/fill.
    el.style.display = 'inline-block';
    el.style.lineHeight = '1';
    el.style.boxSizing = 'border-box';
    el.style.background = o.pill.background;
    el.style.borderRadius = `${o.pill.radius ?? 999}px`;
    el.style.padding = `${o.pill.padY ?? 2}px ${o.pill.padX ?? 7}px`;
    if (o.pill.border) el.style.border = `1px solid ${o.pill.border}`;
  }
  if (o.transform) el.style.transform = o.transform;
  if (o.opacity != null) el.style.opacity = String(o.opacity);
  el.style.pointerEvents = 'none';
  surface.overlay.appendChild(el);
  return el;
}

/**
 * Render the chart title + subtitle (if any) at the top of the chart and return
 * the inner content rect below them, inset by CHROME_PAD.
 */
export function drawTitleBlock(surface: Surface, tokens: ThemeTokens, size: Size, title: unknown): Rect {
  const f = tokens.font;
  const t = resolveTitle(title);
  let top = CHROME_PAD.top;
  const innerWidth = size.width - CHROME_PAD.left - CHROME_PAD.right;

  if (t.text) {
    addOverlayText(surface, tokens, {
      left: CHROME_PAD.left,
      top,
      width: innerWidth,
      text: t.text,
      color: tokens.color.text,
      size: f.size.title,
      weight: f.weight.bold,
      align: t.align,
      role: 'title',
    });
    top += Math.round(f.size.title * 1.3);
    if (t.subtitle) {
      addOverlayText(surface, tokens, {
        left: CHROME_PAD.left,
        top,
        width: innerWidth,
        text: t.subtitle,
        color: tokens.color.textMuted,
        size: f.size.small,
        align: t.align,
        role: 'subtitle',
      });
      top += Math.round(f.size.small * 1.5);
    } else {
      top += 4;
    }
  }

  return {
    x: CHROME_PAD.left,
    y: top,
    width: innerWidth,
    height: Math.max(0, size.height - top - CHROME_PAD.bottom),
  };
}

export interface LegendEntry {
  label: string;
  color: string;
  symbol?: 'square' | 'circle' | 'line';
}

/** A vertical legend may never claim more than this share of the area's width. */
const MAX_LEGEND_WIDTH_FRACTION = 0.3;
const LEGEND_SWATCH = 11;
const LEGEND_LABEL_GAP = 6;
const LEGEND_ITEM_GAP = 16;
const LEGEND_ROW_GAP = 4;

interface LegendRowInput {
  x: number;
  midY: number;
  text: string;
  fullText: string;
  truncated: boolean;
  budget: number;
  color: string;
  entry?: LegendEntry;
}

/**
 * Paint one legend row (optional swatch + label) through whichever path the
 * surface uses, and record it in the label ledger. Both paths compute positions
 * from the same layout, so headless and browser land the same pixels.
 */
function paintLegendRow(
  surface: Surface,
  tokens: ThemeTokens,
  font: string,
  labelSize: number,
  row: LegendRowInput,
): void {
  const symbol = row.entry?.symbol as LegendSymbol | undefined;
  const textX = row.entry ? row.x + legendSwatchWidth(symbol, LEGEND_SWATCH) + LEGEND_LABEL_GAP : row.x;

  if (surface.headless) {
    const ctx = surface.marks.ctx;
    if (row.entry) paintLegendSwatch(ctx, row.x, row.midY, symbol, row.entry.color, LEGEND_SWATCH);
    paintCanvasText(ctx, {
      x: textX,
      y: row.midY,
      text: row.text,
      font,
      color: row.color,
      size: labelSize,
      baseline: 'middle',
    });
  } else {
    const el = document.createElement('div');
    el.style.position = 'absolute';
    el.style.left = `${row.x}px`;
    el.style.top = `${row.midY - LEGEND_SWATCH / 2}px`;
    el.style.height = `${LEGEND_SWATCH}px`;
    el.style.display = 'flex';
    el.style.alignItems = 'center';
    el.style.gap = `${LEGEND_LABEL_GAP}px`;
    el.style.pointerEvents = 'none';
    if (row.entry) {
      const s = document.createElement('span');
      s.style.flex = '0 0 auto';
      s.style.background = row.entry.color;
      if (symbol === 'line') {
        s.style.width = `${LEGEND_SWATCH + 3}px`;
        s.style.height = '3px';
        s.style.borderRadius = '2px';
      } else {
        s.style.width = `${LEGEND_SWATCH}px`;
        s.style.height = `${LEGEND_SWATCH}px`;
        s.style.borderRadius = symbol === 'circle' ? '50%' : '2px';
      }
      el.appendChild(s);
    }
    const label = document.createElement('span');
    label.textContent = row.text;
    if (row.truncated) label.title = row.fullText;
    label.style.font = font;
    label.style.color = row.color;
    label.style.whiteSpace = 'nowrap';
    el.appendChild(label);
    surface.overlay.appendChild(el);
  }

  recordLabel(surface.labels, {
    role: 'legend',
    text: row.text,
    fullText: row.fullText,
    truncated: row.truncated,
    box: {
      x: textX,
      y: row.midY - labelSize * 0.6,
      width: measureText(row.text, font).width,
      height: labelSize * 1.2,
    },
    angle: 0,
    size: labelSize,
    budget: row.budget,
  });
}

/**
 * Render a categorical legend of swatch + label entries and return the content
 * rect remaining after reserving space for it.
 *
 * - position 'top' | 'bottom': centered horizontal rows, packed to the area width
 * - position 'right': a vertical stack on the right
 *
 * Both orientations reserve exactly the space they draw. Long labels ellipsize to
 * their column rather than overflowing, and entries that cannot fit collapse into
 * a "+N more" chip so the legend never silently hides a series.
 */
export function drawCategoricalLegend(
  surface: Surface,
  tokens: ThemeTokens,
  area: Rect,
  entries: LegendEntry[],
  position: 'top' | 'bottom' | 'right' = 'right',
): Rect {
  if (entries.length === 0) return area;
  const f = tokens.font;
  const labelSize = f.size.small;
  const rowH = Math.round(labelSize * 1.7);
  const font = fontString(labelSize, f.family, f.weight.normal);
  const swatchFor = (e: LegendEntry): number =>
    legendSwatchWidth(e.symbol as LegendSymbol, LEGEND_SWATCH) + LEGEND_LABEL_GAP;

  if (position === 'right') {
    const cap = Math.max(0, area.width * MAX_LEGEND_WIDTH_FRACTION);
    const maxRows = Math.max(1, Math.floor(area.height / rowH));
    const overflowing = entries.length > maxRows;
    const shown = overflowing ? entries.slice(0, Math.max(0, maxRows - 1)) : entries;
    const overflow = entries.length - shown.length;
    const budget = Math.max(0, cap - LEGEND_SWATCH - 3 - LEGEND_LABEL_GAP);
    const fitted = shown.map((e) => ({ entry: e, ...fitLabel(e.label, budget, font) }));
    const overflowText = overflow > 0 ? `+${overflow} more` : null;

    let maxLabel = 0;
    for (const it of fitted) maxLabel = Math.max(maxLabel, measureText(it.text, font).width);
    if (overflowText) maxLabel = Math.max(maxLabel, measureText(overflowText, font).width);
    const colW = Math.ceil(LEGEND_SWATCH + LEGEND_LABEL_GAP + maxLabel + 4);
    const x = area.x + area.width - colW;
    const rows = fitted.length + (overflowText ? 1 : 0);
    let y = area.y + Math.max(0, (area.height - rows * rowH) / 2);

    for (const it of fitted) {
      paintLegendRow(surface, tokens, font, labelSize, {
        x,
        midY: y + rowH / 2,
        text: it.text,
        fullText: it.entry.label,
        truncated: it.truncated,
        budget,
        color: tokens.color.text,
        entry: it.entry,
      });
      y += rowH;
    }
    if (overflowText) {
      paintLegendRow(surface, tokens, font, labelSize, {
        x,
        midY: y + rowH / 2,
        text: overflowText,
        fullText: overflowText,
        truncated: false,
        budget,
        color: tokens.color.textMuted,
      });
    }
    return {
      x: area.x,
      y: area.y,
      width: Math.max(0, area.width - colW - LEGEND_ITEM_GAP),
      height: area.height,
    };
  }

  // Horizontal (top/bottom): pack entries into rows of `area.width` so the band
  // reserved below matches what is actually drawn. Estimating a single row here
  // used to let a wrapped legend overlap the plot.
  const budget = Math.max(0, area.width - LEGEND_SWATCH - 3 - LEGEND_LABEL_GAP);
  const fitted = entries.map((e) => ({ entry: e, ...fitLabel(e.label, budget, font) }));
  const widths = fitted.map((it) => swatchFor(it.entry) + measureText(it.text, font).width);
  const rows: { items: number[]; width: number }[] = [{ items: [], width: 0 }];
  widths.forEach((w, i) => {
    const row = rows[rows.length - 1];
    if (row.items.length && row.width + LEGEND_ITEM_GAP + w > area.width) {
      rows.push({ items: [i], width: w });
    } else {
      row.width += (row.items.length ? LEGEND_ITEM_GAP : 0) + w;
      row.items.push(i);
    }
  });
  const barH = rows.length * rowH + (rows.length - 1) * LEGEND_ROW_GAP;
  const barTop = position === 'top' ? area.y : area.y + area.height - barH;

  rows.forEach((row, r) => {
    let cx = area.x + Math.max(0, (area.width - row.width) / 2);
    const midY = barTop + r * (rowH + LEGEND_ROW_GAP) + rowH / 2;
    for (const i of row.items) {
      const it = fitted[i];
      paintLegendRow(surface, tokens, font, labelSize, {
        x: cx,
        midY,
        text: it.text,
        fullText: it.entry.label,
        truncated: it.truncated,
        budget,
        color: tokens.color.text,
        entry: it.entry,
      });
      cx += widths[i] + LEGEND_ITEM_GAP;
    }
  });

  return position === 'top'
    ? { x: area.x, y: area.y + barH + 6, width: area.width, height: Math.max(0, area.height - barH - 6) }
    : { x: area.x, y: area.y, width: area.width, height: Math.max(0, area.height - barH - 6) };
}
