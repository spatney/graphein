import { interpolateRgb, parseColor, rgbaToCss } from '../color';
import { figurePrinter, formatFigure, formatMeasure, formatNumber, formatValue, word } from '../format';
import type { Surface } from '../render/surface';
import { arc } from '../shape';
import { RoughPen } from '../rough';
import { resolveSketch } from '../spec/sketch';
import type { ChartSpec, PieSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Size } from '../types';
import { accessor, toKey, toNumber } from '../util/data';
import { aggregateValues } from '../pivot';
import type { Hover, HoverPaintState, InteractionModel } from '../interaction/types';
import { FOCUS_VEIL, hoverFocusEnabled, paintFocusVeil } from '../interaction/veil';
import type { RenderContext } from './index';
import { clearPieState, interpolatePieSlices, setPieState, type PieSliceState } from './pieState';
import {
  addOverlayText,
  CHROME_PAD,
  drawCategoricalLegend,
  drawTitleBlock, legendTitle,
  type LegendEntry,
} from './chrome';
import { fontString, measureText } from '../render/text';
import { categoryColorOf } from '../runtime/categories';
import { rowsAlpha } from './emphasis';
import { perDraw } from './memo';
import { planPieLabels, type PieLabelContent } from './pieLabels';

const TAU = Math.PI * 2;

interface PieSlice {
  key: string;
  label: string;
  value: number;
  color: string;
  /** Highlight opacity: full when any of the slice's rows is selected. */
  alpha: number;
  /** The raw color-field value backing this slice (for selection identity). */
  category: unknown;
  startAngle: number;
  endAngle: number;
  sourceRows: number;
}

type LegendPosition = 'top' | 'right' | 'bottom' | 'left';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveLegendPosition(spec: PieSpec, width: number, height: number): LegendPosition | null {
  if (spec.legend === false) return null;
  if (spec.legend && typeof spec.legend === 'object' && spec.legend.show === false) return null;

  const requested = spec.legend && typeof spec.legend === 'object' ? spec.legend.position : undefined;
  if (requested === 'top' || requested === 'bottom' || requested === 'right' || requested === 'left') return requested;

  return height > 0 && width / height > 2.2 ? 'bottom' : 'right';
}

function buildSlices(spec: PieSpec, tokens: ThemeTokens, context: RenderContext | undefined): PieSlice[] {
  const { theta, color } = spec.encoding;
  const readTheta = accessor(theta.field);
  const readColor = accessor(color.field);
  const rows = spec.data ?? [];
  const colorOf = categoryColorOf(spec.palette, tokens, color.field, rows, context?.sourceData);
  const op = theta.aggregate ?? 'sum';
  // Counting needs a value to be there, not to be a number.
  const counts = op === 'count' || op === 'countDistinct';

  // Aggregate theta by color category (first-seen order) so repeated categories
  // collapse into one slice — the expected BI behavior for a share chart.
  const order: string[] = [];
  const groups = new Map<string, { category: unknown; values: unknown[]; rows: Datum[] }>();
  for (const row of rows) {
    const raw = readTheta(row);
    const value = counts ? raw : toNumber(raw);
    if (counts ? raw == null : Number.isNaN(value)) continue;
    const category = readColor(row);
    const key = toKey(category);
    let group = groups.get(key);
    if (!group) {
      group = { category, values: [], rows: [] };
      groups.set(key, group);
      order.push(key);
    }
    group.values.push(value);
    group.rows.push(row);
  }

  const raw: Array<Omit<PieSlice, 'startAngle' | 'endAngle'>> = [];
  let total = 0;
  for (const key of order) {
    const group = groups.get(key)!;
    const value = aggregateValues(group.values, op) ?? 0;
    if (!Number.isFinite(value) || value <= 0) continue;
    raw.push({
      key,
      label: formatValue(group.category, color.format) || word('(blank)'),
      value,
      color: colorOf(key),
      alpha: rowsAlpha(context?.emphasis, group.rows),
      category: group.category,
      sourceRows: group.values.length,
    });
    total += value;
  }
  if (spec.sort === 'ascending') raw.sort((a, b) => a.value - b.value);
  else if (spec.sort === 'descending') raw.sort((a, b) => b.value - a.value);

  let angle = 0;
  return raw.map((s, i) => {
    const endAngle = i === raw.length - 1 ? TAU : angle + (s.value / total) * TAU;
    const slice = { ...s, startAngle: angle, endAngle };
    angle = endAngle;
    return slice;
  });
}

