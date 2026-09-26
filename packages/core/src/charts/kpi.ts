/**
 * KPI — the value tile, and the only single-number visual. It spans the full
 * range from a bare "card" (one big centered number + optional caption) to a
 * full scorecard: add a `delta` for an ▲/▼ indicator, a `sparkline` for an
 * inline trend (with min/max/last markers), and `comparisons` for a stack of
 * `BU ▼ -2% : -268` rows beneath a divider. It also honours a horizontal
 * `align`, a `label` placed `above`/`below`, a `unit` suffix, and a value
 * `color`.
 *
 * Two render paths share one geometry: a crisp HTML overlay in the browser and
 * a headless canvas painter for PNG/report output; both honour `framed`
 * (dashboard cell) and `sketch` (hand-drawn).
 */

import { formatNumber, formatValue, formatCountUp } from '../format';
import { resolveValueRef } from '../pivot';
import type { Surface } from '../render/surface';
import { getDevicePixelRatio } from '../render/env';
import { RoughPen } from '../rough';
import { resolveSketch, type ResolvedSketch } from '../spec/sketch';
import type { ChartSpec, KpiComparison, KpiSpec, ValueRef } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Point, Rect, Size } from '../types';
import { accessor, extentOf, toNumber } from '../util/data';
import { lerp, unlerp } from '../util/math';
import { CHROME_PAD, drawTitleBlock } from './chrome';
import { ellipsize, fontString, measureText } from '../render/text';
import { paintCanvasText, type CanvasTextCmd } from '../render/overlayText';
import { recordCanvasLabel, recordDomLabels } from '../render/labelLedger';
import type { RenderContext } from './index';
import { nextDomId } from './domIds';

const SVG_NS = 'http://www.w3.org/2000/svg';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function valueField(ref: ValueRef): string | null {
  return typeof ref === 'number' ? null : ref.field;
}

/** Signed, formatted delta for the primary indicator (always shows +/-). */
export function formatDelta(delta: number, specFormat?: string): string {
  const sign = delta >= 0 ? '+' : '-';
  const abs = Math.abs(delta);
  if (specFormat) return sign + formatValue(abs, specFormat);
  if (abs <= 1) return sign + formatNumber(abs, '.1%');
  return sign + formatNumber(abs, ',.0f');
}

function flexAlign(align: KpiSpec['align']): string {
  return align === 'start' ? 'flex-start' : align === 'end' ? 'flex-end' : 'center';
}

function textAlignOf(align: KpiSpec['align']): CanvasTextAlign {
  return align === 'start' ? 'left' : align === 'end' ? 'right' : 'center';
}

function statusTextColor(positive: boolean, tokens: ThemeTokens): string {
  if (tokens.dark) return positive ? tokens.color.positive : tokens.color.negative;
  return positive ? '#15803d' : '#b91c1c';
}

function cardRectFor(surface: Surface, tokens: ThemeTokens, size: Size, spec: KpiSpec): Rect {
  if (spec.title) return drawTitleBlock(surface, tokens, size, spec.title);
  return {
    x: CHROME_PAD.left,
    y: CHROME_PAD.top,
    width: Math.max(0, size.width - CHROME_PAD.left - CHROME_PAD.right),
    height: Math.max(0, size.height - CHROME_PAD.top - CHROME_PAD.bottom),
  };
}

/**
 * Value font size: as large as the tile comfortably allows, shrinking to fit
 * long numbers. `unit` widens the effective text; a "rich" tile (delta /
 * sparkline / comparisons) uses a gentler cap so the number shares the space.
 */
function valueFontSize(
  rect: Rect,
  contentWidth: number,
  valueText: string,
  unit: string | undefined,
  isRich: boolean,
  tokens: ThemeTokens,
): number {
  const effectiveLen = valueText.length + (unit ? unit.length * 0.5 + 0.4 : 0);
  const sizeByCard = Math.min(rect.width, rect.height) * (isRich ? 0.17 : 0.28);
  const sizeByText = contentWidth / Math.max(1, effectiveLen * 0.58);
  const lo = isRich ? 22 : 26;
  const hi = isRich ? 52 : 76;
  let size = clamp(Math.min(sizeByCard, sizeByText), lo, hi);
  const minimum = Math.min(size, Math.max(18, tokens.font.size.base));
  for (let pass = 0; pass < 4; pass++) {
    const width = measureText(valueText, fontString(size, tokens.font.family, tokens.font.weight.bold)).width +
      (unit ? measureText(unit, fontString(unitFontSize(size), tokens.font.family, tokens.font.weight.medium)).width + size * 0.12 : 0);
    if (width <= contentWidth || size <= minimum) break;
    size = Math.max(minimum, size * contentWidth / width);
  }
  return size;
}

function unitFontSize(valueSize: number): number {
  return Math.max(12, valueSize * 0.46);
}

function sparklineField(spec: KpiSpec): string | null {
  if (!spec.sparkline) return null;
  if (typeof spec.sparkline === 'object') return spec.sparkline.field ?? valueField(spec.value);
  return valueField(spec.value);
}

function sparklineMarkers(spec: KpiSpec): boolean {
  return typeof spec.sparkline === 'object' ? spec.sparkline.markers !== false : true;
}

