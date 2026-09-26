import type { ResolvedSketch } from '../../spec/sketch';
import type { ThemeTokens } from '../../theme';
import { diverging as divergingInterpolator, divergingColorScale, parseColor, readableTextColor, rgbaToCss, sequential, sequentialColorScale } from '../../color';
import { getDevicePixelRatio } from '../../render/env';
import { lerp, unlerp } from '../../util/math';
import { RoughPen } from '../../rough';
import { roundedRect } from '../../shape';
import { evalRules, iconForValue, toneColor } from '../condFormat';
import { BuildTableOptions, CanvasTableOptions, ViewColumn, densityMetrics, formatDisplayValue, setStyles, defaultColumnWidth } from './types';
export function applyConditionalFormatting(
  td: HTMLTableCellElement,
  opts: BuildTableOptions,
  column: ViewColumn,
  colIndex: number,
  cell: { value: unknown; raw: number | string | null },
  rowBg: string,
  rowIndex = 0,
): void {
  const cf = column.conditionalFormat;
  const raw = cell.raw;
  const domain = opts.conditionalDomains?.[colIndex] ?? null;
  if (!cf) return;
  if ((cf.type === 'colorScale' || cf.type === 'bar' || cf.type === 'icon') && (raw == null || !Number.isFinite(raw))) {
    return;
  }
  const numeric = raw as number;

  if (cf.type === 'colorScale') {
    if (!domain) return;
    const midpoint = cf.midpoint ?? lerp(domain[0], domain[1], 0.5);
    const scale =
      cf.diverging === true || cf.midpoint !== undefined
        ? divergingColorScale({ domain: [domain[0], midpoint, domain[1]], interpolator: divergingInterpolator(cf.scheme ?? 'redblue') })
        : sequentialColorScale({ domain, interpolator: sequential(cf.scheme ?? 'blues') });
    const color = scale.map(numeric);
    if (cf.target === 'text') {
      td.style.color = rgbaToCss(color);
    } else {
      td.style.background = rgbaToCss(color);
      td.style.color = rgbaToCss(readableTextColor(color));
    }
    return;
  }

  if (cf.type === 'rules') {
    const style = evalRules(raw ?? String(cell.value ?? ''), cf.rules);
    if (style.background) td.style.background = style.background;
    if (style.color) td.style.color = style.color;
    if (style.weight) td.style.fontWeight = style.weight === 'bold' ? String(opts.tokens.font.weight.bold) : String(opts.tokens.font.weight.normal);
    if (style.icon) renderIconValue(td, style.icon, style.color ?? td.style.color, formatDisplayValue(cell.value, column), 'left');
    return;
  }

  if (cf.type === 'icon') {
    const semantic = iconForValue(cf.set, numeric, domain, cf.rules);
    if (!semantic) return;
    renderIconValue(
      td,
      semantic.icon,
      toneColor(semantic.tone, semanticTonePalette(opts.tokens)),
      formatDisplayValue(cell.value, column),
      cf.position ?? 'left',
    );
    applyNegativeStyle(td, cell.value, column);
    return;
  }

  if (!domain) return;
  const ratio = normalized(numeric, domain);
  const diverging = cf.negativeColor !== undefined || cf.baseline === 'zero';
  const positive = numeric >= 0;
  const barColor = alphaColor(positive ? cf.color ?? opts.tokens.color.accent : cf.negativeColor ?? opts.tokens.color.negative, 0.85);
  const baseline = diverging ? normalized(0, domain) : 0;
  const left = diverging ? Math.min(baseline, normalized(numeric, domain)) : 0;
  const width = diverging ? Math.abs(normalized(numeric, domain) - baseline) : ratio;

  const text = document.createElement('span');
  text.textContent = cf.showValue === false ? '' : formatDisplayValue(cell.value, column);
  setStyles(text, overlayTextStyles(opts.tokens.color.text));
  td.style.background = rowBg;

  if (opts.sketch) {
    // Hand-drawn bar: an embedded rough canvas (KPI-sparkline pattern) sized to
    // the same track the headless canvas uses, so DOM & PNG sketch bars match.
    const colWidth = opts.widths?.[colIndex] ?? column.width ?? defaultColumnWidth(column);
    const rowHeight = densityMetrics(opts.density).rowHeight;
    const seed = (opts.sketch.seed ^ Math.imul(rowIndex + 1, 374761393) ^ Math.imul(colIndex + 1, 668265263)) >>> 0;
    const canvas = buildSketchDataBar(opts.sketch, barColor, colWidth, rowHeight, left, width, seed);
    if (canvas) td.appendChild(canvas);
    td.appendChild(text);
    applyNegativeStyle(text, cell.value, column);
    return;
  }

  const bar = document.createElement('div');
  setStyles(bar, {
    position: 'absolute',
    left: `calc(${Math.round(left * 1000) / 10}% + 4px)`,
    top: '5px',
    bottom: '5px',
    width: `${Math.round(width * 1000) / 10}%`,
    borderRadius: `${Math.max(2, opts.tokens.radius.sm - 1)}px`,
    background: barColor,
    opacity: '0.9',
    pointerEvents: 'none',
  });
  td.append(bar, text);
  applyNegativeStyle(text, cell.value, column);
}