function uniqueLegendEntries(slices: readonly PieSlice[]): LegendEntry[] {
  const seen = new Set<string>();
  const entries: LegendEntry[] = [];
  for (const slice of slices) {
    if (seen.has(slice.key)) continue;
    seen.add(slice.key);
    entries.push({ label: slice.label, color: slice.color, symbol: 'square' });
  }
  return entries;
}

function totalOf(slices: readonly PieSlice[]): number {
  return slices.reduce((sum, slice) => sum + slice.value, 0);
}

interface ResolvedPieLabels {
  placement: 'inside' | 'outside' | 'auto';
  content?: PieLabelContent;
  minShare: number;
  connector: 'slice' | 'muted';
}

interface PieFrame {
  area: { x: number; y: number; width: number; height: number };
  slices: PieSlice[];
  labelCfg: ResolvedPieLabels | null;
  labelFont: string;
  legendPosition: LegendPosition | null;
}

interface PieGeometry {
  cx: number;
  cy: number;
  outerRadius: number;
  innerRadius: number;
  total: number;
}

/**
 * Gap and corner rounding shared by the slices and their hover wedge: a
 * parallel-sided gap measured at the outer radius (2px from an 80px radius up,
 * finer on tiny pies; none for a lone slice) and small rounded corners scaled
 * to the ring thickness.
 */
function sliceShape(geometry: PieGeometry, sliceCount: number): { padAngle: number; padRadius: number; cornerRadius: number } {
  const { innerRadius, outerRadius } = geometry;
  const gap = clamp(outerRadius * 0.025, 1, 2);
  return {
    padAngle: sliceCount > 1 && outerRadius > 0 ? gap / outerRadius : 0,
    padRadius: outerRadius,
    cornerRadius: innerRadius > 0 ? Math.min(4, (outerRadius - innerRadius) * 0.12) : Math.min(3, outerRadius * 0.04),
  };
}

/** Normalise `spec.labels` (boolean | PieLabels) into a config, or null to hide. */
function resolvePieLabels(spec: PieSpec): ResolvedPieLabels | null {
  const l = spec.labels;
  if (l === false) return null;
  if (l && typeof l === 'object') {
    if (l.show === false) return null;
    return {
      placement: l.placement ?? 'auto',
      content: l.content,
      minShare: typeof l.minShare === 'number' ? l.minShare : 0.01,
      connector: l.connector ?? 'slice',
    };
  }
  return { placement: 'auto', minShare: 0.01, connector: 'slice' };
}

function preparePieFrame(surface: Surface, pie: PieSpec, tokens: ThemeTokens, size: Size, context: RenderContext | undefined): PieFrame {
  const content = drawTitleBlock(surface, tokens, size, pie.title, pie.padding);
  const slices = perDraw(context, 'pie', () => buildSlices(pie, tokens, context));
  const labelCfg = resolvePieLabels(pie);
  const labelFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  const legendEntries = uniqueLegendEntries(slices);
  const suppressAutoLegend =
    labelCfg &&
    pie.legend == null &&
    legendEntries.some((entry) => measureText(entry.label, labelFont).width > content.width * 0.25);
  const legendPosition = suppressAutoLegend ? null : resolveLegendPosition(pie, content.width, content.height);
  if (suppressAutoLegend) surface.labels?.omit({
    role: 'legend', reason: 'space', required: false, count: legendEntries.length, path: '/legend',
  });
  return {
    area: legendPosition
      ? drawCategoricalLegend(surface, tokens, content, legendEntries, legendPosition, legendTitle(pie.legend))
      : content,
    slices,
    labelCfg,
    labelFont,
    legendPosition,
  };
}