function sparklineValues(data: readonly Datum[], field: string): number[] {
  const read = accessor(field);
  const values: number[] = [];
  for (const d of data) {
    const n = toNumber(read(d));
    if (!Number.isNaN(n) && Number.isFinite(n)) values.push(n);
  }
  return values;
}

/** The resolved sparkline series for a KPI spec (empty when it has no sparkline). */
export function kpiSparklineSeries(spec: KpiSpec, data: readonly Datum[]): number[] {
  const field = sparklineField(spec);
  return field ? sparklineValues(data, field) : [];
}

/**
 * Interpolate the sparkline toward its final shape for the count-up animation so
 * the trend line *morphs* into place instead of snapping (or wiping, which reads
 * as distracting). On a data update the previous series (`from`) is known, so we
 * tween point-by-point from the old shape to the new one; on entrance (or when the
 * length changes) we unfold from a flat baseline at the first point. A static or
 * headless draw (no `progress`) returns the final series unchanged.
 */
function morphSparkline(to: number[], from: number[] | undefined, progress: number | undefined): number[] {
  if (progress == null || progress >= 1 || to.length === 0) return to;
  const t = progress;
  if (from && from.length === to.length) return to.map((v, i) => lerp(from[i], v, t));
  const base = to[0];
  return to.map((v) => lerp(base, v, t));
}

/** A resolved comparison row: caption + colored `▲ 2% : 295` text. */
interface ResolvedComparison {
  label: string;
  text: string;
  positive: boolean;
}

function resolveComparison(
  cmp: KpiComparison,
  data: readonly Datum[],
  parentFormat: string | undefined,
): ResolvedComparison | null {
  const delta = resolveValueRef(cmp.delta, data);
  if (delta == null || !Number.isFinite(delta)) return null;
  const rawPositive = delta >= 0;
  const tri = rawPositive ? '▲' : '▼';
  let text = `${tri} ${formatValue(delta, cmp.format ?? '.0%')}`;
  if (cmp.amount !== undefined) {
    const amount = resolveValueRef(cmp.amount, data);
    if (amount != null && Number.isFinite(amount)) text += ` : ${formatValue(amount, cmp.amountFormat ?? parentFormat ?? ',.0f')}`;
  }
  return { label: cmp.label, text, positive: cmp.invert ? !rawPositive : rawPositive };
}

// --- Shared geometry -------------------------------------------------------

interface KpiGeometry {
  left: number;
  contentWidth: number;
  labelSize: number;
  labelY: number; // top; -1 when absent
  valueY: number; // top of the value line
  valueH: number;
  deltaSize: number;
  deltaY: number; // top; -1 when absent
  spark: Rect | null;
  compSize: number;
  compRowH: number;
  dividerY: number; // -1 when absent
  compStartY: number; // top of the first comparison row; -1 when absent
}

interface LayoutFlags {
  hasLabel: boolean;
  labelAbove: boolean;
  hasDelta: boolean;
  hasSparkline: boolean;
  compCount: number;
  valueSize: number;
}

/** Compute absolute (rect-origin) positions for every row of the tile. */
function layoutKpi(rect: Rect, tokens: ThemeTokens, framed: boolean, f: LayoutFlags): KpiGeometry {
  const font = tokens.font;
  const pad = framed ? 0 : tokens.spacing.lg;
  const left = rect.x + pad;
  const contentWidth = Math.max(1, rect.width - pad * 2);
  const availTop = rect.y + pad;
  const availH = Math.max(0, rect.height - pad * 2);

  const labelSize = Math.round(clamp(f.valueSize * 0.4, font.size.small, font.size.title));
  const labelH = f.hasLabel ? Math.round(labelSize * 1.35) : 0;
  const valueH = Math.round(f.valueSize * 1.06);
  const deltaSize = font.size.large;
  const deltaH = f.hasDelta ? Math.round(deltaSize * 1.5) : 0;
  const compSize = font.size.large;
  const compRowH = Math.round(compSize * 1.55);

  const gapLabel = Math.round(labelSize * 1.1);
  const gapDelta = f.hasDelta ? Math.max(tokens.spacing.xs, Math.round(f.valueSize * 0.22)) : 0;
  const gapSpark = tokens.spacing.sm;
  const dividerPad = tokens.spacing.sm;

  const headerH =
    (f.hasLabel && f.labelAbove ? labelH + gapLabel : 0) +
    valueH +
    (f.hasLabel && !f.labelAbove ? gapLabel + labelH : 0) +
    (f.hasDelta ? gapDelta + deltaH : 0);
  const footerH = f.compCount > 0 ? dividerPad + 1 + dividerPad + f.compCount * compRowH : 0;

  let headerTop: number;
  let footerTop: number;
  let spark: Rect | null = null;

  if (f.hasSparkline) {
    headerTop = availTop;
    footerTop = availTop + availH - footerH;
    const sparkTop = headerTop + headerH + gapSpark;
    const sparkBottom = footerTop - (footerH > 0 ? gapSpark : 0);
    spark = { x: left, y: sparkTop, width: contentWidth, height: Math.max(24, sparkBottom - sparkTop) };
  } else {
    const groupH = headerH + (footerH > 0 ? tokens.spacing.md + footerH : 0);
    headerTop = availTop + Math.max(0, (availH - groupH) / 2);
    footerTop = headerTop + headerH + (footerH > 0 ? tokens.spacing.md : 0);
  }

  let y = headerTop;
  let labelY = -1;
  if (f.hasLabel && f.labelAbove) {
    labelY = y;
    y += labelH + gapLabel;
  }
  const valueY = y;
  y += valueH;
  if (f.hasLabel && !f.labelAbove) {
    y += gapLabel;
    labelY = y;
    y += labelH;
  }
  let deltaY = -1;
  if (f.hasDelta) {
    y += gapDelta;
    deltaY = y;
  }

  let dividerY = -1;
  let compStartY = -1;
  if (f.compCount > 0) {
    dividerY = footerTop + dividerPad;
    compStartY = dividerY + 1 + dividerPad;
  }

  return {
    left,
    contentWidth,
    labelSize,
    labelY,
    valueY,
    valueH,
    deltaSize,
    deltaY,
    spark,
    compSize,
    compRowH,
    dividerY,
    compStartY,
  };
}