/**
 * Build a hand-drawn data-bar as an embedded canvas positioned inside its cell.
 * Geometry mirrors the headless `paintDataBar` (4px inset each side) so the DOM
 * and PNG sketch bars are identical; a small pad keeps the outer wobble from
 * being clipped at the canvas edge.
 */
export function buildSketchDataBar(
  sketch: ResolvedSketch,
  color: string,
  colWidth: number,
  rowHeight: number,
  leftRatio: number,
  widthRatio: number,
  seed: number,
): HTMLCanvasElement | null {
  const avail = Math.max(0, colWidth - 8);
  const barW = widthRatio * avail;
  const barH = Math.max(0, rowHeight - 10);
  if (barW <= 0.5 || barH <= 0) return null;
  const pad = 3;
  const leftPx = 4 + leftRatio * avail;
  const dpr = getDevicePixelRatio();
  const canvas = document.createElement('canvas');
  const cssW = barW + pad * 2;
  const cssH = barH + pad * 2;
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));
  setStyles(canvas, {
    position: 'absolute',
    left: `${leftPx - pad}px`,
    top: `${5 - pad}px`,
    width: `${cssW}px`,
    height: `${cssH}px`,
    pointerEvents: 'none',
  });
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(dpr, dpr);
  const pen = new RoughPen(ctx, { ...sketch, seed });
  pen.rect(pad, pad, barW, barH, { stroke: color, fill: color, fillAlpha: 0.9, strokeAlpha: 0.9 });
  return canvas;
}

export function setCellBaseStyles(
  cell: HTMLTableCellElement,
  tokens: ThemeTokens,
  align: 'left' | 'center' | 'right',
  sticky: boolean,
  padding = '6px 10px',
  borderColor = tokens.color.border,
): void {
  setStyles(cell, {
    boxSizing: 'border-box',
    padding,
    textAlign: align,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    borderRight: `1px solid ${borderColor}`,
    verticalAlign: 'middle',
  });
  if (sticky) cell.style.position = 'sticky';
}

/**
 * Grid line color for the DOM table. In sketch mode the clean 1px borders are
 * made transparent so they don't double up with the hand-drawn grid overlay
 * (see `paintSketchGridOverlay`); the layout-reserving 1px is kept.
 */
export function gridBorderColor(opts: BuildTableOptions): string {
  return opts.sketch ? 'transparent' : opts.tokens.color.border;
}

function renderIconValue(
  td: HTMLTableCellElement,
  icon: string,
  color: string,
  value: string,
  position: 'left' | 'right',
): void {
  const iconSpan = document.createElement('span');
  iconSpan.textContent = icon;
  iconSpan.setAttribute('aria-hidden', 'true');
  setStyles(iconSpan, { color, fontWeight: '700', flex: '0 0 auto' });

  const valueSpan = document.createElement('span');
  valueSpan.textContent = value;
  setStyles(valueSpan, { overflow: 'hidden', textOverflow: 'ellipsis' });

  const wrap = document.createElement('span');
  setStyles(wrap, {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: td.style.textAlign === 'right' ? 'flex-end' : td.style.textAlign === 'center' ? 'center' : 'flex-start',
    gap: '6px',
    maxWidth: '100%',
    width: '100%',
  });
  if (position === 'right') wrap.append(valueSpan, iconSpan);
  else wrap.append(iconSpan, valueSpan);
  td.appendChild(wrap);
}

function overlayTextStyles(color: string): Record<string, string> {
  return {
    position: 'relative',
    zIndex: '1',
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    color,
  };
}

export function applyNegativeStyle(
  el: HTMLElement,
  value: unknown,
  column: Pick<ViewColumn, 'negativeStyle'>,
): void {
  const raw = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(raw) || raw >= 0) return;
  if (column.negativeStyle === 'red' || column.negativeStyle === 'parens-red') {
    el.style.color = '#dc2626';
  }
}
function semanticTonePalette(tokens: { dark?: boolean; color: { positive: string; negative: string } }): { up: string; mid: string; down: string } {
  return tokens.dark
    ? { up: tokens.color.positive, mid: '#fbbf24', down: tokens.color.negative }
    : { up: '#15803d', mid: '#92400e', down: '#b91c1c' };
}

interface CanvasConditional {
  background?: string;
  color?: string;
  weight?: number | string;
  icon?: string;
  iconColor?: string;
  iconPosition?: 'left' | 'right';
  showValue?: boolean;
  bar?: { leftRatio: number; widthRatio: number; color: string };
}

