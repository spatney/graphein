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
import type { LegendConfig } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Insets, Rect, Size } from '../types';
import { fontString, measureText } from '../render/text';
import { computeFrame, NO_PADDING } from '../layout';
import {
  overlayTextToCanvasCmd,
  paintCanvasText,
  paintLegendSwatch,
  legendSwatchWidth,
  type LegendSymbol,
} from '../render/overlayText';
import { fitLabel, labelBox, recordLabel, type LabelRole } from '../render/labelLedger';
import { word } from '../format';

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
  /** What `text` is short for, when the caller shortened it. */
  fullText?: string;
  /** Classification recorded in the label ledger for diagnostics. */
  role?: LabelRole;
  background?: string;
  path?: string;
  axis?: 'x' | 'y';
}

/** Append an absolutely-positioned text node to the overlay. Returns the node. */
export function addOverlayText(surface: Surface, tokens: ThemeTokens, o: TextSpec): HTMLDivElement {
  const font = fontString(o.size, tokens.font.family, o.weight ?? tokens.font.weight.normal);
  const budget = o.maxWidth ?? o.width;
  const fitted = fitLabel(o.text, budget, font);
  const fullText = o.fullText ?? o.text;
  const truncated = fitted.truncated || fullText !== o.text;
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
    fullText,
    truncated,
    box,
    angle,
    size: o.size,
    budget,
    color: o.color,
    opacity: o.opacity ?? 1,
    background: o.pill && (o.opacity ?? 1) < 1 ? undefined : o.pill?.background ?? o.background ??
      (o.role && o.role !== 'data-label' && o.role !== 'annotation' ? surface.evidence?.background : undefined),
    path: o.path,
    axis: o.axis,
  });

  if (surface.headless) {
    paintCanvasText(surface.marks.ctx, overlayTextToCanvasCmd(geom, font));
    // Headless has no DOM; callers ignore the return (geometry is pre-computed).
    return null as unknown as HTMLDivElement;
  }
  const el = document.createElement('div');
  el.textContent = fitted.text;
  // Keep the untruncated string reachable on hover and to assistive tech.
  if (truncated) el.title = fullText;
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
 * the inner content rect below them, inset by the spec's `padding`.
 */
export function drawTitleBlock(
  surface: Surface,
  tokens: ThemeTokens,
  size: Size,
  title: unknown,
  padding?: Partial<Insets>,
): Rect {
  const f = tokens.font;
  const t = resolveTitle(title);
  const pad = { ...CHROME_PAD, ...padding };
  let top = pad.top;
  const innerWidth = Math.max(0, size.width - pad.left - pad.right);

  if (t.text) {
    addOverlayText(surface, tokens, {
      left: pad.left,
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
        left: pad.left,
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
    x: pad.left,
    y: top,
    width: innerWidth,
    height: Math.max(0, size.height - top - pad.bottom),
  };
}

export interface LegendEntry {
  label: string;
  color: string;
  symbol?: 'square' | 'circle' | 'line';
}

const LEGEND_SWATCH = 11;
const LEGEND_LABEL_GAP = 6;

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
    color: row.color,
    opacity: 1,
    background: surface.evidence?.background,
    path: '/legend',
  });
}

/** The title a spec gives its legend. */
export function legendTitle(legend: LegendConfig | boolean | undefined): string | undefined {
  return typeof legend === 'object' ? legend.title : undefined;
}

/**
 * Render a categorical legend of swatch + label entries and return the content
 * rect remaining after reserving space for it.
 *
 * - position 'top' | 'bottom': centered horizontal rows, packed to the area width
 * - position 'left' | 'right': a vertical stack in the corresponding gutter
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
  position: 'top' | 'bottom' | 'left' | 'right' = 'right',
  title?: string,
): Rect {
  if (entries.length === 0) return area;
  const f = tokens.font;
  const labelSize = f.size.small;
  const font = fontString(labelSize, f.family, f.weight.normal);
  const frame = computeFrame({
    width: area.width, height: area.height, originX: area.x, originY: area.y,
    padding: NO_PADDING, font: f, legend: { items: entries, position, title },
  });
  if (frame.legendTitle) {
    addOverlayText(surface, tokens, {
      left: frame.legendTitle.x, top: frame.legendTitle.y + LEGEND_SWATCH / 2, text: frame.legendTitle.text,
      maxWidth: frame.legendLabelMaxWidth + LEGEND_SWATCH + LEGEND_LABEL_GAP, color: tokens.color.textMuted, size: labelSize,
      weight: f.weight.medium, transform: 'translateY(-50%)', role: 'legend', path: '/legend/title',
    });
  }
  const shown = frame.legendItems ?? [];
  surface.labels?.omit({
    role: 'legend', reason: frame.dropped.includes('legend') ? 'frame' : 'space',
    required: true, count: entries.length - shown.length, path: '/legend',
  });
  for (const entry of shown) {
    const fitted = fitLabel(entry.label, frame.legendLabelMaxWidth, font);
    paintLegendRow(surface, tokens, font, labelSize, {
      x: entry.x, midY: entry.y + LEGEND_SWATCH / 2,
      text: fitted.text, fullText: entry.label, truncated: fitted.truncated,
      budget: frame.legendLabelMaxWidth, color: tokens.color.text, entry,
    });
  }
  if (frame.legendOverflow > 0 && frame.legendOverflowRect) {
    const box = frame.legendOverflowRect;
    const fullText = word('+{n} more', { n: frame.legendOverflow });
    const fitted = fitLabel(fullText, box.width, font);
    paintLegendRow(surface, tokens, font, labelSize, {
      x: box.x, midY: box.y + box.height / 2,
      text: fitted.text, fullText, truncated: fitted.truncated,
      budget: box.width, color: tokens.color.textMuted,
    });
  }
  return frame.plot;
}