// --- Sparkline markers -----------------------------------------------------

interface SparkMarker {
  x: number;
  y: number;
  r: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
}

/** min → red dot, max → green dot, last → hollow ring (colored if it is the extreme). */
function sparkMarkers(
  values: readonly number[],
  xAt: (i: number) => number,
  yAt: (v: number) => number,
  r: number,
  tokens: ThemeTokens,
): SparkMarker[] {
  const n = values.length;
  if (n < 2) return [];
  let minIdx = 0;
  let maxIdx = 0;
  for (let i = 1; i < n; i++) {
    if ((values[i] as number) < (values[minIdx] as number)) minIdx = i;
    if ((values[i] as number) > (values[maxIdx] as number)) maxIdx = i;
  }
  const lastIdx = n - 1;
  const out: SparkMarker[] = [];
  if (maxIdx !== lastIdx) out.push({ x: xAt(maxIdx), y: yAt(values[maxIdx] as number), r, fill: tokens.color.positive });
  if (minIdx !== lastIdx) out.push({ x: xAt(minIdx), y: yAt(values[minIdx] as number), r, fill: tokens.color.negative });
  const lastStroke =
    lastIdx === maxIdx ? tokens.color.positive : lastIdx === minIdx ? tokens.color.negative : tokens.color.text;
  out.push({
    x: xAt(lastIdx),
    y: yAt(values[lastIdx] as number),
    r,
    fill: tokens.color.surface,
    stroke: lastStroke,
    strokeWidth: 1.75,
  });
  return out;
}

/** Shared normalized mapping for a sparkline within a (width × height) box. */
function sparkScales(
  values: readonly number[],
  width: number,
  height: number,
  markers: boolean,
): { xAt: (i: number) => number; yAt: (v: number) => number; r: number } {
  const n = values.length;
  const r = clamp(Math.min(height, 40) * 0.12, 2.5, 4);
  const padX = markers ? r + 1 : 1.75;
  const padY = markers ? r + 1 : 1.75;
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);
  const [min, max] = extentOf(values) ?? [0, 0];
  const xAt = (i: number): number => (n === 1 ? width / 2 : padX + (i / (n - 1)) * innerW);
  const yAt = (v: number): number => padY + (1 - (max === min ? 0.5 : unlerp(min, max, v))) * innerH;
  return { xAt, yAt, r };
}

/** Inline SVG sparkline (soft gradient area + neutral line + colored markers). */
function buildSparkline(
  tokens: ThemeTokens,
  width: number,
  height: number,
  values: readonly number[],
  markers: boolean,
  owner?: object,
): SVGSVGElement | null {
  if (values.length === 0 || width <= 0 || height <= 0) return null;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.style.display = 'block';
  svg.style.overflow = 'visible';

  const stroke = 1.75;
  const line = tokens.color.textMuted;
  const { xAt, yAt, r } = sparkScales(values, width, height, markers);
  const n = values.length;

  if (n === 1) {
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', String(width / 2));
    dot.setAttribute('cy', String(yAt(values[0] as number)));
    dot.setAttribute('r', '2.5');
    dot.setAttribute('fill', tokens.color.accent);
    svg.appendChild(dot);
    return svg;
  }

  let lineD = '';
  for (let i = 0; i < n; i++) lineD += `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(2)} ${yAt(values[i] as number).toFixed(2)}`;
  const areaD = `${lineD}L${xAt(n - 1).toFixed(2)} ${height}L${xAt(0).toFixed(2)} ${height}Z`;

  const gradId = nextDomId('spark', owner);
  const defs = document.createElementNS(SVG_NS, 'defs');
  const grad = document.createElementNS(SVG_NS, 'linearGradient');
  grad.setAttribute('id', gradId);
  grad.setAttribute('x1', '0');
  grad.setAttribute('y1', '0');
  grad.setAttribute('x2', '0');
  grad.setAttribute('y2', '1');
  const stopTop = document.createElementNS(SVG_NS, 'stop');
  stopTop.setAttribute('offset', '0');
  stopTop.setAttribute('stop-color', line);
  stopTop.setAttribute('stop-opacity', '0.18');
  const stopBottom = document.createElementNS(SVG_NS, 'stop');
  stopBottom.setAttribute('offset', '1');
  stopBottom.setAttribute('stop-color', line);
  stopBottom.setAttribute('stop-opacity', '0');
  grad.appendChild(stopTop);
  grad.appendChild(stopBottom);
  defs.appendChild(grad);
  svg.appendChild(defs);

  const area = document.createElementNS(SVG_NS, 'path');
  area.setAttribute('d', areaD);
  area.setAttribute('fill', `url(#${gradId})`);
  svg.appendChild(area);

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', lineD);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', line);
  path.setAttribute('stroke-width', String(stroke));
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('stroke-linecap', 'round');
  svg.appendChild(path);

  if (markers) {
    for (const m of sparkMarkers(values, xAt, yAt, r, tokens)) {
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('cx', m.x.toFixed(2));
      c.setAttribute('cy', m.y.toFixed(2));
      c.setAttribute('r', String(m.r));
      c.setAttribute('fill', m.fill ?? 'none');
      if (m.stroke) {
        c.setAttribute('stroke', m.stroke);
        c.setAttribute('stroke-width', String(m.strokeWidth ?? 1.75));
      }
      svg.appendChild(c);
    }
  }

  return svg;
}

