import { parseColor, rgbaToCss } from '../color';
import { formatValue, formatCountUp } from '../format';
import type { InteractionModel, TooltipRow } from '../interaction/types';
import { resolveValueRef } from '../pivot';
import { paintCanvasText, paintLegendSwatch } from '../render/overlayText';
import type { Surface } from '../render/surface';
import { fontString, measureText } from '../render/text';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, GaugeSpec, ValueRef } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Point, Rect, Size } from '../types';
import { addOverlayText, CHROME_PAD, drawTitleBlock, type LegendEntry, resolveTitle } from './chrome';
import type { RenderContext } from './index';
import { recordCanvasLabel } from '../render/labelLedger';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function valueField(ref: ValueRef): string | null {
  return typeof ref === 'number' ? null : ref.field;
}

function titleText(title: unknown): string | undefined {
  return resolveTitle(title).text;
}

function withAlpha(color: string, alpha: number): string {
  const rgba = parseColor(color);
  return rgba ? rgbaToCss({ ...rgba, a: alpha }) : color;
}

function pointOnArc(cx: number, cy: number, radius: number, angle: number): Point {
  return { x: cx + Math.cos(angle) * radius, y: cy - Math.sin(angle) * radius };
}

function arcPoints(cx: number, cy: number, radius: number, startAngle: number, endAngle: number): Point[] {
  const span = Math.abs(startAngle - endAngle);
  const steps = Math.max(6, Math.ceil(span / (Math.PI / 36)));
  const points: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    points.push(pointOnArc(cx, cy, radius, startAngle + (endAngle - startAngle) * t));
  }
  return points;
}