function initialPieGeometry(pie: PieSpec, area: PieFrame['area'], slices: PieSlice[]): PieGeometry {
  const initialOuterR = Math.max(0, (Math.min(area.width, area.height) / 2) * 0.92);
  const donutRatio =
    pie.donut === true ? 0.6 : typeof pie.donut === 'number' ? clamp(pie.donut, 0, 0.95) : 0;
  return {
    cx: area.x + area.width / 2,
    cy: area.y + area.height / 2,
    outerRadius: initialOuterR,
    innerRadius: initialOuterR * donutRatio,
    total: totalOf(slices),
  };
}

function drawEmptyPie(surface: Surface, tokens: ThemeTokens, area: PieFrame['area']): void {
  addOverlayText(surface, tokens, {
    left: area.x,
    top: area.y + Math.max(CHROME_PAD.top, area.height / 2 - tokens.font.size.small / 2),
    width: area.width,
    text: word('No positive values'),
    color: tokens.color.textMuted,
    size: tokens.font.size.small,
    align: 'center',
  });
}

function planLabelsForPie(
  pie: PieSpec,
  frame: PieFrame,
  geometry: PieGeometry,
  tokens: ThemeTokens,
): ReturnType<typeof planPieLabels> | null {
  const { labelCfg, labelFont, area, slices } = frame;
  if (!labelCfg) return null;
  const insideFont = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.bold);
  return planPieLabels({
    slices: slices.map((s, i) => ({
      index: i,
      label: s.label,
      value: s.value,
      share: s.value / geometry.total,
      startAngle: s.startAngle,
      endAngle: s.endAngle,
    })),
    cx: geometry.cx,
    cy: geometry.cy,
    outerR: geometry.outerRadius,
    innerR: geometry.innerRadius,
    area: { x: area.x, y: area.y, width: area.width, height: area.height },
    placement: labelCfg.placement,
    content: labelCfg.content,
    minShare: labelCfg.minShare,
    lineHeight: Math.round(tokens.font.size.small * 1.5),
    measure: (t, place) => measureText(t, place === 'inside' ? insideFont : labelFont).width,
    formatValue: figurePrinter(slices.map(({ value }) => value), pie.encoding.theta.format),
  });
}

function recordPieLabels(
  surface: Surface,
  frame: PieFrame,
  geometry: PieGeometry,
  labelPlan: ReturnType<typeof planPieLabels> | null,
): void {
  if (!labelPlan || !frame.labelCfg) return;
  const eligible = frame.slices.filter((s) => s.value / geometry.total >= frame.labelCfg!.minShare).length;
  const identifiesCategories = frame.labelCfg.content !== 'percent' && frame.labelCfg.content !== 'value';
  surface.labels?.omit({ role: 'data-label', reason: 'space', required: frame.legendPosition == null && identifiesCategories,
    count: Math.max(0, eligible - labelPlan.inside.length - labelPlan.outside.length), path: '/labels' });
}