/** Draw the small marker dots/ring onto a 2D context (headless + sketch DOM). */
function paintSparkMarkers(
  ctx: CanvasRenderingContext2D,
  values: readonly number[],
  xAt: (i: number) => number,
  yAt: (v: number) => number,
  r: number,
  tokens: ThemeTokens,
): void {
  for (const m of sparkMarkers(values, xAt, yAt, r, tokens)) {
    ctx.beginPath();
    ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
    if (m.fill) {
      ctx.fillStyle = m.fill;
      ctx.fill();
    }
    if (m.stroke) {
      ctx.lineWidth = m.strokeWidth ?? 1.75;
      ctx.strokeStyle = m.stroke;
      ctx.stroke();
    }
  }
}

/** Hand-drawn sparkline: the same geometry rendered through the rough engine. */
function buildSparklineCanvas(
  tokens: ThemeTokens,
  width: number,
  height: number,
  values: readonly number[],
  markers: boolean,
  sketch: ResolvedSketch,
): HTMLCanvasElement | null {
  if (values.length === 0 || width <= 0 || height <= 0) return null;

  const dpr = getDevicePixelRatio();
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.style.display = 'block';
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(dpr, dpr);

  const { xAt, yAt, r } = sparkScales(values, width, height, markers);
  const n = values.length;
  const pen = new RoughPen(ctx, sketch);
  if (n === 1) {
    pen.circle(width / 2, yAt(values[0] as number), 2.5, { fill: tokens.color.accent });
    return canvas;
  }
  const points: Point[] = values.map((v, i) => ({ x: xAt(i), y: yAt(v) }));
  pen.trendStroke(points, { stroke: tokens.color.textMuted, strokeWidth: 1.75 });
  if (markers) paintSparkMarkers(ctx, values, xAt, yAt, r, tokens);
  return canvas;
}

/** Stroke a sparkline (line + gradient area + markers) onto the marks context. */
function paintSparklineCanvas(
  ctx: CanvasRenderingContext2D,
  tokens: ThemeTokens,
  box: Rect,
  values: readonly number[],
  markers: boolean,
): void {
  if (values.length === 0 || box.width <= 0 || box.height <= 0) return;
  const { xAt: xAt0, yAt: yAt0, r } = sparkScales(values, box.width, box.height, markers);
  const xAt = (i: number): number => box.x + xAt0(i);
  const yAt = (v: number): number => box.y + yAt0(v);
  const n = values.length;
  ctx.save();
  if (n === 1) {
    ctx.beginPath();
    ctx.arc(xAt(0), yAt(values[0] as number), 2.5, 0, Math.PI * 2);
    ctx.fillStyle = tokens.color.accent;
    ctx.fill();
    ctx.restore();
    return;
  }

  // Soft flat area under the line (the DOM/SVG path uses a true gradient; a flat
  // low-alpha fill reads the same at sparkline scale).
  ctx.globalAlpha = 0.16;
  ctx.beginPath();
  ctx.moveTo(xAt(0), yAt(values[0] as number));
  for (let i = 1; i < n; i++) ctx.lineTo(xAt(i), yAt(values[i] as number));
  ctx.lineTo(xAt(n - 1), box.y + box.height);
  ctx.lineTo(xAt(0), box.y + box.height);
  ctx.closePath();
  ctx.fillStyle = tokens.color.textMuted;
  ctx.fill();
  ctx.globalAlpha = 1;

  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const px = xAt(i);
    const py = yAt(values[i] as number);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = tokens.color.textMuted;
  ctx.lineWidth = 1.75;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();

  if (markers) paintSparkMarkers(ctx, values, xAt, yAt, r, tokens);
  ctx.restore();
}

// --- Renderer --------------------------------------------------------------