export function resolveCanvasConditional(
  opts: CanvasTableOptions,
  column: ViewColumn,
  colIndex: number,
  cell: { value: unknown; raw: number | string | null },
  rowBg: string,
): CanvasConditional {
  const cf = column.conditionalFormat;
  const raw = cell.raw;
  const domain = opts.conditionalDomains?.[colIndex] ?? null;
  if (!cf) return {};
  if ((cf.type === 'colorScale' || cf.type === 'bar' || cf.type === 'icon') && (raw == null || !Number.isFinite(raw))) {
    return {};
  }
  const numeric = raw as number;

  if (cf.type === 'colorScale') {
    if (!domain) return {};
    const midpoint = cf.midpoint ?? lerp(domain[0], domain[1], 0.5);
    const scale =
      cf.diverging === true || cf.midpoint !== undefined
        ? divergingColorScale({ domain: [domain[0], midpoint, domain[1]], interpolator: divergingInterpolator(cf.scheme ?? 'redblue') })
        : sequentialColorScale({ domain, interpolator: sequential(cf.scheme ?? 'blues') });
    const color = scale.map(numeric);
    if (cf.target === 'text') return { color: rgbaToCss(color) };
    return { background: rgbaToCss(color), color: rgbaToCss(readableTextColor(color)) };
  }

  if (cf.type === 'rules') {
    const style = evalRules(raw ?? String(cell.value ?? ''), cf.rules);
    return {
      background: style.background,
      color: style.color,
      weight: style.weight === 'bold' ? opts.tokens.font.weight.bold : style.weight === 'normal' ? opts.tokens.font.weight.normal : undefined,
      icon: style.icon,
      iconColor: style.color,
      iconPosition: 'left',
    };
  }

  if (cf.type === 'icon') {
    const semantic = iconForValue(cf.set, numeric, domain, cf.rules);
    if (!semantic) return {};
    return {
      icon: semantic.icon,
      iconColor: toneColor(semantic.tone, semanticTonePalette(opts.tokens)),
      iconPosition: cf.position ?? 'left',
    };
  }

  if (!domain) return {};
  const diverging = cf.negativeColor !== undefined || cf.baseline === 'zero';
  const baseline = diverging ? normalized(0, domain) : 0;
  const value = normalized(numeric, domain);
  const leftRatio = diverging ? Math.min(baseline, value) : 0;
  const widthRatio = diverging ? Math.abs(value - baseline) : value;
  const positive = numeric >= 0;
  const color = alphaColor(positive ? cf.color ?? opts.tokens.color.accent : cf.negativeColor ?? opts.tokens.color.negative, 0.85);
  return { background: rowBg, showValue: cf.showValue !== false, bar: { leftRatio, widthRatio, color } };
}

export function paintDataBar(
  opts: CanvasTableOptions,
  x: number,
  y: number,
  width: number,
  height: number,
  bar: { leftRatio: number; widthRatio: number; color: string },
  pen?: RoughPen | null,
): void {
  const left = x + 4 + bar.leftRatio * Math.max(0, width - 8);
  const barW = bar.widthRatio * Math.max(0, width - 8);
  if (pen) {
    pen.rect(left, y + 5, barW, Math.max(0, height - 10), {
      stroke: bar.color,
      fill: bar.color,
      fillAlpha: 0.9,
      strokeAlpha: 0.9,
    });
    return;
  }
  opts.ctx.save();
  opts.ctx.globalAlpha *= 0.9;
  opts.ctx.beginPath();
  roundedRect(opts.ctx, left, y + 5, barW, Math.max(0, height - 10), Math.max(2, opts.tokens.radius.sm - 1));
  opts.ctx.fillStyle = bar.color;
  opts.ctx.fill();
  opts.ctx.restore();
}
export function canvasRowBackground(opts: CanvasTableOptions, rowIndex: number, cls: 'normal' | 'subtotal' | 'grandtotal'): string {
  if (cls !== 'normal') return opts.tokens.color.surface;
  if (opts.striped === true && rowIndex % 2 === 1) return subtleStripe(opts.tokens);
  return opts.tokens.color.background;
}

export function negativeTextColor(value: unknown, column: Pick<ViewColumn, 'negativeStyle'>, fallback: string): string {
  const raw = typeof value === 'number' ? value : Number(value);
  if (Number.isFinite(raw) && raw < 0 && (column.negativeStyle === 'red' || column.negativeStyle === 'parens-red')) {
    return '#dc2626';
  }
  return fallback;
}

export function rowBackground(opts: BuildTableOptions, rowIndex: number, cls: 'normal' | 'subtotal' | 'grandtotal'): string {
  if (cls !== 'normal') return opts.tokens.color.surface;
  if (opts.striped === true && rowIndex % 2 === 1) return subtleStripe(opts.tokens);
  return opts.tokens.color.background;
}

function subtleStripe(tokens: ThemeTokens): string {
  const c = parseColor(tokens.color.surface);
  if (!c) return tokens.color.surface;
  return rgbaToCss({ ...c, a: tokens.dark ? 0.34 : 0.55 });
}

function alphaColor(input: string, alpha: number): string {
  const c = parseColor(input);
  if (!c) return input;
  return rgbaToCss({ ...c, a: Math.min(c.a, alpha) });
}

function normalized(value: number, domain: [number, number]): number {
  const [min, max] = domain;
  if (max === min) return 1;
  const t = unlerp(min, max, value);
  return t < 0 ? 0 : t > 1 ? 1 : t;
}