function strokePoints(
  ctx: CanvasRenderingContext2D,
  pen: RoughPen | null,
  points: readonly Point[],
  color: string,
  width: number,
  cap: CanvasLineCap = 'butt',
): void {
  if (points.length < 2) return;
  if (pen) {
    pen.polyline(points, { stroke: color, strokeWidth: width });
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.restore();
}

function drawCenteredMessage(surface: Surface, tokens: ThemeTokens, rect: Rect, text: string): void {
  addOverlayText(surface, tokens, {
    left: rect.x,
    top: rect.y + Math.max(CHROME_PAD.top, rect.height / 2 - tokens.font.size.small / 2),
    width: rect.width,
    text,
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    align: 'center',
  });
}

const LEGEND_SWATCH = 11;

/** Horizontal footprint of the legend column (swatch + gap + widest label). */
function measureLegendWidth(entries: readonly LegendEntry[], font: string): number {
  let maxLabel = 0;
  for (const e of entries) maxLabel = Math.max(maxLabel, measureText(e.label, font).width);
  return Math.ceil(LEGEND_SWATCH + 6 + maxLabel + 4);
}

/**
 * Draw a compact vertical legend anchored to the top-right of `area` (swatch +
 * label per row). Mirrors the DOM/headless split used by `drawCategoricalLegend`
 * but top-aligned to match the gauge's "value left, legend right" layout.
 */
function drawGaugeLegend(surface: Surface, tokens: ThemeTokens, area: Rect, entries: readonly LegendEntry[]): void {
  if (entries.length === 0) return;
  const labelSize = tokens.font.size.small;
  const rowH = Math.round(labelSize * 1.7);
  const font = fontString(labelSize, tokens.font.family, tokens.font.weight.normal);
  const colW = measureLegendWidth(entries, font);
  const x = area.x + area.width - colW;
  let y = area.y;
  for (let i = 0; i < entries.length; i++) {
    recordCanvasLabel(surface.labels, {
      x: x + LEGEND_SWATCH + 6, y: area.y + i * rowH + rowH / 2, text: entries[i].label,
      font, color: tokens.color.text, size: labelSize, baseline: 'middle',
    }, { role: 'legend', background: surface.evidence?.background, path: '/legend' });
  }

  if (surface.headless) {
    const ctx = surface.marks.ctx;
    for (const e of entries) {
      const midY = y + rowH / 2;
      paintLegendSwatch(ctx, x, midY, 'square', e.color, LEGEND_SWATCH);
      paintCanvasText(ctx, {
        x: x + LEGEND_SWATCH + 6,
        y: midY,
        text: e.label,
        font,
        color: tokens.color.text,
        size: labelSize,
        baseline: 'middle',
      });
      y += rowH;
    }
    return;
  }

  for (const e of entries) {
    const row = document.createElement('div');
    row.style.position = 'absolute';
    row.style.left = `${x}px`;
    row.style.top = `${y}px`;
    row.style.display = 'flex';
    row.style.alignItems = 'center';
    row.style.gap = '6px';
    row.style.pointerEvents = 'none';
    const swatch = document.createElement('span');
    swatch.style.flex = '0 0 auto';
    swatch.style.width = `${LEGEND_SWATCH}px`;
    swatch.style.height = `${LEGEND_SWATCH}px`;
    swatch.style.borderRadius = '2px';
    swatch.style.background = e.color;
    const label = document.createElement('span');
    label.textContent = e.label;
    label.style.font = font;
    label.style.color = tokens.color.text;
    label.style.whiteSpace = 'nowrap';
    row.appendChild(swatch);
    row.appendChild(label);
    surface.overlay.appendChild(row);
    y += rowH;
  }
}

/**
 * The fill color for the value arc: the color of the qualitative band the value
 * lands in (traffic-light style) when `bands` are set, else the accent.
 */
function bandFillColor(gauge: GaugeSpec, value: number, tokens: ThemeTokens, accent: string): string {
  const bands = gauge.bands;
  if (!bands?.length) return accent;
  const palette = tokens.color.palette;
  for (let i = 0; i < bands.length; i++) {
    if (value <= bands[i].to) return bands[i].color ?? palette[i % palette.length] ?? accent;
  }
  const last = bands.length - 1;
  return bands[last].color ?? palette[last % palette.length] ?? accent;
}

export function drawGauge(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  const gauge = spec as GaugeSpec;
  surface.evidence?.begin(typeof gauge.value === 'number' ? 'literal' : 'aggregate');
  if (typeof gauge.value === 'number') surface.evidence?.data(0, 'literal');
  const ctx = surface.marks.ctx;
  const content = drawTitleBlock(surface, tokens, size, gauge.title);
  const data = gauge.data ?? [];
  const value = resolveValueRef(gauge.value, data);
  const target = resolveValueRef(gauge.target, data);
  const compare = resolveValueRef(gauge.compare, data);
  const min = gauge.min ?? 0;
  const max = gauge.max;

  if (
    value == null ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    max <= min ||
    content.width <= 0 ||
    content.height <= 0
  ) {
    drawCenteredMessage(surface, tokens, content, 'No value');
    return;
  }

  const sketch = resolveSketch(spec);
  const pen = sketch ? new RoughPen(ctx, sketch) : null;

  const accent = tokens.color.palette[0] ?? tokens.color.accent;
  const fill = bandFillColor(gauge, value, tokens, accent);
  // A light neutral track reads as "the full scale / target". On dark themes the
  // hairline border blends into the background, so lift a muted gray instead.
  const track = tokens.dark ? withAlpha(tokens.color.textMuted, 0.3) : tokens.color.border;
  const compareColor = tokens.color.textMuted;
  // Color of the target threshold marker (a crisp line crossing the band). Hoisted
  // so the legend's "Target" swatch matches the marker when a threshold is set.
  const markColor = tokens.dark ? withAlpha('#ffffff', 0.92) : withAlpha(tokens.color.text, 0.82);
  // The in-scale target threshold value (or null when unset/out of range) — the
  // legend swatch and the marker itself share this so they never disagree.
  const targetMark = target != null && target >= min && target <= max ? target : null;

  const valueText = formatValue(value, gauge.format);
  const caption = gauge.label ?? titleText(gauge.title) ?? valueField(gauge.value) ?? 'Value';
  const captionSize = tokens.font.size.small;
  const captionReserve = captionSize + 16;

  // Legend (top-right). Reserving a right column shifts the dial left, giving the
  // mock's "big value under the arc, legend in the empty top-right" layout.
  const showLegend = gauge.legend ?? compare != null;
  const legendEntries: LegendEntry[] = [];
  if (showLegend) {
    legendEntries.push({ label: gauge.valueLabel ?? 'Actual', color: fill, symbol: 'square' });
    if (compare != null) {
      legendEntries.push({ label: gauge.compareLabel ?? 'Prior period', color: compareColor, symbol: 'square' });
    }
    // "Target" points at the threshold marker when one is set, else at the track
    // (the full-scale goal, matching the mock's plain radial-progress legend).
    legendEntries.push({ label: gauge.trackLabel ?? 'Target', color: targetMark != null ? markColor : track, symbol: 'square' });
  }
  const legendFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  const legendW = legendEntries.length ? measureLegendWidth(legendEntries, legendFont) + 12 : 0;

  const dialW = Math.max(40, content.width - legendW);
  // The painted semicircle spans `radius + trackWidth/2` (plus a small target-marker
  // overhang) on each side of the center, so size the radius to fit BOTH the dial
  // width and the available height at any aspect ratio — otherwise a wide/short gauge
  // clips its arc at the left/right edges once the outer padding is 0.
  const availH = Math.max(0, content.height - captionReserve);
  const provR = Math.max(18, Math.min(dialW / 2, availH));
  const trackWidth = clamp(provR * 0.17, 14, 54);
  const edgeGuard = trackWidth / 2 + clamp(trackWidth * 0.3, 4, 10) + 1;
  const radius = Math.max(18, Math.min(provR, dialW / 2 - edgeGuard, availH - edgeGuard));
  const cx = content.x + dialW / 2;
  const blockH = radius + trackWidth / 2 + captionReserve;
  const topMargin = Math.max(0, (content.height - blockH) / 2);
  const cy = content.y + topMargin + radius + trackWidth / 2;

  const toAngle = (v: number): number => Math.PI - clamp((v - min) / (max - min), 0, 1) * Math.PI;
  // The value fill and readout sweep from `from` to `value` as `sweepProgress`
  // climbs 0→1: on entrance `from` is `min` (fills from empty); on a data update
  // the runtime passes the previous value so the arc animates between the two.
  const sweepT = context?.sweepProgress ?? 1;
  const from = context?.valueFrom ?? min;
  const displayValue = from + (value - from) * sweepT;
  const shownText = formatCountUp(displayValue, value, gauge.format);
  const valueAngle = toAngle(displayValue);

  // 1) Full track ("Target").
  strokePoints(ctx, pen, arcPoints(cx, cy, radius, Math.PI, 0), track, trackWidth);
  // 2) Value fill ("Actual") drawn over the track from the start to the value.
  if (valueAngle < Math.PI) {
    strokePoints(ctx, pen, arcPoints(cx, cy, radius, Math.PI, valueAngle), fill, trackWidth);
  }
  // 3) Comparison ("Prior period") — a thinner concentric arc just inside the track.
  if (compare != null) {
    const innerWidth = clamp(trackWidth * 0.42, 6, 22);
    const innerRadius = Math.max(radius * 0.35, radius - trackWidth / 2 - 2 - innerWidth / 2);
    // Tween the compare arc from its previous value on data update (compareFrom),
    // mirroring the value arc, instead of always re-sweeping from `min`.
    const compareFrom = context?.compareFrom ?? min;
    const displayCompare = compareFrom + (compare - compareFrom) * sweepT;
    const compareAngle = toAngle(displayCompare);
    if (compareAngle < Math.PI) {
      strokePoints(ctx, pen, arcPoints(cx, cy, innerRadius, Math.PI, compareAngle), compareColor, innerWidth);
    }
  }
  // 4) Target threshold — a clear marker crossing the band (a thin radial notch that
  // overhangs both edges), so a goal line reads at a glance without a full needle.
  if (targetMark != null) {
    const a = toAngle(targetMark);
    const overhang = clamp(trackWidth * 0.3, 4, 10);
    const outer = pointOnArc(cx, cy, radius + trackWidth / 2 + overhang, a);
    const inner = pointOnArc(cx, cy, radius - trackWidth / 2 - overhang, a);
    strokePoints(ctx, pen, [outer, inner], markColor, 3, 'round');
  }

  if (legendEntries.length) {
    drawGaugeLegend(surface, tokens, { x: content.x, y: content.y, width: content.width, height: content.height }, legendEntries);
  }

  // Big value readout centered inside the semicircle; caption just below the diameter.
  const valueSize = clamp(radius * 0.5, 22, 72);
  surface.evidence?.mark('value', content.x, cy - radius - trackWidth / 2, dialW,
    radius + trackWidth / 2 + valueSize / 2, valueAngle < Math.PI ? fill : tokens.color.text);
  addOverlayText(surface, tokens, {
    left: content.x,
    top: cy - radius * 0.32 - valueSize / 2,
    width: dialW,
    text: shownText,
    color: tokens.color.text,
    size: valueSize,
    weight: tokens.font.weight.bold,
    align: 'center',
    background: surface.evidence?.background,
    path: '/value',
  });
  addOverlayText(surface, tokens, {
    left: content.x,
    top: cy + 8,
    width: dialW,
    text: caption,
    color: tokens.color.textMuted,
    size: captionSize,
    align: 'center',
    background: surface.evidence?.background,
    path: '/label',
  });

  const hitTest = (px: number, py: number) => {
    const withinDial =
      px >= cx - radius - trackWidth &&
      px <= cx + radius + trackWidth &&
      py >= cy - radius - trackWidth &&
      py <= cy + captionReserve + 4;
    if (!withinDial) return null;
    const rows: TooltipRow[] = [{ label: gauge.valueLabel ?? 'value', value: valueText }];
    if (compare != null) {
      rows.push({ label: gauge.compareLabel ?? 'prior period', value: formatValue(compare, gauge.format), muted: true });
    }
    if (target != null) rows.push({ label: 'target', value: formatValue(target, gauge.format), muted: true });
    return {
      key: 'value',
      anchorX: px,
      anchorY: py,
      content: { title: caption, rows },
    };
  };

  return {
    region: { x: content.x, y: content.y, width: content.width, height: content.height },
    hitTest,
    pick: () => null,
  };
}