export function drawKpi(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): void {
  const kpi = spec as KpiSpec;
  surface.evidence?.begin(typeof kpi.value === 'number' ? 'literal' : 'aggregate');
  if (typeof kpi.value === 'number') surface.evidence?.data(0, 'literal');
  const data = kpi.data ?? [];
  const resolvedValue = resolveValueRef(kpi.value, data);
  const resolvedDelta = resolveValueRef(kpi.delta, data);
  const value = resolvedValue != null && Number.isFinite(resolvedValue) ? resolvedValue : null;
  const delta = resolvedDelta != null && Number.isFinite(resolvedDelta) ? resolvedDelta : null;
  const sparkField = sparklineField(kpi);
  const sparkValues = sparkField ? sparklineValues(data, sparkField) : [];
  const hasSparkline = sparkValues.length > 0;
  const markers = sparklineMarkers(kpi);
  const comparisons =
    kpi.comparisons?.map((c) => resolveComparison(c, data, kpi.format)).filter((c): c is ResolvedComparison => c != null) ??
    [];
  const hasDelta = delta != null;
  const isRich = hasDelta || hasSparkline || comparisons.length > 0;

  const align = kpi.align ?? 'center';
  const labelAbove = kpi.labelPosition === 'above' || (kpi.labelPosition == null && isRich);
  const framed = context?.framed === true;
  const rect = cardRectFor(surface, tokens, size, kpi);

  // Roll the number from `valueFrom` (0 on entrance, previously-displayed value
  // on a data update) to `value`. Size the box from the FINAL text so it never
  // reflows mid-count; only the shown text changes.
  const progress = context?.valueProgress;
  const from = context?.valueFrom != null && Number.isFinite(context.valueFrom) ? context.valueFrom : 0;
  const displayValue =
    value != null && progress != null && progress < 1 ? lerp(from, value, progress) : value;
  // Morph the trend line toward its final shape in step with the count-up (see
  // morphSparkline): a smooth shape tween on data update, an unfold on entrance.
  const displaySparkValues = morphSparkline(sparkValues, context?.sparklineFrom, progress);
  const valueText = value == null ? '—' : formatValue(value, kpi.format);
  const displayText =
    displayValue == null ? '—' : formatCountUp(displayValue, value as number, kpi.format);
  const fromText =
    context?.valueFrom != null && value != null ? formatValue(context.valueFrom, kpi.format) : valueText;
  const sizingText = fromText.length > valueText.length ? fromText : valueText;

  const pad = framed ? 0 : tokens.spacing.lg;
  const contentWidth = Math.max(1, rect.width - pad * 2);
  const valueSize = valueFontSize(rect, contentWidth, sizingText, kpi.unit, isRich, tokens);
  const unitBudget = kpi.unit ? Math.min(contentWidth * 0.4,
    measureText(kpi.unit, fontString(unitFontSize(valueSize), tokens.font.family, tokens.font.weight.medium)).width) : 0;
  const unitGap = kpi.unit ? valueSize * 0.12 : 0;
  const numberBudget = Math.max(0, contentWidth - unitBudget - unitGap);
  const fittedDisplay = ellipsize(displayText, numberBudget, fontString(valueSize, tokens.font.family, tokens.font.weight.bold));
  const fittedUnit = kpi.unit ? ellipsize(kpi.unit, unitBudget, fontString(unitFontSize(valueSize), tokens.font.family, tokens.font.weight.medium)) : '';

  const geom = layoutKpi(rect, tokens, framed, {
    hasLabel: !!kpi.label,
    labelAbove,
    hasDelta,
    hasSparkline,
    compCount: comparisons.length,
    valueSize,
  });
  const recordPrimaryValue = (box?: Rect): void => {
    if (value == null || !Number.isFinite(value)) return;
    const width = measureText(fittedDisplay, fontString(valueSize, tokens.font.family, tokens.font.weight.bold)).width;
    const totalWidth = width + unitGap + measureText(fittedUnit, fontString(unitFontSize(valueSize), tokens.font.family, tokens.font.weight.medium)).width;
    const x = align === 'start' ? geom.left : align === 'end' ? geom.left + geom.contentWidth - totalWidth :
      geom.left + (geom.contentWidth - totalWidth) / 2;
    surface.evidence?.mark('value', box?.x ?? x, box?.y ?? geom.valueY, box?.width ?? width, box?.height ?? geom.valueH,
      kpi.color ?? tokens.color.text, 1,
      surface.headless ? undefined : rect);
  };
  recordPrimaryValue();

  const sketch = resolveSketch(spec);

  if (surface.headless) {
    drawKpiCanvas(surface, kpi, tokens, {
      align,
      valueSize,
      displayText,
      numberBudget,
      unitBudget,
      delta,
      comparisons,
      sparkValues: displaySparkValues,
      markers,
      geom,
    });
    return;
  }

  renderKpiDom(surface, kpi, tokens, size, {
    ...{
      align,
      valueSize,
      displayText,
      numberBudget,
      unitBudget,
      delta,
      comparisons,
      sparkValues: displaySparkValues,
      markers,
      geom,
    },
    dataLength: data.length,
    rect,
    sketch,
    recordPrimaryValue,
  });
}