function drawPieSlices(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  frame: PieFrame,
  geometry: PieGeometry,
  sweepEnd: number,
  separator: string,
  sliceAlpha: (slice: PieSlice) => number,
): void {
  const ctx = surface.marks.ctx;
  ctx.save();

  const sketch = resolveSketch(spec);
  if (sketch) {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = separator;
    const pen = new RoughPen(ctx, sketch);
    for (const slice of frame.slices) {
      const end = Math.min(slice.endAngle, sweepEnd);
      if (end <= slice.startAngle) continue;
      const alpha = sliceAlpha(slice);
      if (alpha !== 1) ctx.globalAlpha = alpha;
      pen.wedge(geometry.cx, geometry.cy, geometry.innerRadius, geometry.outerRadius, slice.startAngle, end, {
        fill: slice.color,
        stroke: separator,
      });
      surface.evidence?.mark('slice', geometry.cx - geometry.outerRadius, geometry.cy - geometry.outerRadius,
        geometry.outerRadius * 2, geometry.outerRadius * 2, slice.color, alpha, undefined, 1, undefined, alpha < 1);
      if (alpha !== 1) ctx.globalAlpha = 1;
    }
    ctx.restore();
    return;
  }

  // Real gaps (the background shows through) and softly rounded corners, rather
  // than background-coloured separator strokes painted over the wedges.
  const shape = sliceShape(geometry, frame.slices.length);
  for (const slice of frame.slices) {
    const end = Math.min(slice.endAngle, sweepEnd);
    if (end <= slice.startAngle) continue;
    const wedge = arc({
      innerRadius: geometry.innerRadius,
      outerRadius: geometry.outerRadius,
      startAngle: slice.startAngle,
      endAngle: end,
      ...shape,
    });
    ctx.beginPath();
    wedge(ctx, geometry.cx, geometry.cy);
    const alpha = sliceAlpha(slice);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = slice.color;
    ctx.fill();
    surface.evidence?.mark('slice', geometry.cx - geometry.outerRadius, geometry.cy - geometry.outerRadius,
      geometry.outerRadius * 2, geometry.outerRadius * 2, slice.color, alpha, undefined, 1, undefined, alpha < 1);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function drawPieLabelPlan(
  surface: Surface,
  tokens: ThemeTokens,
  frame: PieFrame,
  labelPlan: ReturnType<typeof planPieLabels>,
  sliceAlpha: (slice: PieSlice) => number,
): void {
  const ctx = surface.marks.ctx;
  ctx.save();
  ctx.lineWidth = 1;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const o of labelPlan.outside) {
    const slice = frame.slices[o.index];
    ctx.globalAlpha = sliceAlpha(slice);
    ctx.strokeStyle = frame.labelCfg?.connector === 'muted' ? tokens.color.border : slice.color;
    ctx.beginPath();
    o.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  ctx.restore();

  for (const o of labelPlan.outside) {
    const alpha = sliceAlpha(frame.slices[o.index]);
    const { size, weight } = tokens.font;
    const shift = o.below === undefined ? 0 : size.small * 0.62;
    const line = {
      left: o.x,
      top: o.y - shift,
      text: o.text,
      fullText: o.fullText,
      color: tokens.color.text,
      size: size.small,
      transform: o.align === 'right' ? 'translate(-100%,-50%)' : 'translateY(-50%)',
      opacity: alpha === 1 ? undefined : alpha,
      maxWidth: o.maxWidth,
      ...(labelPlan.pills
        ? { pill: { background: tokens.color.surface, border: tokens.color.border, padX: 6 } }
        : { background: surface.evidence?.background }),
    };
    addOverlayText(surface, tokens, line);
    if (o.below !== undefined) {
      addOverlayText(surface, tokens, { ...line, top: o.y + shift, text: o.below, fullText: o.below, weight: weight.medium });
    }
  }

  for (const l of labelPlan.inside) {
    const alpha = sliceAlpha(frame.slices[l.index]);
    addOverlayText(surface, tokens, {
      left: l.x,
      top: l.y,
      text: l.text,
      color: tokens.color.text,
      size: tokens.font.size.small,
      weight: tokens.font.weight.bold,
      transform: 'translate(-50%,-50%)',
      opacity: alpha === 1 ? undefined : alpha,
      pill: { background: tokens.color.surface, border: tokens.color.border, padX: 6 },
      maxWidth: l.maxWidth,
    });
  }
}

function drawDonutCenter(surface: Surface, pie: PieSpec, tokens: ThemeTokens, geometry: PieGeometry): void {
  if (geometry.innerRadius < 34) return;
  const centerBudget = geometry.innerRadius * 1.7;
  addOverlayText(surface, tokens, {
    left: geometry.cx,
    top: geometry.cy - tokens.font.size.small - 2,
    text: pie.encoding.theta.title ?? word('Total'),
    color: tokens.color.textMuted,
    size: tokens.font.size.tiny,
    transform: 'translate(-50%,-50%)',
    maxWidth: centerBudget,
  });
  addOverlayText(surface, tokens, {
    left: geometry.cx,
    top: geometry.cy + tokens.font.size.base / 2,
    text: formatFigure(geometry.total, pie.encoding.theta.format),
    color: tokens.color.text,
    size: tokens.font.size.large,
    weight: tokens.font.weight.bold,
    transform: 'translate(-50%,-50%)',
    maxWidth: centerBudget,
  });
}

/** How far (px) a hovered slice pulls out along its bisector. */
const SLICE_LIFT = 7;

interface PieHoverFrame {
  slice: PieSlice;
}

const PIE_HOVERS = new WeakMap<object, PieHoverFrame>();

/**
 * Pull `slice` out of the ring by `pop` (0..1): erase its seat, then redraw it
 * offset along its bisector with a soft shadow. At 0 nothing is drawn.
 */
function paintLiftedSlice(
  ictx: CanvasRenderingContext2D,
  slice: PieSlice,
  geometry: PieGeometry,
  shape: ReturnType<typeof sliceShape>,
  veilColor: string,
  dark: boolean,
  pop: number,
): void {
  if (!(pop > 0)) return;
  const seat = arc({ innerRadius: geometry.innerRadius, outerRadius: geometry.outerRadius, startAngle: slice.startAngle, endAngle: slice.endAngle, ...shape });
  const mid = (slice.startAngle + slice.endAngle) / 2;
  // Full rings (a lone slice) have no direction to pull toward.
  const lift = slice.endAngle - slice.startAngle >= TAU - 1e-6 ? 0 : SLICE_LIFT * pop;
  const dx = Math.sin(mid) * lift;
  const dy = -Math.cos(mid) * lift;
  ictx.save();
  ictx.globalAlpha = pop;
  ictx.fillStyle = veilColor;
  ictx.beginPath();
  seat(ictx, geometry.cx, geometry.cy);
  ictx.fill();
  ictx.shadowColor = dark ? 'rgba(0,0,0,0.5)' : 'rgba(15,23,42,0.22)';
  ictx.shadowBlur = 14 * pop;
  ictx.shadowOffsetY = 3 * pop;
  ictx.fillStyle = slice.color;
  ictx.beginPath();
  seat(ictx, geometry.cx + dx, geometry.cy + dy);
  ictx.fill();
  ictx.restore();
}

function buildPieInteraction(
  pie: PieSpec,
  frame: PieFrame,
  geometry: PieGeometry,
  colorField: string,
  tokens: ThemeTokens,
): InteractionModel {
  const measureLabel = pie.encoding.theta.title ?? pie.encoding.theta.field;
  const region = { x: frame.area.x, y: frame.area.y, width: frame.area.width, height: frame.area.height };
  const shape = sliceShape(geometry, frame.slices.length);
  const veilColor = pie.background ?? tokens.color.background;
  const focusOn = hoverFocusEnabled(pie);
  const reach = geometry.outerRadius + SLICE_LIFT + 16;
  const pieBox = { x: geometry.cx - reach, y: geometry.cy - reach, width: reach * 2, height: reach * 2 };
  const sliceAt = (px: number, py: number): PieSlice | null => {
    const dx = px - geometry.cx;
    const dy = py - geometry.cy;
    const r = Math.hypot(dx, dy);
    if (r < geometry.innerRadius || r > geometry.outerRadius) return null;
    let theta = Math.atan2(dx, -dy);
    if (theta < 0) theta += TAU;
    let lo = 0;
    let hi = frame.slices.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const slice = frame.slices[mid];
      if (theta < slice.startAngle) hi = mid - 1;
      else if (theta >= slice.endAngle) lo = mid + 1;
      else return slice;
    }
    return null;
  };
  // Focus recedes the other slices while the hovered one lifts out; moving
  // between slices hands the lift from one to the next. Hand-drawn pies keep the
  // classic enlarged wedge (their rough seats can't be erased cleanly).
  const sketched = Boolean(pie.sketch);
  const paintHover = (ictx: CanvasRenderingContext2D, slice: PieSlice, state: HoverPaintState): void => {
    if (sketched) {
      const wedge = arc({ ...shape, innerRadius: geometry.innerRadius, outerRadius: geometry.outerRadius + 5, startAngle: slice.startAngle, endAngle: slice.endAngle });
      ictx.save();
      ictx.globalAlpha = state.focus;
      ictx.beginPath();
      wedge(ictx, geometry.cx, geometry.cy);
      ictx.fillStyle = slice.color;
      ictx.fill();
      ictx.restore();
      return;
    }
    if (focusOn) paintFocusVeil(ictx, pieBox, veilColor, FOCUS_VEIL * state.focus);
    const prev = state.from ? PIE_HOVERS.get(state.from)?.slice : undefined;
    const handoff = prev && prev.key !== slice.key && state.glide < 1;
    if (handoff) paintLiftedSlice(ictx, prev, geometry, shape, veilColor, tokens.dark, state.focus * (1 - state.glide));
    paintLiftedSlice(ictx, slice, geometry, shape, veilColor, tokens.dark, state.focus * (handoff ? state.glide : 1));
  };

  return {
    region,
    hitTest: (px, py) => {
      const slice = sliceAt(px, py);
      if (!slice) return null;
      const share = slice.value / geometry.total;
      const hover: Hover = {
        key: slice.key,
        anchorX: px,
        anchorY: py,
        content: {
          title: slice.label,
          rows: [
            { swatch: slice.color, label: measureLabel, value: formatMeasure(slice.value, pie.encoding.theta.format) },
            { label: word('Share'), value: formatNumber(share, '.1%'), muted: true },
          ],
        },
        paint: (ictx, state) => paintHover(ictx, slice, state),
        draw: (ictx) => paintHover(ictx, slice, { focus: 1, glide: 1 }),
      };
      PIE_HOVERS.set(hover, { slice });
      return hover;
    },
    pick: (px, py) => {
      const slice = sliceAt(px, py);
      if (!slice) return null;
      return { kind: 'point', fields: [colorField], tuples: [[slice.category]] };
    },
  };
}

export function drawPie(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('aggregate');
  surface.evidence?.data(0, 'aggregate');
  const pie = spec as PieSpec;
  const colorField = pie.encoding.color.field;
  const sliceAlpha = (slice: PieSlice): number => slice.alpha;
  // Entrance: wedges sweep clockwise as `sweepProgress` climbs 0→1. Labels and the
  // donut total appear only on the final frame so they don't jitter mid-sweep.
  const sweepT = context?.sweepProgress ?? 1;
  const sweepEnd = TAU * sweepT;
  const frame = preparePieFrame(surface, pie, tokens, size, context);
  let geometry = initialPieGeometry(pie, frame.area, frame.slices);
  const separator = parseColor(tokens.color.background) ? tokens.color.background : tokens.color.border;

  if (frame.slices.length === 0 || geometry.total <= 0 || geometry.outerRadius <= 0) {
    clearPieState(surface);
    drawEmptyPie(surface, tokens, frame.area);
    return;
  }

  const labelPlan = planLabelsForPie(pie, frame, geometry, tokens);
  if (labelPlan) {
    geometry = {
      ...geometry,
      cx: labelPlan.cx,
      cy: labelPlan.cy,
      outerRadius: labelPlan.outerR,
      innerRadius: labelPlan.innerR,
    };
  }
  surface.evidence?.data(frame.slices.reduce((n, s) => n + s.sourceRows, 0), 'aggregate');
  if (sweepT >= 1) recordPieLabels(surface, frame, geometry, labelPlan);

  // Update morph: slices re-balance from the ones on screen toward the new
  // shares, while labels and the total already sit at their final positions.
  const morphT = context?.morphProgress ?? 1;
  const drawn = context?.sliceFrom && morphT < 1 ? morphSlices(context.sliceFrom, frame.slices, morphT) : frame.slices;
  setPieState(surface, drawn);
  drawPieSlices(surface, spec, tokens, { ...frame, slices: drawn }, geometry, sweepEnd, separator, sliceAlpha);

  if (sweepT >= 1) {
    if (labelPlan) drawPieLabelPlan(surface, tokens, frame, labelPlan, sliceAlpha);
    drawDonutCenter(surface, pie, tokens, geometry);
  }

  return buildPieInteraction(pie, frame, geometry, colorField, tokens);
}

/** Slices mid-morph: drawable slices interpolated from what was on screen. */
function morphSlices(from: readonly PieSliceState[], to: readonly PieSlice[], t: number): PieSlice[] {
  const mix = (a: string, b: string, u: number): string => {
    const ca = parseColor(a);
    const cb = parseColor(b);
    return ca && cb ? rgbaToCss(interpolateRgb(ca, cb)(u)) : u < 0.5 ? a : b;
  };
  return interpolatePieSlices(from, to, t, mix).map((slice): PieSlice => {
    // A slice that is leaving keeps its look while it closes.
    return { alpha: 1, label: slice.key, category: slice.key, sourceRows: 0, ...slice };
  });
}