interface KpiDomPaint extends KpiPaint {
  dataLength: number;
  rect: Rect;
  sketch: ResolvedSketch | null;
  recordPrimaryValue(box?: Rect): void;
}

function renderKpiDom(
  surface: Surface,
  kpi: KpiSpec,
  tokens: ThemeTokens,
  size: Size,
  p: KpiDomPaint,
): void {
  const card = document.createElement('div');
  card.style.position = 'absolute';
  card.style.left = `${p.rect.x}px`;
  card.style.top = `${p.rect.y}px`;
  card.style.width = `${p.rect.width}px`;
  card.style.height = `${p.rect.height}px`;
  card.style.boxSizing = 'border-box';
  // No self-drawn background/border: the KPI renders transparently onto the
  // surface like every other visual, so the container (or dashboard cell) owns
  // any card chrome and the tile stays visually consistent.
  card.style.overflow = 'hidden';
  card.style.pointerEvents = 'none';

  const ox = p.rect.x;
  const oy = p.rect.y;
  const addAt = (el: HTMLElement, left: number, top: number, width: number): void => {
    el.style.position = 'absolute';
    el.style.left = `${left - ox}px`;
    el.style.top = `${top - oy}px`;
    el.style.width = `${width}px`;
    card.appendChild(el);
  };

  addKpiLabel(kpi, tokens, p, addAt);
  const num = addKpiValue(kpi, tokens, p, addAt);
  addKpiDelta(kpi, tokens, p, addAt);
  addKpiSparkline(surface, tokens, p, addAt);
  addKpiComparisons(tokens, p, addAt);

  surface.overlay.appendChild(card);
  const titleLabels = surface.labels?.records.filter((label) => label.role === 'title' || label.role === 'subtitle') ?? [];
  surface.collectEvidence = () => {
    const background = kpi.background ?? tokens.color.background;
    surface.evidence?.reset(size, p.dataLength, background);
    surface.evidence?.begin(typeof kpi.value === 'number' ? 'literal' : 'aggregate');
    if (typeof kpi.value === 'number') surface.evidence?.data(0, 'literal');
    const rootRect = surface.root?.getBoundingClientRect();
    if (rootRect && rootRect.width > 0) {
      const numberRect = num.getBoundingClientRect();
      p.recordPrimaryValue({ x: numberRect.left - rootRect.left, y: numberRect.top - rootRect.top,
        width: numberRect.width, height: numberRect.height });
    } else {
      p.recordPrimaryValue();
      surface.evidence?.partial('geometry');
    }
    surface.labels?.clear();
    for (const label of titleLabels) surface.labels?.add(label);
    if (!recordDomLabels(surface.labels, card, { x: rootRect?.left ?? 0, y: rootRect?.top ?? 0 }, background)) {
      surface.evidence?.partial('text');
    }
  };
  surface.collectEvidence();
}

function addKpiLabel(
  kpi: KpiSpec,
  tokens: ThemeTokens,
  p: KpiDomPaint,
  addAt: (el: HTMLElement, left: number, top: number, width: number) => void,
): void {
  const { geom, align } = p;
  if (!kpi.label || geom.labelY < 0) return;
  const el = document.createElement('div');
  el.textContent = kpi.label;
  el.title = kpi.label;
  Object.assign(el.style, {
    color: tokens.color.textMuted,
    fontFamily: tokens.font.family,
    fontSize: `${geom.labelSize}px`,
    fontWeight: String(tokens.font.weight.medium),
    lineHeight: '1.25',
    textAlign: align === 'start' ? 'left' : align === 'end' ? 'right' : 'center',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  } as Partial<CSSStyleDeclaration>);
  addAt(el, geom.left, geom.labelY, geom.contentWidth);
}

function addKpiValue(
  kpi: KpiSpec,
  tokens: ThemeTokens,
  p: KpiDomPaint,
  addAt: (el: HTMLElement, left: number, top: number, width: number) => void,
): HTMLElement {
  const { geom } = p;
  const valueWrap = document.createElement('div');
  valueWrap.style.display = 'flex';
  valueWrap.style.alignItems = 'baseline';
  valueWrap.style.justifyContent = flexAlign(p.align);
  valueWrap.style.gap = '0.12em';
  valueWrap.style.height = `${geom.valueH}px`;
  valueWrap.style.overflow = 'hidden';
  const num = document.createElement('div');
  num.textContent = p.displayText;
  num.title = p.displayText;
  Object.assign(num.style, {
    color: kpi.color ?? tokens.color.text,
    fontFamily: tokens.font.family,
    fontSize: `${p.valueSize}px`,
    fontWeight: String(tokens.font.weight.bold),
    letterSpacing: '-0.03em',
    lineHeight: '1.02',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    maxWidth: `${p.numberBudget}px`,
    minWidth: '0',
  } as Partial<CSSStyleDeclaration>);
  valueWrap.appendChild(num);
  addKpiUnit(kpi, tokens, p, valueWrap);
  addAt(valueWrap, geom.left, geom.valueY, geom.contentWidth);
  return num;
}

function addKpiUnit(kpi: KpiSpec, tokens: ThemeTokens, p: KpiDomPaint, valueWrap: HTMLElement): void {
  if (!kpi.unit) return;
  const unit = document.createElement('div');
  unit.textContent = kpi.unit;
  unit.title = kpi.unit;
  Object.assign(unit.style, {
    color: tokens.color.textMuted,
    fontFamily: tokens.font.family,
    fontSize: `${unitFontSize(p.valueSize)}px`,
    fontWeight: String(tokens.font.weight.medium),
    whiteSpace: 'nowrap',
    flex: '0 0 auto',
    maxWidth: `${p.unitBudget}px`,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  } as Partial<CSSStyleDeclaration>);
  valueWrap.appendChild(unit);
}

function addKpiDelta(
  kpi: KpiSpec,
  tokens: ThemeTokens,
  p: KpiDomPaint,
  addAt: (el: HTMLElement, left: number, top: number, width: number) => void,
): void {
  const { geom, delta, align } = p;
  if (delta == null || geom.deltaY < 0) return;
  const positive = delta >= 0;
  const el = document.createElement('div');
  el.textContent = `${positive ? '▲' : '▼'} ${formatDelta(delta, kpi.format)}`;
  Object.assign(el.style, {
    color: statusTextColor(positive, tokens),
    fontFamily: tokens.font.family,
    fontSize: `${geom.deltaSize}px`,
    fontWeight: String(tokens.font.weight.medium),
    lineHeight: '1.2',
    textAlign: align === 'start' ? 'left' : align === 'end' ? 'right' : 'center',
    whiteSpace: 'nowrap',
  } as Partial<CSSStyleDeclaration>);
  addAt(el, geom.left, geom.deltaY, geom.contentWidth);
}

function addKpiSparkline(
  surface: Surface,
  tokens: ThemeTokens,
  p: KpiDomPaint,
  addAt: (el: HTMLElement, left: number, top: number, width: number) => void,
): void {
  const box = p.geom.spark;
  if (!box) return;
  const node = p.sketch
    ? buildSparklineCanvas(tokens, box.width, box.height, p.sparkValues, p.markers, p.sketch)
    : buildSparkline(tokens, box.width, box.height, p.sparkValues, p.markers, surface);
  if (node) addAt(node as unknown as HTMLElement, box.x, box.y, box.width);
}

function addKpiComparisons(
  tokens: ThemeTokens,
  p: KpiDomPaint,
  addAt: (el: HTMLElement, left: number, top: number, width: number) => void,
): void {
  const { geom } = p;
  if (p.comparisons.length === 0 || geom.dividerY < 0) return;
  const divider = document.createElement('div');
  divider.style.height = '1px';
  divider.style.background = tokens.color.border;
  addAt(divider, geom.left, geom.dividerY, geom.contentWidth);
  p.comparisons.forEach((c, i) => {
    addAt(comparisonRow(tokens, geom, c), geom.left, geom.compStartY + i * geom.compRowH, geom.contentWidth);
  });
}

function comparisonRow(tokens: ThemeTokens, geom: KpiGeometry, c: ResolvedComparison): HTMLDivElement {
  const row = document.createElement('div');
  row.style.display = 'flex';
  row.style.alignItems = 'baseline';
  row.style.gap = '0.5em';
  row.style.height = `${geom.compRowH}px`;
  row.style.overflow = 'hidden';
  row.appendChild(comparisonSpan(tokens, geom, c.label, tokens.color.text, true));
  row.appendChild(comparisonSpan(tokens, geom, c.text, statusTextColor(c.positive, tokens), false));
  return row;
}

function comparisonSpan(
  tokens: ThemeTokens,
  geom: KpiGeometry,
  text: string,
  color: string,
  label: boolean,
): HTMLSpanElement {
  const span = document.createElement('span');
  span.textContent = text;
  span.title = text;
  const base = {
    color,
    fontFamily: tokens.font.family,
    fontSize: `${geom.compSize}px`,
    fontWeight: String(tokens.font.weight.medium),
    whiteSpace: 'nowrap',
  } as Partial<CSSStyleDeclaration>;
  Object.assign(span.style, label ? {
    ...base,
    flex: '0 1 auto',
    maxWidth: '40%',
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  } : {
    ...base,
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  });
  return span;
}

interface KpiPaint {
  align: KpiSpec['align'];
  valueSize: number;
  displayText: string;
  numberBudget: number;
  unitBudget: number;
  delta: number | null;
  comparisons: ResolvedComparison[];
  sparkValues: number[];
  markers: boolean;
  geom: KpiGeometry;
}

/** Paint the KPI as canvas marks (headless, no DOM). Mirrors the DOM layout. */
function drawKpiCanvas(surface: Surface, kpi: KpiSpec, tokens: ThemeTokens, p: KpiPaint): void {
  const ctx = surface.marks.ctx;
  const { geom } = p;
  const paint = (command: CanvasTextCmd, budget = geom.contentWidth, fullText = command.text): void => {
    const fitted = { ...command, text: ellipsize(command.text, budget, command.font) };
    paintCanvasText(ctx, fitted);
    recordCanvasLabel(surface.labels, fitted, { background: surface.evidence?.background, fullText, budget });
    if (!fitted.text && fullText) surface.labels?.omit({ role: 'data-label', reason: 'space', required: true, example: fullText });
  };

  const alignX = (): number =>
    p.align === 'start'
      ? geom.left
      : p.align === 'end'
        ? geom.left + geom.contentWidth
        : geom.left + geom.contentWidth / 2;
  const alignCanvas = textAlignOf(p.align);

  if (kpi.label && geom.labelY >= 0) {
    paint({
      x: alignX(),
      y: geom.labelY,
      text: kpi.label,
      font: fontString(geom.labelSize, tokens.font.family, tokens.font.weight.medium),
      color: tokens.color.textMuted,
      size: geom.labelSize,
      align: alignCanvas,
      baseline: 'top',
    });
  }

  // Value (+ unit sharing a baseline).
  paintKpiCanvasValue(ctx, kpi, tokens, p, paint);

  if (p.delta != null && geom.deltaY >= 0) {
    const positive = p.delta >= 0;
    paint({
      x: alignX(),
      y: geom.deltaY,
      text: `${positive ? '▲' : '▼'} ${formatDelta(p.delta, kpi.format)}`,
      font: fontString(geom.deltaSize, tokens.font.family, tokens.font.weight.medium),
      color: statusTextColor(positive, tokens),
      size: geom.deltaSize,
      align: alignCanvas,
      baseline: 'top',
    });
  }

  if (geom.spark && p.sparkValues.length > 0) {
    paintSparklineCanvas(ctx, tokens, geom.spark, p.sparkValues, p.markers);
  }

  paintKpiCanvasComparisons(ctx, tokens, p, paint);
}

function paintKpiCanvasValue(
  ctx: CanvasRenderingContext2D,
  kpi: KpiSpec,
  tokens: ThemeTokens,
  p: KpiPaint,
  paint: (command: CanvasTextCmd, budget?: number, fullText?: string) => void,
): void {
  const { geom } = p;
  const unitSize = kpi.unit ? unitFontSize(p.valueSize) : 0;
  const numberFont = fontString(p.valueSize, tokens.font.family, tokens.font.weight.bold);
  const unitFont = kpi.unit ? fontString(unitSize, tokens.font.family, tokens.font.weight.medium) : '';
  ctx.save();
  ctx.font = numberFont;
  const displayText = ellipsize(p.displayText, p.numberBudget, numberFont);
  const unitText = kpi.unit ? ellipsize(kpi.unit, p.unitBudget, unitFont) : '';
  const numberW = measureText(displayText, numberFont).width;
  let unitW = 0;
  if (kpi.unit) {
    ctx.font = unitFont;
    unitW = measureText(unitText, unitFont).width;
  }
  ctx.restore();
  const unitGap = kpi.unit ? p.valueSize * 0.12 : 0;
  const totalW = numberW + (kpi.unit ? unitGap + unitW : 0);
  const groupX =
    p.align === 'start'
      ? geom.left
      : p.align === 'end'
        ? geom.left + geom.contentWidth - totalW
        : geom.left + (geom.contentWidth - totalW) / 2;
  const numberY = geom.valueY;
  paint({
    x: groupX,
    y: numberY,
    text: displayText,
    font: numberFont,
    color: kpi.color ?? tokens.color.text,
    size: p.valueSize,
    align: 'left',
    baseline: 'top',
  }, p.numberBudget, p.displayText);
  if (kpi.unit) {
    paint({
      x: groupX + numberW + unitGap,
      y: numberY + Math.max(0, (p.valueSize - unitSize) * 0.52),
      text: unitText,
      font: unitFont,
      color: tokens.color.textMuted,
      size: unitSize,
      align: 'left',
      baseline: 'top',
    }, p.unitBudget, kpi.unit);
  }
}

function paintKpiCanvasComparisons(
  ctx: CanvasRenderingContext2D,
  tokens: ThemeTokens,
  p: KpiPaint,
  paint: (command: CanvasTextCmd, budget?: number, fullText?: string) => void,
): void {
  const { geom } = p;
  if (p.comparisons.length === 0 || geom.dividerY < 0) return;
  ctx.save();
  ctx.fillStyle = tokens.color.border;
  ctx.fillRect(geom.left, geom.dividerY, geom.contentWidth, 1);
  ctx.restore();
  const compFont = fontString(geom.compSize, tokens.font.family, tokens.font.weight.medium);
  const gap = geom.compSize * 0.5;
  p.comparisons.forEach((c, i) => {
    const rowY = geom.compStartY + i * geom.compRowH + geom.compRowH / 2;
    ctx.save();
    ctx.font = compFont;
    const labelBudget = geom.contentWidth * 0.4;
    const labelW = measureText(ellipsize(c.label, labelBudget, compFont), compFont).width;
    ctx.restore();
    paint({
      x: geom.left,
      y: rowY,
      text: c.label,
      font: compFont,
      color: tokens.color.text,
      size: geom.compSize,
      align: 'left',
      baseline: 'middle',
    }, labelBudget);
    paint({
      x: geom.left + labelW + gap,
      y: rowY,
      text: c.text,
      font: compFont,
      color: statusTextColor(c.positive, tokens),
      size: geom.compSize,
      align: 'left',
      baseline: 'middle',
    }, Math.max(0, geom.contentWidth - labelW - gap));
  });
}
